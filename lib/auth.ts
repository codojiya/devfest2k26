import crypto from "crypto";
import { NextRequest } from "next/server";

export const ADMIN_COOKIE_NAME = "gs_admin_session";
const ADMIN_COOKIE_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

// In-memory rate limiters (per serverless instance)
const loginAttemptsByIp = new Map<string, number[]>();
const guessTimestampsByParticipant = new Map<string, number[]>();

export function generateParticipantToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    // Still run timingSafeEqual on equal-length buffer to avoid length timing leak
    const dummy = Buffer.alloc(bufA.length);
    crypto.timingSafeEqual(bufA, dummy);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function getCookieSecret(): string {
  const secret = process.env.COOKIE_SECRET;
  if (!secret) {
    throw new Error("COOKIE_SECRET environment variable is not set");
  }
  return secret;
}

export function verifyAdminPassword(candidate: string): boolean {
  const expected = process.env.ADMIN_KEY;
  if (!expected) {
    throw new Error("ADMIN_KEY environment variable is not set");
  }
  return constantTimeEqual(candidate, expected);
}

export function createAdminCookieValue(): string {
  const expiresAt = Date.now() + ADMIN_COOKIE_TTL_MS;
  const payload = `${expiresAt}.${crypto.randomBytes(16).toString("hex")}`;
  const sig = crypto
    .createHmac("sha256", getCookieSecret())
    .update(payload)
    .digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyAdminCookieValue(value: string | undefined): boolean {
  if (!value) return false;
  const parts = value.split(".");
  if (parts.length !== 3) return false;
  const [expiresAtStr, nonce, sig] = parts;
  const expiresAt = Number(expiresAtStr);
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return false;

  const payload = `${expiresAtStr}.${nonce}`;
  const expectedSig = crypto
    .createHmac("sha256", getCookieSecret())
    .update(payload)
    .digest("base64url");
  return constantTimeEqual(sig, expectedSig);
}

export function extractToken(req: NextRequest): string | null {
  const auth = req.headers.get("authorization");
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  return req.headers.get("x-participant-token")?.trim() || null;
}

export function isAdminRequest(req: NextRequest): boolean {
  const cookie = req.cookies.get(ADMIN_COOKIE_NAME)?.value;
  return verifyAdminCookieValue(cookie);
}

export function getClientIp(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) {
    return fwd.split(",")[0].trim();
  }
  return req.headers.get("x-real-ip") || "unknown";
}

export function isLoginRateLimited(ip: string): boolean {
  const now = Date.now();
  const windowStart = now - 60_000;
  const recent = (loginAttemptsByIp.get(ip) || []).filter(
    (t) => t > windowStart
  );
  loginAttemptsByIp.set(ip, recent);
  return recent.length >= 5;
}

export function recordFailedLoginAttempt(ip: string): void {
  const now = Date.now();
  const windowStart = now - 60_000;
  const recent = (loginAttemptsByIp.get(ip) || []).filter(
    (t) => t > windowStart
  );
  recent.push(now);
  loginAttemptsByIp.set(ip, recent);
}

export function clearLoginAttempts(ip: string): void {
  loginAttemptsByIp.delete(ip);
}

export function checkGuessSpam(participantId: string): boolean {
  const now = Date.now();
  const windowStart = now - 1000; // 1 second
  const recent = (guessTimestampsByParticipant.get(participantId) || []).filter(
    (t) => t > windowStart
  );
  if (recent.length >= 5) {
    guessTimestampsByParticipant.set(participantId, recent);
    return false; // rate limited
  }
  recent.push(now);
  guessTimestampsByParticipant.set(participantId, recent);
  return true;
}

export function resetRateLimitersForTest(): void {
  loginAttemptsByIp.clear();
  guessTimestampsByParticipant.clear();
}
