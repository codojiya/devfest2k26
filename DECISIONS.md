# Architecture & Design Decisions

## Neon Provisioning & Services (Section 3b)
- **Neon CLI (`neon init` vs `neon deploy`)**: `neon init -y --org-id org-lucky-forest-18550279 --project-id purple-wind-85698985 --branch production --services postgres,auth,ai-gateway,functions,realtime` succeeded and generated `neon.ts` and `.neon`. `neon deploy` requires an interactive browser login (`neon login`) or API key which was not available in the non-interactive agent shell. Therefore, all local development, migrations, integration tests, and 500-phone load simulations were executed against local PostgreSQL 17.6 using the `pg` driver via `lib/db.ts`, which automatically switches to `@neondatabase/serverless` `Pool` when `DATABASE_URL` points to a non-localhost Neon URL.
- **Postgres**: Core database for all game state, transactions, `FOR UPDATE` locking, and `ON CONFLICT` guarantees.
- **Realtime**: Intentionally unused. CDN-cached polling (`Cache-Control: public, s-maxage=1, stale-while-revalidate=2`) on `GET /api/state` handles 500 simultaneous clients within Vercel Hobby and Neon Free limits with zero WebSocket connections and deterministic fallback.
- **Auth**: Intentionally unused for audience (name-only join per Section 4). Admin uses server-side `ADMIN_KEY` constant-time verification and HMAC-SHA256 signed httpOnly cookies (`COOKIE_SECRET`) at `/devkanojiya`.
- **AI Gateway & Functions**: Provisioned in `neon.ts` per Section 3b, intentionally unused for game logic to keep all backend logic in Next.js Route Handlers and stay strictly within free-tier limits.

## Database & Concurrency
- **Driver abstraction (`lib/db.ts`)**: Uses `pg.Pool` when `DATABASE_URL` targets `localhost` or `127.0.0.1`, and `@neondatabase/serverless` `Pool` otherwise. Pool size is capped at `max: 5` per serverless instance with `finally { client.release() }`. Includes a retry-once wrapper for transient cold-start connection errors.
- **Single active session**: `sessions` table scopes all data cleanly. The newest `open` session (or most recent session if ended in Part C) is the active session for `/api/state` and `/api/join`. Admin "New game / reset" ends any open session and creates a fresh `open` session in `lobby` stage.

## Part A & B Rounds
- **Word selection**: Picks a random `tech_words` row not yet used in the current session; if all words in the bank have been used in the session, falls back to any random word from `tech_words`.
- **Lazy timer expiry**: Computed on read and on guess by comparing `ends_at <= NOW()` in SQL, avoiding background cron jobs.
- **Guess matching**: Lowercase, trim, collapse whitespace, strip punctuation, and compare both with spaces preserved and with spaces/hyphens removed against `term` and all `aliases`. Edit distance <= 1 (Levenshtein) is allowed only when the normalized target term/alias has length >= 8.
- **Spam guard**: In-memory sliding window (max 5 guesses per second per participant ID) in `lib/auth.ts`, returning HTTP 429 if exceeded.

## Part C Housie (Tambola)
- **Ticket generation & late-joiner <= 4 premarked**: Generates a valid 3x9 ticket (5 numbers per row, 15 total, column ranges 1-9, 10-19, ..., 80-90, >=1 per column, sorted ascending per column). If `calledCount > 0`, swaps numbers within columns (called <-> uncalled) until `premarked_count === Math.min(4, calledCount)`, re-verifying column sorting, 5-per-row, and zero completed prizes. Retries on duplicate `signature` (`ON CONFLICT` / unique constraint).
- **Tie-breaker**: When multiple participants qualify for a prize on the same called number, the participant with the lowest `join_seq` (earliest joiner) wins. Each participant can win at most one prize per session.
- **Undo last number**: Deletes the latest `called_numbers` row, deletes all `prize_winners` for the session, and replays remaining `called_numbers` in `seq` order through the exact same prize award logic inside a single transaction.

## UI & Palette
- **10-color vivid palette**: Chosen deterministically or randomly on stage/screen change and persisted in component state (and `sessionStorage`) so polling never flickers the background color. All text uses high-contrast white/dark ink on the white rounded card.
- **Desktop notice on `/`**: Shown on viewports >= 768px with a dismiss/continue option or clear "Please open on your phone" card + join URL, while keeping mobile 360px+ experience primary.
