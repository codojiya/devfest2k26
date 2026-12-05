import { DbClient, queryWithRetry, withTransaction } from "./db";
import { evaluateTicketPrizes, generateTicket, PRIZE_ORDER } from "./housie";
import {
  GameStage,
  PRIZE_LABELS,
  PrizeCode,
  PublicState,
  RoundStatus,
  SessionStatus,
  TicketGrid,
} from "./types";

export interface SessionRow {
  id: string;
  status: SessionStatus;
  stage: GameStage;
  version: string | number;
  created_at: Date;
}

export async function getActiveSession(
  client?: DbClient
): Promise<SessionRow | null> {
  const sql = `
    SELECT id, status, stage, version, created_at
    FROM sessions
    ORDER BY (status = 'open') DESC, created_at DESC
    LIMIT 1
  `;
  const res = client
    ? await client.query<SessionRow>(sql)
    : await queryWithRetry<SessionRow>(sql);
  return res.rows[0] ?? null;
}

export async function expireStaleRounds(
  sessionId: string,
  client?: DbClient
): Promise<boolean> {
  const sql = `
    UPDATE tech_rounds
    SET status = 'expired'
    WHERE session_id = $1
      AND status = 'running'
      AND ends_at IS NOT NULL
      AND ends_at <= NOW()
    RETURNING id
  `;
  const res = client
    ? await client.query(sql, [sessionId])
    : await queryWithRetry(sql, [sessionId]);
  if ((res.rowCount ?? 0) > 0) {
    const bumpSql = `UPDATE sessions SET version = version + 1 WHERE id = $1`;
    if (client) await client.query(bumpSql, [sessionId]);
    else await queryWithRetry(bumpSql, [sessionId]);
    return true;
  }
  return false;
}

export async function getPublicState(): Promise<PublicState | null> {
  const session = await getActiveSession();
  if (!session) return null;

  await expireStaleRounds(session.id);

  // Re-read version if expiry bumped it
  const sessRes = await queryWithRetry<{
    id: string;
    status: SessionStatus;
    stage: GameStage;
    version: string | number;
    server_now: Date;
  }>(
    `SELECT id, status, stage, version, NOW() AS server_now FROM sessions WHERE id = $1`,
    [session.id]
  );
  const currentSession = sessRes.rows[0];
  if (!currentSession) return null;

  const [countRes, roundRes, calledRes, prizeRes] = await Promise.all([
    queryWithRetry<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM participants WHERE session_id = $1`,
      [session.id]
    ),
    queryWithRetry<{
      id: string;
      stage: "A" | "B";
      status: RoundStatus;
      ends_at: Date | null;
      paused_remaining_ms: number | null;
      contestant_id: string | null;
      contestant_name: string | null;
    }>(
      `SELECT r.id, r.stage, r.status, r.ends_at, r.paused_remaining_ms,
              r.contestant_id, p.name AS contestant_name
       FROM tech_rounds r
       LEFT JOIN participants p ON p.id = r.contestant_id
       WHERE r.session_id = $1
       ORDER BY r.created_at DESC
       LIMIT 1`,
      [session.id]
    ),
    queryWithRetry<{ number: number }>(
      `SELECT number FROM called_numbers WHERE session_id = $1 ORDER BY seq ASC`,
      [session.id]
    ),
    queryWithRetry<{ prize_code: PrizeCode; winner_name: string }>(
      `SELECT pw.prize_code, p.name AS winner_name
       FROM prize_winners pw
       JOIN participants p ON p.id = pw.participant_id
       WHERE pw.session_id = $1`,
      [session.id]
    ),
  ]);

  const roundRow = roundRes.rows[0] ?? null;
  let recentGuesses: PublicState["recentGuesses"] = [];

  if (roundRow && roundRow.stage === "B") {
    const guessesRes = await queryWithRetry<{
      id: string;
      guess_text: string;
      is_correct: boolean;
      seq: string | number;
      created_at: Date;
    }>(
      `SELECT id, guess_text, is_correct, seq, created_at
       FROM guesses
       WHERE round_id = $1
       ORDER BY seq DESC
       LIMIT 10`,
      [roundRow.id]
    );
    recentGuesses = guessesRes.rows.map((g) => ({
      id: g.id,
      guessText: g.guess_text,
      isCorrect: g.is_correct,
      seq: Number(g.seq),
      createdAt: new Date(g.created_at).toISOString(),
    }));
  }

  const calledNumbers = calledRes.rows.map((r) => r.number);
  const prizeMap = new Map<PrizeCode, string>();
  for (const row of prizeRes.rows) {
    prizeMap.set(row.prize_code, row.winner_name);
  }

  return {
    serverNow: new Date(currentSession.server_now).toISOString(),
    sessionId: currentSession.id,
    sessionStatus: currentSession.status,
    version: Number(currentSession.version),
    stage: currentSession.stage,
    round: roundRow
      ? {
          id: roundRow.id,
          stage: roundRow.stage,
          status: roundRow.status,
          endsAt: roundRow.ends_at
            ? new Date(roundRow.ends_at).toISOString()
            : null,
          pausedRemainingMs: roundRow.paused_remaining_ms,
          contestantName: roundRow.contestant_name,
          contestantId: roundRow.contestant_id,
        }
      : null,
    recentGuesses,
    housie: {
      calledNumbers,
      lastNumber:
        calledNumbers.length > 0
          ? calledNumbers[calledNumbers.length - 1]
          : null,
      prizes: PRIZE_ORDER.map((code) => ({
        code,
        label: PRIZE_LABELS[code],
        winnerName: prizeMap.get(code) ?? null,
      })),
      ended: currentSession.status === "ended",
    },
    participantCount: Number(countRes.rows[0]?.cnt ?? 0),
  };
}

interface TicketCandidateRow {
  participant_id: string;
  name: string;
  join_seq: number;
  grid: TicketGrid;
}

async function awardPrizesForCalledSet(
  client: DbClient,
  sessionId: string,
  calledSet: Set<number>,
  seq: number
): Promise<Array<{ prizeCode: PrizeCode; participantId: string; winnerName: string }>> {
  const existingRes = await client.query<{
    prize_code: PrizeCode;
    participant_id: string;
  }>(
    `SELECT prize_code, participant_id FROM prize_winners WHERE session_id = $1`,
    [sessionId]
  );

  const awardedPrizes = new Set<PrizeCode>(
    existingRes.rows.map((r) => r.prize_code)
  );
  const winningParticipants = new Set<string>(
    existingRes.rows.map((r) => r.participant_id)
  );

  const openPrizes = PRIZE_ORDER.filter((code) => !awardedPrizes.has(code));
  if (openPrizes.length === 0) return [];

  const ticketsRes = await client.query<TicketCandidateRow>(
    `SELECT t.participant_id, p.name, p.join_seq, t.grid
     FROM tickets t
     JOIN participants p ON p.id = t.participant_id
     WHERE t.session_id = $1
       AND NOT EXISTS (
         SELECT 1 FROM prize_winners pw
         WHERE pw.session_id = $1 AND pw.participant_id = t.participant_id
       )
     ORDER BY p.join_seq ASC`,
    [sessionId]
  );

  const newlyAwarded: Array<{
    prizeCode: PrizeCode;
    participantId: string;
    winnerName: string;
  }> = [];

  for (const prizeCode of openPrizes) {
    for (const candidate of ticketsRes.rows) {
      if (winningParticipants.has(candidate.participant_id)) continue;
      const qualified = evaluateTicketPrizes(candidate.grid, calledSet);
      if (qualified.includes(prizeCode)) {
        const ins = await client.query(
          `INSERT INTO prize_winners (session_id, prize_code, participant_id, number_seq)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT DO NOTHING
           RETURNING prize_code`,
          [sessionId, prizeCode, candidate.participant_id, seq]
        );
        if ((ins.rowCount ?? 0) > 0) {
          winningParticipants.add(candidate.participant_id);
          newlyAwarded.push({
            prizeCode,
            participantId: candidate.participant_id,
            winnerName: candidate.name,
          });
          console.log(
            JSON.stringify({
              event: "prize_awarded",
              sessionId,
              prizeCode,
              participantId: candidate.participant_id,
              winnerName: candidate.name,
              seq,
            })
          );
          break;
        }
      }
    }
  }

  if (newlyAwarded.some((a) => a.prizeCode === "P5")) {
    await client.query(`UPDATE sessions SET status = 'ended' WHERE id = $1`, [
      sessionId,
    ]);
  }

  return newlyAwarded;
}

export async function callNextNumberInSession(
  sessionId: string,
  manualNumber?: number
): Promise<{
  number: number;
  seq: number;
  awarded: Array<{ prizeCode: PrizeCode; participantId: string; winnerName: string }>;
  ended: boolean;
}> {
  return withTransaction(async (client) => {
    const sessRes = await client.query<{ id: string; status: SessionStatus }>(
      `SELECT id, status FROM sessions WHERE id = $1 FOR UPDATE`,
      [sessionId]
    );
    const session = sessRes.rows[0];
    if (!session) throw new Error("Session not found");
    if (session.status === "ended") {
      throw new Error("Game has already ended (Full Housie awarded)");
    }

    const calledRes = await client.query<{ number: number; seq: number }>(
      `SELECT number, seq FROM called_numbers WHERE session_id = $1 ORDER BY seq ASC`,
      [sessionId]
    );
    const calledSet = new Set(calledRes.rows.map((r) => r.number));
    const nextSeq =
      calledRes.rows.length > 0
        ? calledRes.rows[calledRes.rows.length - 1].seq + 1
        : 1;

    let chosenNumber: number;
    if (manualNumber !== undefined) {
      if (manualNumber < 1 || manualNumber > 90 || !Number.isInteger(manualNumber)) {
        throw new Error("Number must be an integer between 1 and 90");
      }
      if (calledSet.has(manualNumber)) {
        throw new Error(`Number ${manualNumber} has already been called`);
      }
      chosenNumber = manualNumber;
    } else {
      const remaining: number[] = [];
      for (let n = 1; n <= 90; n++) {
        if (!calledSet.has(n)) remaining.push(n);
      }
      if (remaining.length === 0) {
        throw new Error("All 90 numbers have been called");
      }
      chosenNumber = remaining[Math.floor(Math.random() * remaining.length)];
    }

    await client.query(
      `INSERT INTO called_numbers (session_id, number, seq) VALUES ($1, $2, $3)`,
      [sessionId, chosenNumber, nextSeq]
    );
    calledSet.add(chosenNumber);

    const awarded = await awardPrizesForCalledSet(
      client,
      sessionId,
      calledSet,
      nextSeq
    );

    const ended = awarded.some((a) => a.prizeCode === "P5");
    await client.query(
      `UPDATE sessions SET version = version + 1 WHERE id = $1`,
      [sessionId]
    );
    await client.query(
      `INSERT INTO game_events (session_id, type, payload) VALUES ($1, $2, $3)`,
      [
        sessionId,
        "call_number",
        JSON.stringify({ number: chosenNumber, seq: nextSeq, awarded }),
      ]
    );

    return { number: chosenNumber, seq: nextSeq, awarded, ended };
  });
}

export async function undoLastNumberInSession(sessionId: string): Promise<{
  removedNumber: number | null;
  replayedCount: number;
}> {
  return withTransaction(async (client) => {
    const sessRes = await client.query<{ id: string }>(
      `SELECT id FROM sessions WHERE id = $1 FOR UPDATE`,
      [sessionId]
    );
    if (!sessRes.rows[0]) throw new Error("Session not found");

    const lastRes = await client.query<{ number: number; seq: number }>(
      `SELECT number, seq FROM called_numbers
       WHERE session_id = $1
       ORDER BY seq DESC
       LIMIT 1`,
      [sessionId]
    );
    const last = lastRes.rows[0];
    if (!last) {
      return { removedNumber: null, replayedCount: 0 };
    }

    await client.query(
      `DELETE FROM called_numbers WHERE session_id = $1 AND seq = $2`,
      [sessionId, last.seq]
    );
    await client.query(`DELETE FROM prize_winners WHERE session_id = $1`, [
      sessionId,
    ]);
    await client.query(`UPDATE sessions SET status = 'open' WHERE id = $1`, [
      sessionId,
    ]);

    const remainingRes = await client.query<{ number: number; seq: number }>(
      `SELECT number, seq FROM called_numbers
       WHERE session_id = $1
       ORDER BY seq ASC`,
      [sessionId]
    );

    const replaySet = new Set<number>();
    for (const row of remainingRes.rows) {
      replaySet.add(row.number);
      await awardPrizesForCalledSet(client, sessionId, replaySet, row.seq);
    }

    await client.query(
      `UPDATE sessions SET version = version + 1 WHERE id = $1`,
      [sessionId]
    );
    await client.query(
      `INSERT INTO game_events (session_id, type, payload) VALUES ($1, $2, $3)`,
      [
        sessionId,
        "undo_number",
        JSON.stringify({
          removedNumber: last.number,
          removedSeq: last.seq,
          replayedCount: remainingRes.rows.length,
        }),
      ]
    );

    return {
      removedNumber: last.number,
      replayedCount: remainingRes.rows.length,
    };
  });
}

export async function ensureTicketPool(
  sessionId: string,
  targetCount = 400,
  client?: DbClient
): Promise<number> {
  const countSql = `SELECT COUNT(*)::int AS cnt FROM ticket_pool WHERE session_id = $1`;
  const countRes = client
    ? await client.query<{ cnt: number }>(countSql, [sessionId])
    : await queryWithRetry<{ cnt: number }>(countSql, [sessionId]);
  const existing = countRes.rows[0]?.cnt ?? 0;
  const needed = targetCount - existing;
  if (needed <= 0) return existing;

  const seenSigs = new Set<string>();
  const grids: string[] = [];
  const sigs: string[] = [];

  while (sigs.length < needed) {
    const t = generateTicket([]);
    if (!seenSigs.has(t.signature)) {
      seenSigs.add(t.signature);
      grids.push(JSON.stringify(t.grid));
      sigs.push(t.signature);
    }
  }

  const insertSql = `
    INSERT INTO ticket_pool (session_id, grid, signature)
    SELECT $1, g::jsonb, s
    FROM unnest($2::text[], $3::text[]) AS t(g, s)
    ON CONFLICT (session_id, signature) DO NOTHING
  `;
  if (client) {
    await client.query(insertSql, [sessionId, grids, sigs]);
  } else {
    await queryWithRetry(insertSql, [sessionId, grids, sigs]);
  }

  return targetCount;
}

