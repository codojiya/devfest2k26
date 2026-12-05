import { NextRequest, NextResponse } from "next/server";
import { isAdminRequest } from "@/lib/auth";
import { queryWithRetry } from "@/lib/db";
import { expireStaleRounds, getActiveSession } from "@/lib/game-db";
import { countMarked, PRIZE_ORDER } from "@/lib/housie";
import { PRIZE_LABELS, PrizeCode, TicketGrid } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!isAdminRequest(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const session = await getActiveSession();
    if (!session) {
      return NextResponse.json(
        { error: "No active session" },
        { status: 404 }
      );
    }

    await expireStaleRounds(session.id);

    const [
      sessRes,
      participantsRes,
      calledRes,
      prizesRes,
      roundRes,
    ] = await Promise.all([
      queryWithRetry<{
        id: string;
        status: string;
        stage: string;
        version: string | number;
        server_now: Date;
      }>(
        `SELECT id, status, stage, version, NOW() AS server_now FROM sessions WHERE id = $1`,
        [session.id]
      ),
      queryWithRetry<{
        id: string;
        name: string;
        join_seq: number;
        joined_at: Date;
        ticket_id: string | null;
        grid: TicketGrid | null;
      }>(
        `SELECT p.id, p.name, p.join_seq, p.joined_at, t.id AS ticket_id, t.grid
         FROM participants p
         LEFT JOIN tickets t ON t.participant_id = p.id
         WHERE p.session_id = $1
         ORDER BY p.join_seq ASC`,
        [session.id]
      ),
      queryWithRetry<{ number: number }>(
        `SELECT number FROM called_numbers WHERE session_id = $1 ORDER BY seq ASC`,
        [session.id]
      ),
      queryWithRetry<{
        prize_code: PrizeCode;
        winner_name: string;
        participant_id: string;
        grid: TicketGrid | null;
      }>(
        `SELECT pw.prize_code, p.name AS winner_name, pw.participant_id, t.grid
         FROM prize_winners pw
         JOIN participants p ON p.id = pw.participant_id
         LEFT JOIN tickets t ON t.participant_id = pw.participant_id
         WHERE pw.session_id = $1`,
        [session.id]
      ),
      queryWithRetry<{
        id: string;
        stage: "A" | "B";
        status: string;
        term: string;
        meaning: string;
        aliases: string[];
        contestant_id: string | null;
        contestant_name: string | null;
        started_at: Date | null;
        ends_at: Date | null;
        paused_remaining_ms: number | null;
        duration_ms: number;
      }>(
        `SELECT r.id, r.stage, r.status, r.term, r.meaning, w.aliases,
                r.contestant_id, p.name AS contestant_name,
                r.started_at, r.ends_at, r.paused_remaining_ms, r.duration_ms
         FROM tech_rounds r
         JOIN tech_words w ON w.id = r.word_id
         LEFT JOIN participants p ON p.id = r.contestant_id
         WHERE r.session_id = $1
         ORDER BY r.created_at DESC
         LIMIT 1`,
        [session.id]
      ),
    ]);

    const currentSession = sessRes.rows[0];
    const calledNumbers = calledRes.rows.map((r) => r.number);
    const calledSet = new Set(calledNumbers);

    const participants = participantsRes.rows.map((p) => ({
      id: p.id,
      name: p.name,
      joinSeq: p.join_seq,
      joinedAt: new Date(p.joined_at).toISOString(),
      hasTicket: Boolean(p.ticket_id),
      markedCount: p.grid ? countMarked(p.grid, calledSet) : 0,
    }));

    const prizeMap = new Map(
      prizesRes.rows.map((r) => [
        r.prize_code,
        {
          winnerName: r.winner_name,
          participantId: r.participant_id,
          grid: r.grid,
        },
      ])
    );

    const roundRow = roundRes.rows[0] ?? null;
    let roundDetail = null;

    if (roundRow) {
      const [guessesRes, winnerRes, countRes] = await Promise.all([
        queryWithRetry<{
          id: string;
          participant_name: string;
          guess_text: string;
          is_correct: boolean;
          created_at: Date;
        }>(
          `SELECT g.id, p.name AS participant_name, g.guess_text, g.is_correct, g.created_at
           FROM guesses g
           JOIN participants p ON p.id = g.participant_id
           WHERE g.round_id = $1
           ORDER BY g.seq DESC
           LIMIT 25`,
          [roundRow.id]
        ),
        queryWithRetry<{
          winner_name: string;
          guess_text: string;
          guessed_at: Date;
        }>(
          `SELECT p.name AS winner_name, g.guess_text, g.created_at AS guessed_at
           FROM round_winner rw
           JOIN participants p ON p.id = rw.participant_id
           JOIN guesses g ON g.id = rw.guess_id
           WHERE rw.round_id = $1`,
          [roundRow.id]
        ),
        queryWithRetry<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM guesses WHERE round_id = $1`,
          [roundRow.id]
        ),
      ]);

      const winner = winnerRes.rows[0] ?? null;
      roundDetail = {
        id: roundRow.id,
        stage: roundRow.stage,
        status: roundRow.status,
        term: roundRow.term,
        meaning: roundRow.meaning,
        aliases: roundRow.aliases,
        contestantId: roundRow.contestant_id,
        contestantName: roundRow.contestant_name,
        startedAt: roundRow.started_at
          ? new Date(roundRow.started_at).toISOString()
          : null,
        endsAt: roundRow.ends_at
          ? new Date(roundRow.ends_at).toISOString()
          : null,
        pausedRemainingMs: roundRow.paused_remaining_ms,
        durationMs: roundRow.duration_ms,
        guessCount: Number(countRes.rows[0]?.cnt ?? 0),
        winner: winner
          ? {
              name: winner.winner_name,
              guessText: winner.guess_text,
              guessedAt: new Date(winner.guessed_at).toISOString(),
            }
          : null,
        recentGuesses: guessesRes.rows.map((g) => ({
          id: g.id,
          participantName: g.participant_name,
          guessText: g.guess_text,
          isCorrect: g.is_correct,
          createdAt: new Date(g.created_at).toISOString(),
        })),
      };
    }

    return NextResponse.json(
      {
        serverNow: new Date(currentSession.server_now).toISOString(),
        sessionId: currentSession.id,
        sessionStatus: currentSession.status,
        stage: currentSession.stage,
        version: Number(currentSession.version),
        participantCount: participants.length,
        participants,
        round: roundDetail,
        housie: {
          calledNumbers,
          lastNumber:
            calledNumbers.length > 0
              ? calledNumbers[calledNumbers.length - 1]
              : null,
          prizes: PRIZE_ORDER.map((code) => {
            const info = prizeMap.get(code);
            return {
              code,
              label: PRIZE_LABELS[code],
              winnerName: info?.winnerName ?? null,
              grid: info?.grid ?? null,
            };
          }),
          ended: currentSession.status === "ended",
        },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("[admin/overview] error:", err);
    return NextResponse.json(
      { error: "Failed to load admin overview" },
      { status: 500 }
    );
  }
}
