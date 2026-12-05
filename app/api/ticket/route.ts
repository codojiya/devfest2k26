import { NextRequest, NextResponse } from "next/server";
import { extractToken, hashToken } from "@/lib/auth";
import { queryWithRetry, withTransaction } from "@/lib/db";
import { getActiveSession } from "@/lib/game-db";
import { generateTicket } from "@/lib/housie";
import { TicketGrid } from "@/lib/types";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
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
    const partRes = await queryWithRetry<{ id: string }>(
      `SELECT id FROM participants
       WHERE session_id = $1 AND token_hash = $2
       LIMIT 1`,
      [session.id, tokenHash]
    );
    const participant = partRes.rows[0];
    if (!participant) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Idempotent check
    const existing = await queryWithRetry<{
      id: string;
      grid: TicketGrid;
      premarked_count: number;
    }>(
      `SELECT id, grid, premarked_count FROM tickets
       WHERE participant_id = $1 AND session_id = $2
       LIMIT 1`,
      [participant.id, session.id]
    );
    if (existing.rows[0]) {
      return NextResponse.json({
        id: existing.rows[0].id,
        grid: existing.rows[0].grid,
        premarkedCount: existing.rows[0].premarked_count,
      });
    }

    const calledRes = await queryWithRetry<{ number: number }>(
      `SELECT number FROM called_numbers WHERE session_id = $1`,
      [session.id]
    );
    const calledNumbers = calledRes.rows.map((r) => r.number);

    // Fast path: when no numbers have been called yet, claim a random unique ticket from the pre-generated pool
    if (calledNumbers.length === 0) {
      const claimed = await withTransaction(async (client) => {
        const again = await client.query<{
          id: string;
          grid: TicketGrid;
          premarked_count: number;
        }>(
          `SELECT id, grid, premarked_count FROM tickets
           WHERE participant_id = $1 AND session_id = $2
           LIMIT 1`,
          [participant.id, session.id]
        );
        if (again.rows[0]) {
          return again.rows[0];
        }

        const poolRes = await client.query<{
          id: string;
          grid: TicketGrid;
          signature: string;
        }>(
          `UPDATE ticket_pool
           SET claimed_by = $2
           WHERE id = (
             SELECT id FROM ticket_pool
             WHERE session_id = $1 AND claimed_by IS NULL
             ORDER BY random()
             LIMIT 1
             FOR UPDATE SKIP LOCKED
           )
           RETURNING id, grid, signature`,
          [session.id, participant.id]
        );

        if (poolRes.rows[0]) {
          const picked = poolRes.rows[0];
          const ins = await client.query<{
            id: string;
            grid: TicketGrid;
            premarked_count: number;
          }>(
            `INSERT INTO tickets (session_id, participant_id, grid, premarked_count, signature)
             VALUES ($1, $2, $3::jsonb, 0, $4)
             RETURNING id, grid, premarked_count`,
            [session.id, participant.id, JSON.stringify(picked.grid), picked.signature]
          );
          return ins.rows[0];
        }

        return null;
      });

      if (claimed) {
        return NextResponse.json({
          id: claimed.id,
          grid: claimed.grid,
          premarkedCount: claimed.premarked_count,
        });
      }
    }

    // Late-joiner path (or pool exhausted): generate unique ticket respecting <= 4 premarked
    for (let attempt = 0; attempt < 10; attempt++) {
      const { grid, premarkedCount, signature } = generateTicket(calledNumbers);
      try {
        const ins = await queryWithRetry<{
          id: string;
          grid: TicketGrid;
          premarked_count: number;
        }>(
          `INSERT INTO tickets (session_id, participant_id, grid, premarked_count, signature)
           VALUES ($1, $2, $3::jsonb, $4, $5)
           RETURNING id, grid, premarked_count`,
          [session.id, participant.id, JSON.stringify(grid), premarkedCount, signature]
        );
        return NextResponse.json({
          id: ins.rows[0].id,
          grid: ins.rows[0].grid,
          premarkedCount: ins.rows[0].premarked_count,
        });
      } catch (err: unknown) {
        const pgErr = err as { code?: string };
        if (pgErr?.code === "23505") {
          const raceExisting = await queryWithRetry<{
            id: string;
            grid: TicketGrid;
            premarked_count: number;
          }>(
            `SELECT id, grid, premarked_count FROM tickets
             WHERE participant_id = $1 AND session_id = $2
             LIMIT 1`,
            [participant.id, session.id]
          );
          if (raceExisting.rows[0]) {
            return NextResponse.json({
              id: raceExisting.rows[0].id,
              grid: raceExisting.rows[0].grid,
              premarkedCount: raceExisting.rows[0].premarked_count,
            });
          }
          continue;
        }
        throw err;
      }
    }

    return NextResponse.json(
      { error: "Could not generate unique ticket, please retry" },
      { status: 503 }
    );
  } catch (err) {
    console.error("[ticket] error:", err);
    return NextResponse.json(
      { error: "Failed to generate ticket" },
      { status: 500 }
    );
  }
}
