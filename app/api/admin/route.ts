import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isAdminRequest } from "@/lib/auth";
import { DbClient, withTransaction } from "@/lib/db";
import {
  callNextNumberInSession,
  ensureTicketPool,
  getActiveSession,
  undoLastNumberInSession,
} from "@/lib/game-db";

export const runtime = "nodejs";

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("setStage"),
    stage: z.enum(["lobby", "A", "B", "C"]),
  }),
  z.object({
    action: z.literal("startRound"),
    stage: z.enum(["A", "B"]),
  }),
  z.object({
    action: z.literal("nextRound"),
    stage: z.enum(["A", "B"]),
  }),
  z.object({
    action: z.literal("assignContestant"),
    roundId: z.string().uuid(),
    participantId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("startTimer"),
    roundId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("pauseTimer"),
    roundId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("resumeTimer"),
    roundId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("restartTimer"),
    roundId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("changeWord"),
    roundId: z.string().uuid(),
    mode: z.enum(["keepTimer", "restartTimer"]),
  }),
  z.object({
    action: z.literal("endRound"),
    roundId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("callNumber"),
    number: z.number().int().min(1).max(90).optional(),
  }),
  z.object({
    action: z.literal("undoNumber"),
  }),
  z.object({
    action: z.literal("newGame"),
  }),
]);

async function pickRandomWord(
  client: DbClient,
  sessionId: string
): Promise<{ id: number; term: string; meaning: string }> {
  const unused = await client.query<{
    id: number;
    term: string;
    meaning: string;
  }>(
    `SELECT id, term, meaning FROM tech_words
     WHERE id NOT IN (
       SELECT word_id FROM tech_rounds WHERE session_id = $1
     )
     ORDER BY random()
     LIMIT 1`,
    [sessionId]
  );
  if (unused.rows[0]) return unused.rows[0];

  const anyWord = await client.query<{
    id: number;
    term: string;
    meaning: string;
  }>(`SELECT id, term, meaning FROM tech_words ORDER BY random() LIMIT 1`);
  if (!anyWord.rows[0]) {
    throw new Error("tech_words table is empty");
  }
  return anyWord.rows[0];
}

export async function POST(req: NextRequest) {
  if (!isAdminRequest(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const parsed = actionSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid admin action", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const data = parsed.data;
    const session = await getActiveSession();

    if (data.action === "newGame") {
      const created = await withTransaction(async (client) => {
        await client.query(`UPDATE sessions SET status = 'ended' WHERE status = 'open'`);
        const ins = await client.query<{ id: string }>(
          `INSERT INTO sessions (status, stage, version) VALUES ('open', 'lobby', 1) RETURNING id`
        );
        await client.query(
          `INSERT INTO game_events (session_id, type, payload) VALUES ($1, $2, $3)`,
          [ins.rows[0].id, "new_game", JSON.stringify({})]
        );
        await ensureTicketPool(ins.rows[0].id, 400, client);
        return ins.rows[0].id;
      });
      console.log(JSON.stringify({ event: "admin_action", action: "newGame", sessionId: created }));
      return NextResponse.json({ ok: true, sessionId: created });
    }

    if (!session) {
      return NextResponse.json({ error: "No active session" }, { status: 404 });
    }

    console.log(
      JSON.stringify({
        event: "admin_action",
        action: data.action,
        sessionId: session.id,
      })
    );

    if (data.action === "callNumber") {
      try {
        const res = await callNextNumberInSession(session.id, data.number);
        return NextResponse.json({ ok: true, ...res });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Call failed";
        return NextResponse.json({ error: msg }, { status: 400 });
      }
    }

    if (data.action === "undoNumber") {
      const res = await undoLastNumberInSession(session.id);
      return NextResponse.json({ ok: true, ...res });
    }

    const result = await withTransaction(async (client) => {
      switch (data.action) {
        case "setStage": {
          if (data.stage === "C") {
            await ensureTicketPool(session.id, 400, client);
          }
          await client.query(
            `UPDATE sessions SET stage = $2, version = version + 1 WHERE id = $1`,
            [session.id, data.stage]
          );
          await client.query(
            `INSERT INTO game_events (session_id, type, payload) VALUES ($1, $2, $3)`,
            [session.id, "set_stage", JSON.stringify({ stage: data.stage })]
          );
          return { stage: data.stage };
        }

        case "startRound":
        case "nextRound": {
          // Skip any currently active pending/running/paused round
          await client.query(
            `UPDATE tech_rounds SET status = 'skipped'
             WHERE session_id = $1 AND status IN ('pending', 'running', 'paused')`,
            [session.id]
          );
          const word = await pickRandomWord(client, session.id);
          const ins = await client.query<{ id: string }>(
            `INSERT INTO tech_rounds (session_id, stage, word_id, term, meaning, status, duration_ms)
             VALUES ($1, $2, $3, $4, $5, 'pending', 300000)
             RETURNING id`,
            [session.id, data.stage, word.id, word.term, word.meaning]
          );
          await client.query(
            `UPDATE sessions SET stage = $2, version = version + 1 WHERE id = $1`,
            [session.id, data.stage]
          );
          await client.query(
            `INSERT INTO game_events (session_id, type, payload) VALUES ($1, $2, $3)`,
            [
              session.id,
              data.action,
              JSON.stringify({ roundId: ins.rows[0].id, stage: data.stage, wordId: word.id }),
            ]
          );
          return { roundId: ins.rows[0].id };
        }

        case "assignContestant": {
          const partCheck = await client.query(
            `SELECT id FROM participants WHERE id = $1 AND session_id = $2`,
            [data.participantId, session.id]
          );
          if (partCheck.rowCount === 0) {
            throw new Error("Participant not found in session");
          }
          await client.query(
            `UPDATE tech_rounds SET contestant_id = $2 WHERE id = $1 AND session_id = $3`,
            [data.roundId, data.participantId, session.id]
          );
          await client.query(
            `UPDATE sessions SET version = version + 1 WHERE id = $1`,
            [session.id]
          );
          await client.query(
            `INSERT INTO game_events (session_id, type, payload) VALUES ($1, $2, $3)`,
            [
              session.id,
              "assign_contestant",
              JSON.stringify({ roundId: data.roundId, participantId: data.participantId }),
            ]
          );
          return { roundId: data.roundId, participantId: data.participantId };
        }

        case "startTimer": {
          await client.query(
            `UPDATE tech_rounds
             SET status = 'running',
                 started_at = NOW(),
                 ends_at = NOW() + (duration_ms * interval '1 millisecond'),
                 paused_remaining_ms = NULL
             WHERE id = $1 AND session_id = $2 AND status IN ('pending', 'paused')`,
            [data.roundId, session.id]
          );
          await client.query(
            `UPDATE sessions SET version = version + 1 WHERE id = $1`,
            [session.id]
          );
          return { roundId: data.roundId, status: "running" };
        }

        case "pauseTimer": {
          await client.query(
            `UPDATE tech_rounds
             SET status = 'paused',
                 paused_remaining_ms = GREATEST(0, EXTRACT(EPOCH FROM (ends_at - NOW())) * 1000)::int,
                 ends_at = NULL
             WHERE id = $1 AND session_id = $2 AND status = 'running'`,
            [data.roundId, session.id]
          );
          await client.query(
            `UPDATE sessions SET version = version + 1 WHERE id = $1`,
            [session.id]
          );
          return { roundId: data.roundId, status: "paused" };
        }

        case "resumeTimer": {
          await client.query(
            `UPDATE tech_rounds
             SET status = 'running',
                 ends_at = NOW() + (COALESCE(paused_remaining_ms, duration_ms) * interval '1 millisecond'),
                 paused_remaining_ms = NULL
             WHERE id = $1 AND session_id = $2 AND status = 'paused'`,
            [data.roundId, session.id]
          );
          await client.query(
            `UPDATE sessions SET version = version + 1 WHERE id = $1`,
            [session.id]
          );
          return { roundId: data.roundId, status: "running" };
        }

        case "restartTimer": {
          await client.query(
            `UPDATE tech_rounds
             SET status = 'running',
                 started_at = NOW(),
                 ends_at = NOW() + (duration_ms * interval '1 millisecond'),
                 paused_remaining_ms = NULL
             WHERE id = $1 AND session_id = $2 AND status IN ('pending', 'running', 'paused', 'expired')`,
            [data.roundId, session.id]
          );
          await client.query(
            `UPDATE sessions SET version = version + 1 WHERE id = $1`,
            [session.id]
          );
          return { roundId: data.roundId, status: "running" };
        }

        case "changeWord": {
          const word = await pickRandomWord(client, session.id);
          if (data.mode === "restartTimer") {
            await client.query(
              `UPDATE tech_rounds
               SET word_id = $3,
                   term = $4,
                   meaning = $5,
                   status = CASE WHEN status = 'pending' THEN 'pending' ELSE 'running' END,
                   started_at = CASE WHEN status = 'pending' THEN NULL ELSE NOW() END,
                   ends_at = CASE WHEN status = 'pending' THEN NULL ELSE NOW() + (duration_ms * interval '1 millisecond') END,
                   paused_remaining_ms = NULL
               WHERE id = $1 AND session_id = $2`,
              [data.roundId, session.id, word.id, word.term, word.meaning]
            );
          } else {
            await client.query(
              `UPDATE tech_rounds
               SET word_id = $3,
                   term = $4,
                   meaning = $5
               WHERE id = $1 AND session_id = $2`,
              [data.roundId, session.id, word.id, word.term, word.meaning]
            );
          }
          await client.query(
            `UPDATE sessions SET version = version + 1 WHERE id = $1`,
            [session.id]
          );
          await client.query(
            `INSERT INTO game_events (session_id, type, payload) VALUES ($1, $2, $3)`,
            [
              session.id,
              "change_word",
              JSON.stringify({ roundId: data.roundId, mode: data.mode, wordId: word.id }),
            ]
          );
          return { roundId: data.roundId, wordId: word.id };
        }

        case "endRound": {
          await client.query(
            `UPDATE tech_rounds SET status = 'skipped'
             WHERE id = $1 AND session_id = $2 AND status IN ('pending', 'running', 'paused')`,
            [data.roundId, session.id]
          );
          await client.query(
            `UPDATE sessions SET version = version + 1 WHERE id = $1`,
            [session.id]
          );
          return { roundId: data.roundId, status: "skipped" };
        }
      }
    });

    return NextResponse.json({ ok: true, ...result });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Admin action failed";
    console.error("[admin] error:", err);
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
