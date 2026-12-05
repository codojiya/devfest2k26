import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { checkGuessSpam, extractToken, hashToken } from "@/lib/auth";
import { queryWithRetry, withTransaction } from "@/lib/db";
import { expireStaleRounds, getActiveSession } from "@/lib/game-db";
import { isGuessCorrect } from "@/lib/rounds";

export const runtime = "nodejs";

const guessSchema = z.object({
  roundId: z.string().uuid(),
  guess: z.string().min(1).max(100),
});

export async function POST(req: NextRequest) {
  try {
    const token = extractToken(req);
    if (!token) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const parsed = guessSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid guess payload" },
        { status: 400 }
      );
    }

    const cleanGuess = parsed.data.guess.trim();
    if (!cleanGuess) {
      return NextResponse.json(
        { error: "Guess cannot be empty" },
        { status: 400 }
      );
    }

    const session = await getActiveSession();
    if (!session) {
      return NextResponse.json({ error: "No active session" }, { status: 404 });
    }

    const tokenHash = hashToken(token);
    const partRes = await queryWithRetry<{ id: string; name: string }>(
      `SELECT id, name FROM participants
       WHERE session_id = $1 AND token_hash = $2
       LIMIT 1`,
      [session.id, tokenHash]
    );
    const participant = partRes.rows[0];
    if (!participant) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (!checkGuessSpam(participant.id)) {
      return NextResponse.json(
        { error: "Too many guesses, slow down slightly" },
        { status: 429 }
      );
    }

    const outcome = await withTransaction(async (client) => {
      await expireStaleRounds(session.id, client);

      const roundRes = await client.query<{
        id: string;
        session_id: string;
        stage: "A" | "B";
        status: string;
        term: string;
        aliases: string[];
        contestant_id: string | null;
        is_open: boolean;
      }>(
        `SELECT r.id, r.session_id, r.stage, r.status, r.term, w.aliases, r.contestant_id,
                (r.status = 'running' AND r.ends_at IS NOT NULL AND r.ends_at > NOW()) AS is_open
         FROM tech_rounds r
         JOIN tech_words w ON w.id = r.word_id
         WHERE r.id = $1 AND r.session_id = $2`,
        [parsed.data.roundId, session.id]
      );
      const round = roundRes.rows[0];
      if (!round) {
        return { status: 404 as const, body: { error: "Round not found" } };
      }

      if (round.stage === "A" && round.contestant_id === participant.id) {
        return {
          status: 403 as const,
          body: { error: "Contestant cannot guess in Part A" },
        };
      }
      if (round.stage === "B" && round.contestant_id !== participant.id) {
        return {
          status: 403 as const,
          body: { error: "Only the assigned player can guess in Part B" },
        };
      }

      if (!round.is_open) {
        return { status: 200 as const, body: { result: "closed" } };
      }

      const correct = isGuessCorrect(cleanGuess, round.term, round.aliases || []);

      const guessIns = await client.query<{ id: string }>(
        `INSERT INTO guesses (round_id, participant_id, guess_text, is_correct)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [round.id, participant.id, cleanGuess, correct]
      );
      const guessId = guessIns.rows[0].id;

      if (!correct) {
        if (round.stage === "B") {
          await client.query(
            `UPDATE sessions SET version = version + 1 WHERE id = $1`,
            [session.id]
          );
        }
        return { status: 200 as const, body: { result: "wrong" } };
      }

      // Attempt atomic single-winner claim
      const winIns = await client.query<{ round_id: string }>(
        `INSERT INTO round_winner (round_id, participant_id, guess_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (round_id) DO NOTHING
         RETURNING round_id`,
        [round.id, participant.id, guessId]
      );

      if ((winIns.rowCount ?? 0) > 0) {
        await client.query(
          `UPDATE tech_rounds
           SET status = 'matched'
           WHERE id = $1 AND status = 'running'`,
          [round.id]
        );
        await client.query(
          `UPDATE sessions SET version = version + 1 WHERE id = $1`,
          [session.id]
        );
        await client.query(
          `INSERT INTO game_events (session_id, type, payload) VALUES ($1, $2, $3)`,
          [
            session.id,
            "round_matched",
            JSON.stringify({
              roundId: round.id,
              stage: round.stage,
              winnerId: participant.id,
              winnerName: participant.name,
              guessText: cleanGuess,
            }),
          ]
        );
        return { status: 200 as const, body: { result: "correct_and_won" } };
      }

      return { status: 200 as const, body: { result: "correct_but_late" } };
    });

    return NextResponse.json(outcome.body, { status: outcome.status });
  } catch (err) {
    console.error("[guess] error:", err);
    return NextResponse.json({ error: "Guess failed" }, { status: 500 });
  }
}
