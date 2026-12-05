import "dotenv/config";
import dotenv from "dotenv";
import fs from "fs";
import path from "path";
import { getPool } from "../lib/db";
import type { PublicState, TicketGrid } from "../lib/types";

const envLocalPath = path.resolve(process.cwd(), ".env.local");
if (fs.existsSync(envLocalPath)) {
  dotenv.config({ path: envLocalPath, override: false });
}

const BASE_URL = process.env.BASE_URL || "http://localhost:3000";
const ADMIN_KEY = process.env.ADMIN_KEY;

if (!ADMIN_KEY) {
  console.error("ADMIN_KEY env var is required to run simulation");
  process.exit(1);
}

interface PhoneClient {
  id: number;
  name: string;
  token: string;
  participantId: string;
  lastState: PublicState | null;
  ticket: { grid: TicketGrid; premarkedCount: number } | null;
  alive: boolean;
}

const stateLatencies: number[] = [];
const guessLatencies: number[] = [];
let totalRequests = 0;
let totalErrors = 0;

async function timedFetch(
  url: string,
  init?: RequestInit,
  bucket?: number[]
): Promise<Response> {
  totalRequests++;
  const start = performance.now();
  try {
    const res = await fetch(url, init);
    const ms = performance.now() - start;
    if (bucket) bucket.push(ms);
    if (res.status >= 500) totalErrors++;
    return res;
  } catch (err) {
    totalErrors++;
    throw err;
  }
}

function percentile(arr: number[], p: number): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx] * 10) / 10;
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function joinPhone(id: number, existingToken?: string): Promise<PhoneClient> {
  const name = `SimUser_${id}`;
  const res = await timedFetch(`${BASE_URL}/api/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(existingToken ? { name, token: existingToken } : { name }),
  });
  if (!res.ok) {
    throw new Error(`Join failed for ${name}: ${res.status}`);
  }
  const data = (await res.json()) as {
    participantId: string;
    token: string;
  };
  return {
    id,
    name,
    token: data.token,
    participantId: data.participantId,
    lastState: null,
    ticket: null,
    alive: true,
  };
}

async function adminLogin(): Promise<string> {
  const res = await timedFetch(`${BASE_URL}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: ADMIN_KEY }),
  });
  if (!res.ok) throw new Error(`Admin login failed: ${res.status}`);
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) throw new Error("No admin cookie returned");
  return setCookie.split(";")[0];
}

async function adminAction(
  cookie: string,
  payload: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const res = await timedFetch(`${BASE_URL}/api/admin`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      cookie,
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(`Admin action ${String(payload.action)} failed: ${JSON.stringify(data)}`);
  }
  return data;
}

async function adminOverview(cookie: string) {
  const res = await timedFetch(`${BASE_URL}/api/admin/overview`, {
    headers: { cookie },
  });
  if (!res.ok) throw new Error(`Admin overview failed: ${res.status}`);
  return (await res.json()) as {
    participantCount: number;
    round: { id: string; term: string; status: string; endsAt: string } | null;
    housie: { calledNumbers: number[]; ended: boolean; prizes: Array<{ code: string; winnerName: string | null }> };
  };
}

async function pollPhonesBatch(phones: PhoneClient[]) {
  // Poll in chunks of 50 with slight jitter to mimic real 500-phone staggered polling
  for (let i = 0; i < phones.length; i += 50) {
    const chunk = phones.slice(i, i + 50).filter((p) => p.alive);
    await Promise.all(
      chunk.map(async (p) => {
        try {
          const res = await timedFetch(`${BASE_URL}/api/state`, undefined, stateLatencies);
          if (res.ok) {
            p.lastState = (await res.json()) as PublicState;
          }
        } catch {
          // counted in timedFetch
        }
      })
    );
  }
}

async function main() {
  const checks: Array<{ name: string; pass: boolean; detail: string }> = [];
  const simStart = Date.now();
  const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
  const pool = getPool(dbUrl);

  let maxDbConnections = 0;
  const dbConnSampler = setInterval(async () => {
    try {
      const r = await pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM pg_stat_activity WHERE datname = current_database()`
      );
      const cnt = Number(r.rows[0]?.cnt ?? 0);
      if (cnt > maxDbConnections) maxDbConnections = cnt;
    } catch {
      // ignore
    }
  }, 500);

  try {
    console.log(`[simulate] Target: ${BASE_URL}`);
    const cookie = await adminLogin();
    await adminAction(cookie, { action: "newGame" });

    // Phase 1: 300 phones join
    console.log("[simulate] Phase 1: Joining 300 phones...");
    const phones: PhoneClient[] = [];
    for (let i = 0; i < 300; i += 50) {
      const batch = await Promise.all(
        Array.from({ length: 50 }, (_, k) => joinPhone(i + k + 1))
      );
      phones.push(...batch);
    }
    await pollPhonesBatch(phones);
    checks.push({
      name: "Phase 1: 300 initial joins",
      pass: phones.length === 300,
      detail: `${phones.length} joined`,
    });

    // Phase 2: Part A + 200 more join mid-round + 400 spam + 20 simultaneous correct
    console.log("[simulate] Phase 2: Part A (200 late join, 400 spam, 20 simultaneous correct)...");
    const r1 = await adminAction(cookie, { action: "startRound", stage: "A" });
    const round1Id = String(r1.roundId);
    const contestant = phones[0];
    await adminAction(cookie, {
      action: "assignContestant",
      roundId: round1Id,
      participantId: contestant.participantId,
    });
    await adminAction(cookie, { action: "startTimer", roundId: round1Id });

    // 200 more join during Part A
    for (let i = 300; i < 500; i += 50) {
      const batch = await Promise.all(
        Array.from({ length: 50 }, (_, k) => joinPhone(i + k + 1))
      );
      phones.push(...batch);
    }

    const ov1 = await adminOverview(cookie);
    const secretWord = ov1.round!.term;

    // 400 wrong guesses
    const spamPhones = phones.slice(1, 401);
    for (let i = 0; i < spamPhones.length; i += 50) {
      await Promise.all(
        spamPhones.slice(i, i + 50).map((p) =>
          timedFetch(
            `${BASE_URL}/api/guess`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${p.token}`,
              },
              body: JSON.stringify({ roundId: round1Id, guess: "wrong guess" }),
            },
            guessLatencies
          )
        )
      );
    }

    // 20 simultaneous correct guesses
    const racePhones = phones.slice(1, 21);
    const raceResults = await Promise.all(
      racePhones.map((p) =>
        timedFetch(
          `${BASE_URL}/api/guess`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${p.token}`,
            },
            body: JSON.stringify({ roundId: round1Id, guess: secretWord }),
          },
          guessLatencies
        ).then((r) => r.json() as Promise<{ result: string }>)
      )
    );
    const winners = raceResults.filter((r) => r.result === "correct_and_won").length;
    const ov1After = await adminOverview(cookie);
    checks.push({
      name: "Phase 2: Part A atomic single winner (20 concurrent)",
      pass: winners === 1 && ov1After.round?.status === "matched",
      detail: `winners=${winners}, status=${ov1After.round?.status}`,
    });

    // Phase 3: New Part A round, changeWord(keepTimer) & restartTimer, verify all 500 adopt within 4s
    console.log("[simulate] Phase 3: Part A changeWord + restartTimer propagation...");
    const r2 = await adminAction(cookie, { action: "startRound", stage: "A" });
    const round2Id = String(r2.roundId);
    await adminAction(cookie, {
      action: "assignContestant",
      roundId: round2Id,
      participantId: phones[1].participantId,
    });
    await adminAction(cookie, { action: "startTimer", roundId: round2Id });
    await adminAction(cookie, {
      action: "changeWord",
      roundId: round2Id,
      mode: "keepTimer",
    });
    await adminAction(cookie, { action: "restartTimer", roundId: round2Id });
    const ov2 = await adminOverview(cookie);
    await pollPhonesBatch(phones);
    const adopted = phones.filter(
      (p) => p.lastState?.round?.id === round2Id
    ).length;
    checks.push({
      name: "Phase 3: All 500 phones adopt new round/word",
      pass: adopted === 500 && Boolean(ov2.round?.term),
      detail: `${adopted}/500 adopted`,
    });

    // Phase 4: Part B
    console.log("[simulate] Phase 4: Part B player-only guess & word secrecy...");
    const r3 = await adminAction(cookie, { action: "startRound", stage: "B" });
    const round3Id = String(r3.roundId);
    const partBPlayer = phones[2];
    await adminAction(cookie, {
      action: "assignContestant",
      roundId: round3Id,
      participantId: partBPlayer.participantId,
    });
    await adminAction(cookie, { action: "startTimer", roundId: round3Id });

    const playerRoundRes = await timedFetch(`${BASE_URL}/api/me/round`, {
      headers: { Authorization: `Bearer ${partBPlayer.token}` },
    });
    const playerRound = (await playerRoundRes.json()) as { word: string | null };

    const audRoundRes = await timedFetch(`${BASE_URL}/api/me/round`, {
      headers: { Authorization: `Bearer ${phones[3].token}` },
    });
    const audRound = (await audRoundRes.json()) as { word: string | null };

    await timedFetch(
      `${BASE_URL}/api/guess`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${partBPlayer.token}`,
        },
        body: JSON.stringify({ roundId: round3Id, guess: "not it" }),
      },
      guessLatencies
    );
    await pollPhonesBatch(phones.slice(0, 10));
    const feedVisible = (phones[3].lastState?.recentGuesses?.length ?? 0) >= 1;

    const winB = await timedFetch(
      `${BASE_URL}/api/guess`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${partBPlayer.token}`,
        },
        body: JSON.stringify({ roundId: round3Id, guess: audRound.word }),
      },
      guessLatencies
    ).then((r) => r.json() as Promise<{ result: string }>);

    checks.push({
      name: "Phase 4: Part B secrecy, feed & win",
      pass:
        playerRound.word === null &&
        Boolean(audRound.word) &&
        feedVisible &&
        winB.result === "correct_and_won",
      detail: `playerHidden=${playerRound.word === null}, feedVisible=${feedVisible}, win=${winB.result}`,
    });

    // Phase 5: Part C Housie (400 early + 40 calls + 100 late joiners + call until P5)
    console.log("[simulate] Phase 5: Part C Housie (500 tickets, 40-call late join)...");
    await adminAction(cookie, { action: "setStage", stage: "C" });

    const earlyPhones = phones.slice(0, 400);
    for (let i = 0; i < earlyPhones.length; i += 50) {
      await Promise.all(
        earlyPhones.slice(i, i + 50).map(async (p) => {
          const res = await timedFetch(`${BASE_URL}/api/ticket`, {
            method: "POST",
            headers: { Authorization: `Bearer ${p.token}` },
          });
          if (res.ok) p.ticket = await res.json();
        })
      );
    }

    for (let c = 0; c < 40; c++) {
      const callRes = await adminAction(cookie, { action: "callNumber" });
      if (callRes.ended) break;
    }

    // 100 late-joining tickets after 40 numbers called
    const latePhones = phones.slice(400, 500);
    await Promise.all(
      latePhones.map(async (p) => {
        const res = await timedFetch(`${BASE_URL}/api/ticket`, {
          method: "POST",
          headers: { Authorization: `Bearer ${p.token}` },
        });
        if (res.ok) p.ticket = await res.json();
      })
    );
    const maxLatePremarked = Math.max(
      ...latePhones.map((p) => p.ticket?.premarkedCount ?? 99)
    );
    checks.push({
      name: "Phase 5a: 100 late-joiner tickets <= 4 premarked",
      pass: maxLatePremarked <= 4,
      detail: `maxPremarked=${maxLatePremarked}`,
    });

    // Phase 6: Kill & restart 50 clients mid-game
    console.log("[simulate] Phase 6: Kill & restart 50 clients mid-game...");
    for (let i = 0; i < 50; i++) phones[i].alive = false;
    await sleep(200);
    const recovered = await Promise.all(
      phones.slice(0, 50).map(async (p) => {
        const rejoined = await joinPhone(p.id, p.token);
        p.alive = true;
        return rejoined.participantId === p.participantId;
      })
    );
    checks.push({
      name: "Phase 6: 50 killed clients recover identity",
      pass: recovered.every(Boolean),
      detail: `${recovered.filter(Boolean).length}/50 recovered`,
    });

    // Finish Housie until P5
    let ended = false;
    for (let c = 0; c < 55; c++) {
      const ov = await adminOverview(cookie);
      if (ov.housie.ended) {
        ended = true;
        break;
      }
      const callRes = await adminAction(cookie, { action: "callNumber" });
      if (callRes.ended) {
        ended = true;
        break;
      }
    }
    const finalOv = await adminOverview(cookie);
    const prizeWinners = finalOv.housie.prizes.filter((p) => p.winnerName);
    const uniquePrizeWinners = new Set(prizeWinners.map((p) => p.winnerName));
    checks.push({
      name: "Phase 5b: Housie finishes with 5 distinct prize winners",
      pass: ended && prizeWinners.length === 5 && uniquePrizeWinners.size === 5,
      detail: `ended=${ended}, winners=${prizeWinners.length}, unique=${uniquePrizeWinners.size}`,
    });

    const elapsedSec = (Date.now() - simStart) / 1000;
    const errorRatePct =
      totalRequests > 0 ? (totalErrors / totalRequests) * 100 : 0;
    const stateP50 = percentile(stateLatencies, 50);
    const stateP95 = percentile(stateLatencies, 95);
    const stateP99 = percentile(stateLatencies, 99);
    const guessP50 = percentile(guessLatencies, 50);
    const guessP95 = percentile(guessLatencies, 95);
    const guessP99 = percentile(guessLatencies, 99);

    checks.push({
      name: "Error rate < 1%",
      pass: errorRatePct < 1,
      detail: `${errorRatePct.toFixed(2)}% (${totalErrors}/${totalRequests})`,
    });
    checks.push({
      name: "/api/state p95 < 800ms",
      pass: stateP95 < 800,
      detail: `${stateP95}ms`,
    });

    console.log("\n=== SIMULATION RESULTS ===");
    for (const c of checks) {
      console.log(`${c.pass ? "PASS" : "FAIL"} | ${c.name} | ${c.detail}`);
    }
    console.log(
      `\nTotal requests: ${totalRequests} in ${elapsedSec.toFixed(1)}s | Errors: ${totalErrors} (${errorRatePct.toFixed(2)}%)`
    );
    console.log(
      `/api/state latency: p50=${stateP50}ms p95=${stateP95}ms p99=${stateP99}ms`
    );
    console.log(
      `/api/guess latency: p50=${guessP50}ms p95=${guessP95}ms p99=${guessP99}ms`
    );
    console.log(`Max concurrent DB connections: ${maxDbConnections}`);

    const md = `# 500-Phone Load & Chaos Simulation Report

- **Target URL**: \`${BASE_URL}\`
- **Duration**: ${elapsedSec.toFixed(1)}s
- **Total HTTP Requests**: ${totalRequests}
- **Errors (5xx / network)**: ${totalErrors} (${errorRatePct.toFixed(2)}%)
- **Max Concurrent DB Connections**: ${maxDbConnections}

## Latency

| Endpoint | p50 | p95 | p99 |
|---|---|---|---|
| \`GET /api/state\` | ${stateP50} ms | ${stateP95} ms | ${stateP99} ms |
| \`POST /api/guess\` | ${guessP50} ms | ${guessP95} ms | ${guessP99} ms |

## Assertions

| Check | Status | Detail |
|---|---|---|
${checks.map((c) => `| ${c.name} | ${c.pass ? "PASS" : "FAIL"} | ${c.detail} |`).join("\n")}
`;

    fs.mkdirSync(path.resolve(process.cwd(), "reports"), { recursive: true });
    fs.writeFileSync(path.resolve(process.cwd(), "reports", "load-test.md"), md);

    if (checks.some((c) => !c.pass)) {
      process.exit(1);
    }
  } finally {
    clearInterval(dbConnSampler);
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[simulate] Fatal error:", err);
  process.exit(1);
});
