# Growsphere Live Game Night

Interactive 30–60 minute live event game for up to 500 participants on their own phones, with an admin control room (`/devkanojiya`) and a big-screen stage display (`/screen`).

## Games Included
- **Part A — Explain the Tech**: Contestant sees a tech word + meaning and explains it out loud without saying the word. Audience types guesses; atomic server-side first-match wins.
- **Part B — Guess the Tech**: Audience sees the word + meaning and gives hints out loud. Assigned player types guesses on their phone, visible live to the audience.
- **Part C — Housie (Tambola, 90 numbers)**: Auto-generated 3x9 tickets with automatic marking, server-side number calling, deterministic `join_seq` tie-breaking, late-joiner fairness (<= 4 pre-marked, no instant prize), and undo-with-replay.

## Tech Stack
- **Framework**: Next.js 15 (App Router, TypeScript, Tailwind CSS)
- **Database**: Neon Postgres (`@neondatabase/serverless` `Pool` in production, `pg` `Pool` for localhost dev/tests)
- **Validation & Utils**: `zod`, `qrcode`, `vitest`, `tsx`

## Environment Variables

Copy `.env.example` to `.env.local` and fill in values:
- `DATABASE_URL`: Neon pooled connection string (`-pooler`) in production, or local Postgres URL for dev.
- `TEST_DATABASE_URL` (optional): Local Postgres or Neon dev branch URL for `npm test` and `npm run simulate`.
- `ADMIN_KEY`: Secret password for `/devkanojiya`.
- `COOKIE_SECRET`: Long random string (32+ chars) for HMAC-SHA256 signing of the 12-hour admin session cookie.
- `NEXT_PUBLIC_JOIN_URL` (optional): Canonical public URL encoded in QR codes (defaults to `window.location.origin`).

## Local Setup

```bash
npm install
cp .env.example .env.local
# Edit .env.local with your DATABASE_URL, ADMIN_KEY, COOKIE_SECRET
npm run migrate
npm run dev
```

## Running Tests & Load Simulation

```bash
npm test                 # Unit (10,000 tickets, guess matching, word bank) + Integration tests
npm run lint             # ESLint check
npm run build            # Production Next.js build
npm run start            # Start production server on port 3000
npm run simulate         # 500-phone load & chaos simulation (writes reports/load-test.md)
npm run check-invariants # Verify DB invariants after simulation
```

## Neon & Vercel Deployment

1. **Neon Setup**:
   - Create/use a Neon project (Postgres). Copy the **pooled** connection string (`-pooler`) for `DATABASE_URL`.
   - Run migrations against Neon: `npm run migrate`.
2. **Vercel Deploy**:
   - Push this repo to GitHub and import into Vercel (Hobby plan).
   - Set Environment Variables in Vercel Project Settings:
     - `DATABASE_URL` (Neon pooled URL)
     - `ADMIN_KEY`
     - `COOKIE_SECRET`
     - `NEXT_PUBLIC_JOIN_URL` (your production URL, e.g. `https://game.yourdomain.com`)
   - Deploy. Verify `GET /api/health` returns `{"ok":true,"db":"up"}`.

## Free-Tier Capacity Estimate (500 Users, 60 Minutes)

- **Vercel Hobby Function Invocations**:
  - Polling `/api/state` every ~3.5s (3s + 0–1000ms jitter) with `Cache-Control: public, s-maxage=1, stale-while-revalidate=2` coalesces ~500 clients per edge POP into ~1 origin invocation every 1–2s (~1,800–3,600 invocations/hr per active POP, typically < 15,000 total invocations/hr across regional POPs).
  - One-time calls (`/api/join`, `/api/me`, `/api/ticket`): ~1,500 invocations.
  - Round word fetches (`/api/me/round` only on version/roundId change, ~15 rounds): ~7,500 invocations.
  - Guesses (`/api/guess`, ~10 guesses/user across Part A): ~5,000 invocations.
  - **Total**: ~30,000 invocations for the entire 1-hour event (well within Vercel Hobby's 1M/month free allowance).
- **Neon Free Compute-Hours**:
  - Active event duration: 1 hour of continuous light OLTP queries (~1 CU-hour, well within Neon Free's 100 CU-hours/month).

## Event-Day Runbook

1. **10 minutes before doors open**:
   - Open `https://<your-domain>/api/health` in a browser to wake Neon from scale-to-zero and confirm `{"ok":true,"db":"up"}`.
2. **Open Admin Control Room**:
   - Navigate to `https://<your-domain>/devkanojiya` and unlock with `ADMIN_KEY`.
   - Click **New Game / Reset** -> **Confirm Reset** if starting fresh.
3. **Project Stage Display**:
   - Open `https://<your-domain>/screen` on the venue projector/TV. Audience scans the QR code in the corner to join `/`.
4. **Run the Show**:
   - Watch the live participant counter on `/devkanojiya` and `/screen`.
   - Switch between **Part A**, **Part B**, and **Part C** tabs as you host each segment.
5. **Backup Plan if Venue Wi-Fi Fails**:
   - Audience phones can use mobile data (4G/5G); payload size of `/api/state` is < 3 KB.
   - If the host laptop loses Wi-Fi, open `/devkanojiya` on your own phone over 4G/5G—the admin UI is fully mobile-responsive.

## Troubleshooting
- **503 on `/api/health`**: Neon compute is waking up or `DATABASE_URL` is wrong. Refresh once after 2–3 seconds.
- **429 on `/devkanojiya` login**: 5 wrong password attempts in 1 minute; wait 60 seconds and retry.
- **Phone stuck on old state**: Tap browser refresh; `localStorage` preserves participant identity and fetches latest server state.
