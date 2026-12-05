import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  ADMIN_COOKIE_NAME,
  clearLoginAttempts,
  createAdminCookieValue,
  getClientIp,
  isAdminRequest,
  isLoginRateLimited,
  recordFailedLoginAttempt,
  verifyAdminPassword,
} from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const loginSchema = z.object({
  password: z.string(),
});

export async function GET(req: NextRequest) {
  return NextResponse.json(
    { authenticated: isAdminRequest(req) },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);

  if (isLoginRateLimited(ip)) {
    return NextResponse.json(
      { error: "Too many wrong attempts. Please wait 1 minute." },
      { status: 429 }
    );
  }

  const body = await req.json().catch(() => ({}));
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  if (!verifyAdminPassword(parsed.data.password)) {
    recordFailedLoginAttempt(ip);
    return NextResponse.json({ error: "Invalid password" }, { status: 401 });
  }

  clearLoginAttempts(ip);
  const cookieValue = createAdminCookieValue();
  const res = NextResponse.json({ ok: true });
  res.cookies.set(ADMIN_COOKIE_NAME, cookieValue, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 12 * 60 * 60,
    path: "/",
  });
  return res;
}
