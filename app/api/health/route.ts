import { NextResponse } from "next/server";
import { queryWithRetry } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const res = await queryWithRetry<{ now: Date }>(`SELECT NOW() AS now`);
    return NextResponse.json(
      {
        ok: true,
        db: "up",
        serverNow: new Date(res.rows[0].now).toISOString(),
      },
      { status: 200 }
    );
  } catch (err) {
    console.error("[health] DB check failed:", err);
    return NextResponse.json(
      { ok: false, db: "down" },
      { status: 503 }
    );
  }
}
