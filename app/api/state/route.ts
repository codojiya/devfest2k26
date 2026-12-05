import { NextResponse } from "next/server";
import { getPublicState } from "@/lib/game-db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const state = await getPublicState();
    if (!state) {
      return NextResponse.json(
        { error: "No active game session" },
        { status: 404 }
      );
    }

    return NextResponse.json(state, {
      status: 200,
      headers: {
        "Cache-Control": "public, s-maxage=1, stale-while-revalidate=2",
      },
    });
  } catch (err) {
    console.error("[state] error:", err);
    return NextResponse.json(
      { error: "Failed to load state" },
      { status: 500 }
    );
  }
}
