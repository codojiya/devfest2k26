import { NextRequest, NextResponse } from "next/server";
import { extractToken, hashToken } from "@/lib/auth";
import { queryWithRetry } from "@/lib/db";
import { getActiveSession } from "@/lib/game-db";
import { PRIZE_LABELS, PrizeCode, TicketGrid } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const token = extractToken(req);
    if (!token) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const session = await getActiveSession();
    if (!session) {
      return NextResponse.json({ error: "No active session" }, { status: 404 });
    }

    const tokenHash = hashToken(token);
    const partRes = await queryWithRetry<{
      id: string;
      name: string;
      join_seq: number;
    }>(
      `SELECT id, name, join_seq FROM participants
       WHERE session_id = $1 AND token_hash = $2
       LIMIT 1`,
      [session.id, tokenHash]
    );
    const participant = partRes.rows[0];
    if (!participant) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const [ticketRes, prizeRes] = await Promise.all([
      queryWithRetry<{
        id: string;
        grid: TicketGrid;
        premarked_count: number;
      }>(
        `SELECT id, grid, premarked_count FROM tickets
         WHERE participant_id = $1 AND session_id = $2
         LIMIT 1`,
        [participant.id, session.id]
      ),
      queryWithRetry<{ prize_code: PrizeCode }>(
        `SELECT prize_code FROM prize_winners
         WHERE session_id = $1 AND participant_id = $2
         LIMIT 1`,
        [session.id, participant.id]
      ),
    ]);

    const ticket = ticketRes.rows[0] ?? null;
    const wonPrizeCode = prizeRes.rows[0]?.prize_code ?? null;

    return NextResponse.json({
      participantId: participant.id,
      name: participant.name,
      joinSeq: participant.join_seq,
      sessionId: session.id,
      ticket: ticket
        ? {
            id: ticket.id,
            grid: ticket.grid,
            premarkedCount: ticket.premarked_count,
          }
        : null,
      wonPrize: wonPrizeCode
        ? { code: wonPrizeCode, label: PRIZE_LABELS[wonPrizeCode] }
        : null,
    });
  } catch (err) {
    console.error("[me] error:", err);
    return NextResponse.json({ error: "Failed to load profile" }, { status: 500 });
  }
}
