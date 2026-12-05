import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { generateParticipantToken, hashToken } from "@/lib/auth";
import { queryWithRetry, withTransaction } from "@/lib/db";
import { getActiveSession } from "@/lib/game-db";

export const runtime = "nodejs";

const joinSchema = z.object({
  name: z.string().optional(),
  token: z.string().optional(),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const parsed = joinSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    }

    const session = await getActiveSession();
    if (!session) {
      return NextResponse.json(
        { error: "No active game session" },
        { status: 404 }
      );
    }

    // Idempotent re-join if token is valid in the active session
    const incomingToken = parsed.data.token?.trim();
    if (incomingToken) {
      const tokenHash = hashToken(incomingToken);
      const existing = await queryWithRetry<{
        id: string;
        name: string;
        join_seq: number;
      }>(
        `SELECT id, name, join_seq FROM participants
         WHERE session_id = $1 AND token_hash = $2
         LIMIT 1`,
        [session.id, tokenHash]
      );
      if (existing.rows[0]) {
        return NextResponse.json({
          participantId: existing.rows[0].id,
          name: existing.rows[0].name,
          token: incomingToken,
          joinSeq: existing.rows[0].join_seq,
          sessionId: session.id,
        });
      }
    }

    const cleanName = (parsed.data.name ?? "").trim();
    if (cleanName.length === 0) {
      return NextResponse.json(
        { error: "Please enter your name" },
        { status: 400 }
      );
    }
    if (cleanName.length > 30) {
      return NextResponse.json(
        { error: "Name must be 30 characters or fewer" },
        { status: 400 }
      );
    }

    const token = generateParticipantToken();
    const tokenHash = hashToken(token);

    const created = await withTransaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        session.id,
      ]);
      const seqRes = await client.query<{ next_seq: number }>(
        `SELECT COALESCE(MAX(join_seq), 0) + 1 AS next_seq
         FROM participants
         WHERE session_id = $1`,
        [session.id]
      );
      const joinSeq = seqRes.rows[0].next_seq;
      const ins = await client.query<{ id: string }>(
        `INSERT INTO participants (session_id, name, token_hash, join_seq)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [session.id, cleanName, tokenHash, joinSeq]
      );
      return { id: ins.rows[0].id, joinSeq };
    });

    return NextResponse.json({
      participantId: created.id,
      name: cleanName,
      token,
      joinSeq: created.joinSeq,
      sessionId: session.id,
    });
  } catch (err) {
    console.error("[join] error:", err);
    return NextResponse.json({ error: "Join failed" }, { status: 500 });
  }
}
