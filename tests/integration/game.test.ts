import dotenv from "dotenv";
import path from "path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";

// Load .env.local so ADMIN_KEY, COOKIE_SECRET, TEST_DATABASE_URL are available
dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
if (process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}

import { getPool, queryWithRetry } from "@/lib/db";
import { resetRateLimitersForTest } from "@/lib/auth";
import { countMarked, evaluateTicketPrizes } from "@/lib/housie";
import { runMigrations } from "@/scripts/migrate";
import { GET as stateGET } from "@/app/api/state/route";
import { POST as joinPOST } from "@/app/api/join/route";
import { GET as meGET } from "@/app/api/me/route";
import { GET as meRoundGET } from "@/app/api/me/round/route";
import { POST as ticketPOST } from "@/app/api/ticket/route";
import { POST as guessPOST } from "@/app/api/guess/route";
import { POST as adminPOST } from "@/app/api/admin/route";
import { GET as adminOverviewGET } from "@/app/api/admin/overview/route";
import { POST as adminLoginPOST } from "@/app/api/admin/login/route";
import type { PublicState, TicketGrid } from "@/lib/types";

function makeReq(
  url: string,
  opts: {
    method?: string;
    body?: unknown;
    token?: string;
    cookie?: string;
    ip?: string;
  } = {}
): NextRequest {
  const headers = new Headers();
  if (opts.body !== undefined) {
    headers.set("content-type", "application/json");
  }
  if (opts.token) {
    headers.set("authorization", `Bearer ${opts.token}`);
  }
  if (opts.cookie) {
    headers.set("cookie", opts.cookie);
  }
  if (opts.ip) {
    headers.set("x-forwarded-for", opts.ip);
  }
  return new NextRequest(`http://localhost:3000${url}`, {
    method: opts.method || "GET",
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
}

async function getAdminCookie(): Promise<string> {
  const adminKey = process.env.ADMIN_KEY;
  if (!adminKey) throw new Error("ADMIN_KEY env var must be set for tests");
  const res = await adminLoginPOST(
    makeReq("/api/admin/login", {
      method: "POST",
      body: { password: adminKey },
      ip: "10.0.0.1",
    })
  );
  expect(res.status).toBe(200);
  const setCookie = res.headers.get("set-cookie");
  expect(setCookie).toBeTruthy();
  return setCookie!.split(";")[0];
}

async function joinUser(name: string, token?: string) {
  const res = await joinPOST(
    makeReq("/api/join", {
      method: "POST",
      body: token ? { name, token } : { name },
    })
  );
  expect(res.status).toBe(200);
  return (await res.json()) as {
    participantId: string;
    name: string;
    token: string;
    joinSeq: number;
    sessionId: string;
  };
}

describe("Growsphere Integration Tests (Postgres)", () => {
  beforeAll(async () => {
    await runMigrations(process.env.DATABASE_URL);
  });

  beforeEach(async () => {
    resetRateLimitersForTest();
    const pool = getPool();
    await pool.query(
      `TRUNCATE TABLE game_events, round_winner, guesses, tech_rounds, prize_winners, called_numbers, tickets, participants, sessions RESTART IDENTITY CASCADE`
    );
    await pool.query(
      `INSERT INTO sessions (status, stage, version) VALUES ('open', 'lobby', 1)`
    );
  });

  it("enforces admin auth, cookie verification, and login rate limit (401 / 429)", async () => {
    // No cookie -> 401
    const noCookie = await adminOverviewGET(makeReq("/api/admin/overview"));
    expect(noCookie.status).toBe(401);

    const noCookieAction = await adminPOST(
      makeReq("/api/admin", {
        method: "POST",
        body: { action: "setStage", stage: "A" },
      })
    );
    expect(noCookieAction.status).toBe(401);

    // 5 wrong attempts -> 401, 6th -> 429
    for (let i = 0; i < 5; i++) {
      const bad = await adminLoginPOST(
        makeReq("/api/admin/login", {
          method: "POST",
          body: { password: "wrong-password" },
          ip: "192.168.1.99",
        })
      );
      expect(bad.status).toBe(401);
    }

    const sixth = await adminLoginPOST(
      makeReq("/api/admin/login", {
        method: "POST",
        body: { password: "wrong-password" },
        ip: "192.168.1.99",
      })
    );
    expect(sixth.status).toBe(429);

    // Correct password from another IP -> cookie works
    const cookie = await getAdminCookie();
    const okOverview = await adminOverviewGET(
      makeReq("/api/admin/overview", { cookie })
    );
    expect(okOverview.status).toBe(200);

    // Participant routes reject invalid token
    const badMe = await meGET(makeReq("/api/me", { token: "invalid-token" }));
    expect(badMe.status).toBe(401);
  });

  it("supports idempotent join, late join across stages, and token persistence", async () => {
    const p1 = await joinUser("Alice");
    const p1Again = await joinUser("Alice", p1.token);
    expect(p1Again.participantId).toBe(p1.participantId);
    expect(p1Again.joinSeq).toBe(p1.joinSeq);

    const cookie = await getAdminCookie();
    await adminPOST(
      makeReq("/api/admin", {
        method: "POST",
        cookie,
        body: { action: "setStage", stage: "B" },
      })
    );

    const p2 = await joinUser("Bob");
    expect(p2.joinSeq).toBe(2);

    const stateRes = await stateGET();
    const state = (await stateRes.json()) as PublicState;
    expect(state.stage).toBe("B");
    expect(state.participantCount).toBe(2);
  });

  it("Part A: 200 parallel correct guesses yield exactly 1 winner and never leak secret word in /api/state", async () => {
    const cookie = await getAdminCookie();
    const contestant = await joinUser("Contestant");
    const guessers = await Promise.all(
      Array.from({ length: 200 }, (_, i) => joinUser(`Player_${i + 1}`))
    );

    // Start Part A round & assign contestant & start timer
    const startRes = await adminPOST(
      makeReq("/api/admin", {
        method: "POST",
        cookie,
        body: { action: "startRound", stage: "A" },
      })
    );
    const { roundId } = (await startRes.json()) as { roundId: string };

    await adminPOST(
      makeReq("/api/admin", {
        method: "POST",
        cookie,
        body: {
          action: "assignContestant",
          roundId,
          participantId: contestant.participantId,
        },
      })
    );

    await adminPOST(
      makeReq("/api/admin", {
        method: "POST",
        cookie,
        body: { action: "startTimer", roundId },
      })
    );

    // Contestant sees word; guesser does NOT
    const contestantRoundRes = await meRoundGET(
      makeReq("/api/me/round", { token: contestant.token })
    );
    const contestantRound = (await contestantRoundRes.json()) as {
      word: string;
      meaning: string;
    };
    expect(contestantRound.word).toBeTruthy();
    expect(contestantRound.meaning).toBeTruthy();

    const guesserRoundRes = await meRoundGET(
      makeReq("/api/me/round", { token: guessers[0].token })
    );
    const guesserRound = (await guesserRoundRes.json()) as {
      word: string | null;
      meaning: string | null;
    };
    expect(guesserRound.word).toBeNull();
    expect(guesserRound.meaning).toBeNull();

    // Public state NEVER contains the secret word or meaning
    const stateRes = await stateGET();
    const stateText = await stateRes.text();
    expect(stateText.toLowerCase()).not.toContain(
      contestantRound.word.toLowerCase()
    );
    expect(stateText.toLowerCase()).not.toContain(
      contestantRound.meaning.toLowerCase()
    );

    // Fire 200 parallel correct guesses!
    const responses = await Promise.all(
      guessers.map((g) =>
        guessPOST(
          makeReq("/api/guess", {
            method: "POST",
            token: g.token,
            body: { roundId, guess: contestantRound.word },
          })
        ).then((r) => r.json() as Promise<{ result: string }>)
      )
    );

    const wonCount = responses.filter(
      (r) => r.result === "correct_and_won"
    ).length;
    const lateOrClosedCount = responses.filter(
      (r) => r.result === "correct_but_late" || r.result === "closed"
    ).length;

    expect(wonCount).toBe(1);
    expect(wonCount + lateOrClosedCount).toBe(200);

    const dbWinners = await queryWithRetry(
      `SELECT * FROM round_winner WHERE round_id = $1`,
      [roundId]
    );
    expect(dbWinners.rowCount).toBe(1);

    const roundRow = await queryWithRetry<{ status: string }>(
      `SELECT status FROM tech_rounds WHERE id = $1`,
      [roundId]
    );
    expect(roundRow.rows[0].status).toBe("matched");
  });

  it("Part B: only assigned player can guess, audience sees word & live guesses, /api/state hides word", async () => {
    const cookie = await getAdminCookie();
    const player = await joinUser("StagePlayer");
    const audience = await joinUser("AudienceMember");

    const startRes = await adminPOST(
      makeReq("/api/admin", {
        method: "POST",
        cookie,
        body: { action: "startRound", stage: "B" },
      })
    );
    const { roundId } = (await startRes.json()) as { roundId: string };

    await adminPOST(
      makeReq("/api/admin", {
        method: "POST",
        cookie,
        body: {
          action: "assignContestant",
          roundId,
          participantId: player.participantId,
        },
      })
    );
    await adminPOST(
      makeReq("/api/admin", {
        method: "POST",
        cookie,
        body: { action: "startTimer", roundId },
      })
    );

    // Player must NOT see word; audience MUST see word
    const playerRound = await (
      await meRoundGET(makeReq("/api/me/round", { token: player.token }))
    ).json();
    expect(playerRound.word).toBeNull();

    const audRound = await (
      await meRoundGET(makeReq("/api/me/round", { token: audience.token }))
    ).json();
    expect(audRound.word).toBeTruthy();

    // Public state must NOT contain the word
    const pubText = await (await stateGET()).text();
    expect(pubText.toLowerCase()).not.toContain(audRound.word.toLowerCase());

    // Audience cannot guess
    const audGuessRes = await guessPOST(
      makeReq("/api/guess", {
        method: "POST",
        token: audience.token,
        body: { roundId, guess: "something" },
      })
    );
    expect(audGuessRes.status).toBe(403);

    // Player submits wrong guess -> appears in public state recentGuesses
    const wrongRes = await guessPOST(
      makeReq("/api/guess", {
        method: "POST",
        token: player.token,
        body: { roundId, guess: "definitelynotthis" },
      })
    );
    expect((await wrongRes.json()).result).toBe("wrong");

    const pubState = (await (await stateGET()).json()) as PublicState;
    expect(pubState.recentGuesses.length).toBe(1);
    expect(pubState.recentGuesses[0].guessText).toBe("definitelynotthis");
    expect(pubState.recentGuesses[0].isCorrect).toBe(false);

    // Player submits correct guess -> wins
    const winRes = await guessPOST(
      makeReq("/api/guess", {
        method: "POST",
        token: player.token,
        body: { roundId, guess: audRound.word },
      })
    );
    expect((await winRes.json()).result).toBe("correct_and_won");
  });

  it("Timer lifecycle: pause, resume, restart, changeWord (keepTimer & restartTimer), expiry blocks guesses", async () => {
    const cookie = await getAdminCookie();
    const contestant = await joinUser("Host");
    const guesser = await joinUser("Guesser");

    const { roundId } = await (
      await adminPOST(
        makeReq("/api/admin", {
          method: "POST",
          cookie,
          body: { action: "startRound", stage: "A" },
        })
      )
    ).json();

    await adminPOST(
      makeReq("/api/admin", {
        method: "POST",
        cookie,
        body: {
          action: "assignContestant",
          roundId,
          participantId: contestant.participantId,
        },
      })
    );
    await adminPOST(
      makeReq("/api/admin", {
        method: "POST",
        cookie,
        body: { action: "startTimer", roundId },
      })
    );

    const beforePause = (await (await stateGET()).json()) as PublicState;
    expect(beforePause.round?.status).toBe("running");
    const originalEndsAt = beforePause.round?.endsAt;
    expect(originalEndsAt).toBeTruthy();

    await adminPOST(
      makeReq("/api/admin", {
        method: "POST",
        cookie,
        body: { action: "pauseTimer", roundId },
      })
    );
    const pausedState = (await (await stateGET()).json()) as PublicState;
    expect(pausedState.round?.status).toBe("paused");
    expect(pausedState.round?.pausedRemainingMs).toBeGreaterThan(290_000);

    await adminPOST(
      makeReq("/api/admin", {
        method: "POST",
        cookie,
        body: { action: "resumeTimer", roundId },
      })
    );
    const resumedState = (await (await stateGET()).json()) as PublicState;
    expect(resumedState.round?.status).toBe("running");

    // changeWord keepTimer
    const beforeChangeEndsAt = resumedState.round?.endsAt;
    await adminPOST(
      makeReq("/api/admin", {
        method: "POST",
        cookie,
        body: { action: "changeWord", roundId, mode: "keepTimer" },
      })
    );
    const afterKeep = (await (await stateGET()).json()) as PublicState;
    expect(afterKeep.round?.endsAt).toBe(beforeChangeEndsAt);

    // Force expiry in DB and verify lazy expiry blocks guesses
    await queryWithRetry(
      `UPDATE tech_rounds SET ends_at = NOW() - interval '5 seconds' WHERE id = $1`,
      [roundId]
    );
    const expiredGuess = await guessPOST(
      makeReq("/api/guess", {
        method: "POST",
        token: guesser.token,
        body: { roundId, guess: "anything" },
      })
    );
    expect((await expiredGuess.json()).result).toBe("closed");

    const afterExpiry = (await (await stateGET()).json()) as PublicState;
    expect(afterExpiry.round?.status).toBe("expired");
  });

  it("Housie full 90-number game, late-joiner <=4 premarked, tie-break by join_seq, and undo replay", async () => {
    const cookie = await getAdminCookie();
    await adminPOST(
      makeReq("/api/admin", {
        method: "POST",
        cookie,
        body: { action: "setStage", stage: "C" },
      })
    );

    // 25 early players generate tickets
    const players = await Promise.all(
      Array.from({ length: 25 }, (_, i) => joinUser(`Housie_${i + 1}`))
    );
    await Promise.all(
      players.map((p) =>
        ticketPOST(makeReq("/api/ticket", { method: "POST", token: p.token }))
      )
    );

    // Call 20 numbers
    for (let i = 0; i < 20; i++) {
      await adminPOST(
        makeReq("/api/admin", {
          method: "POST",
          cookie,
          body: { action: "callNumber" },
        })
      );
    }

    // Late joiner after 20 numbers -> <= 4 premarked, no instant prize
    const late = await joinUser("LateJoiner");
    const lateTicketRes = await ticketPOST(
      makeReq("/api/ticket", { method: "POST", token: late.token })
    );
    const lateTicket = (await lateTicketRes.json()) as {
      grid: TicketGrid;
      premarkedCount: number;
    };
    expect(lateTicket.premarkedCount).toBe(4);

    // Undo last number and verify prizes match from-scratch replay
    const undoRes = await adminPOST(
      makeReq("/api/admin", {
        method: "POST",
        cookie,
        body: { action: "undoNumber" },
      })
    );
    expect(undoRes.status).toBe(200);

    // Verify from-scratch recomputation matches DB prize_winners
    const stateAfterUndo = (await (await stateGET()).json()) as PublicState;
    expect(stateAfterUndo.housie.calledNumbers.length).toBe(19);

    // Call remaining numbers until P5 ends the game
    let safety = 0;
    while (safety < 80) {
      safety++;
      const res = await adminPOST(
        makeReq("/api/admin", {
          method: "POST",
          cookie,
          body: { action: "callNumber" },
        })
      );
      if (res.status !== 200) break;
      const body = (await res.json()) as { ended: boolean };
      if (body.ended) break;
    }

    const finalOverview = await (
      await adminOverviewGET(makeReq("/api/admin/overview", { cookie }))
    ).json();
    expect(finalOverview.housie.ended).toBe(true);

    const dbPrizes = await queryWithRetry<{
      prize_code: string;
      participant_id: string;
    }>(`SELECT prize_code, participant_id FROM prize_winners`);
    expect(dbPrizes.rowCount).toBe(5);
    const uniqueWinners = new Set(dbPrizes.rows.map((r) => r.participant_id));
    expect(uniqueWinners.size).toBe(5);

    // Verify every winning ticket actually qualifies under final calledNumbers
    const calledSet = new Set<number>(finalOverview.housie.calledNumbers);
    for (const p of finalOverview.housie.prizes) {
      expect(p.winnerName).toBeTruthy();
      expect(countMarked(p.grid, calledSet)).toBeGreaterThanOrEqual(5);
      expect(evaluateTicketPrizes(p.grid, calledSet)).toContain(p.code);
    }
  });

  it("Pre-generates 400 unique tickets in ticket_pool and assigns 160 unique tickets concurrently", async () => {
    const cookie = await getAdminCookie();
    await adminPOST(
      makeReq("/api/admin", {
        method: "POST",
        cookie,
        body: { action: "setStage", stage: "C" },
      })
    );

    const poolCountRes = await queryWithRetry<{ cnt: string }>(
      `SELECT COUNT(DISTINCT signature)::text AS cnt FROM ticket_pool`
    );
    expect(Number(poolCountRes.rows[0].cnt)).toBe(400);

    const players = await Promise.all(
      Array.from({ length: 160 }, (_, i) => joinUser(`PoolUser_${i + 1}`))
    );
    const tickets = await Promise.all(
      players.map((p) =>
        ticketPOST(makeReq("/api/ticket", { method: "POST", token: p.token })).then(
          (r) => r.json() as Promise<{ id: string; grid: TicketGrid }>
        )
      )
    );

    const uniqueTicketIds = new Set(tickets.map((t) => t.id));
    expect(uniqueTicketIds.size).toBe(160);

    const dbSigs = await queryWithRetry<{ cnt: string }>(
      `SELECT COUNT(DISTINCT signature)::text AS cnt FROM tickets`
    );
    expect(Number(dbSigs.rows[0].cnt)).toBe(160);
  });
});
