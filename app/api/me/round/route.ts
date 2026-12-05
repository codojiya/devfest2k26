import { NextRequest, NextResponse } from "next/server";
import { extractToken, hashToken } from "@/lib/auth";
import { queryWithRetry } from "@/lib/db";
import { expireStaleRounds, getActiveSession } from "@/lib/game-db";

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

    await expireStaleRounds(session.id);

    const roundRes = await queryWithRetry<{
      id: string;
      stage: "A" | "B";
      status: string;
      term: string;
      meaning: string;
      contestant_id: string | null;
    }>(
      `SELECT id, stage, status, term, meaning, contestant_id
       FROM tech_rounds
       WHERE session_id = $1
       ORDER BY created_at DESC
       LIMIT 1`,
      [session.id]
    );
    const round = roundRes.rows[0];
    if (!round) {
      return NextResponse.json({
        roundId: null,
        isContestant: false,
        word: null,
        meaning: null,
      });
    }

    const isContestant = round.contestant_id === participant.id;
    // Part A: ONLY contestant sees word + meaning
    // Part B: ONLY non-contestant (audience) sees word + meaning
    const canSeeWord =
      (round.stage === "A" && isContestant) ||
      (round.stage === "B" && !isContestant);

    return NextResponse.json({
      roundId: round.id,
      stage: round.stage,
      status: round.status,
      isContestant,
      word: canSeeWord ? round.term : null,
      meaning: canSeeWord ? round.meaning : null,
    });
  } catch (err) {
    console.error("[me/round] error:", err);
    return NextResponse.json(
      { error: "Failed to load round info" },
      { status: 500 }
    );
  }
}
