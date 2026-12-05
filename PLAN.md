# Growsphere Live Game Night - Project Plan

## File Tree

```
d:\devfest\
├── .env.example
├── .gitignore
├── DECISIONS.md
├── PLAN.md
├── README.md
├── TESTING.md
├── neon.ts
├── next.config.ts
├── package.json
├── tsconfig.json
├── vitest.config.ts
├── db/
│   └── migrations/
│       └── 001_init.sql
├── lib/
│   ├── auth.ts           # Token hashing, cookie signing, constant-time compare, rate limiting
│   ├── db.ts             # Pool abstraction (@neondatabase/serverless vs pg for localhost)
│   ├── housie.ts         # 90-number ticket generator, late-joiner swapper, prize evaluator
│   ├── rounds.ts         # Guess normalization, edit distance, Part A/B round helpers
│   ├── seed-words.ts     # 100+ curated tech words with meanings & aliases
│   └── types.ts          # Shared TypeScript interfaces
├── scripts/
│   ├── migrate.ts        # Plain SQL migration runner + seed runner
│   ├── simulate.ts       # 500-phone load & chaos simulation
│   ├── check-invariants.ts # Post-run DB invariant verifier
│   └── screenshot.ts     # Playwright mobile (360px) & stage screenshot capture
├── app/
│   ├── layout.tsx
│   ├── globals.css
│   ├── page.tsx          # Audience SPA (Join -> Lobby -> Part A -> Part B -> Part C)
│   ├── devkanojiya/
│   │   └── page.tsx      # Secret admin control room
│   ├── screen/
│   │   └── page.tsx      # Stage big-screen display
│   └── api/
│       ├── health/route.ts
│       ├── state/route.ts
│       ├── join/route.ts
│       ├── me/route.ts
│       ├── me/round/route.ts
│       ├── ticket/route.ts
│       ├── guess/route.ts
│       └── admin/
│           ├── route.ts
│           ├── login/route.ts
│           └── overview/route.ts
├── components/
│   ├── Logo.tsx
│   ├── ConnectionChip.tsx
│   ├── AudienceGame.tsx
│   ├── HousieTicket.tsx
│   └── AdminDashboard.tsx
├── tests/
│   ├── unit/
│   │   ├── housie.test.ts
│   │   ├── rounds.test.ts
│   │   └── words.test.ts
│   └── integration/
│       └── game.test.ts
└── reports/
    ├── load-test.md
    └── screens/
```

## Task Checklist

- [ ] **Phase 1: Neon Provisioning & Scaffold**
  - [ ] Run `neon init` and `neon deploy`
  - [ ] Read installed Neon agent skills
  - [ ] Scaffold Next.js 15/16 App Router + TypeScript + Tailwind + Vitest + Playwright
  - [ ] Configure `.gitignore` and `.env.example`
- [ ] **Phase 2: Database Layer & Migrations**
  - [ ] `lib/db.ts` supporting `@neondatabase/serverless` Pool and `pg` Pool for localhost
  - [ ] `db/migrations/001_init.sql` with all required tables, constraints, and indexes
  - [ ] `lib/seed-words.ts` with 110+ curated tech words
  - [ ] `scripts/migrate.ts` runner
- [ ] **Phase 3: Core Engines & Unit Tests**
  - [ ] `lib/housie.ts` (3x9 generator, <=4 premarked late-join swapper, P1-P5 evaluator)
  - [ ] `lib/rounds.ts` (guess normalization, edit distance >=8 chars)
  - [ ] Unit tests: 10,000 tickets, prize evaluator, guess normalization, word bank validation
- [ ] **Phase 4: API Route Handlers & Auth**
  - [ ] `lib/auth.ts` (SHA-256 token hash, HMAC cookie, login rate limit, guess spam guard)
  - [ ] `/api/health`, `/api/state` (CDN cached, zero secrets), `/api/join`
  - [ ] `/api/me`, `/api/me/round`, `/api/ticket`, `/api/guess`
  - [ ] `/api/admin/login`, `/api/admin`, `/api/admin/overview`
- [ ] **Phase 5: Integration Tests**
  - [ ] Join & idempotent re-join, late join
  - [ ] Housie 90-number full game, late-join <=4 premarked, undo & replay
  - [ ] Part A 200-parallel-guess single-winner test
  - [ ] Part B player-only guess & live feed
  - [ ] Timer lifecycle (pause/resume/restart/changeWord/expiry)
  - [ ] Secret leakage & auth/401/404/429 tests
- [ ] **Phase 6: UI (Audience, Admin, Stage)**
  - [ ] `Logo.tsx`, palette system, mobile-first 360px single-color card layout
  - [ ] Audience `/` (desktop prompt, join, lobby, A, B, C with audio celebration)
  - [ ] Admin `/devkanojiya` (noindex, login, tabs A/B/C, participant search, round/timer/housie controls)
  - [ ] Stage `/screen` (QR code, timer, number board, winners, no secret words)
- [ ] **Phase 7: Load Simulation, Verification & Docs**
  - [ ] `scripts/simulate.ts` (500 virtual phones) & `scripts/check-invariants.ts`
  - [ ] Playwright screenshots in `reports/screens/`
  - [ ] `DECISIONS.md`, `TESTING.md`, `README.md`, `reports/load-test.md`
  - [ ] Final `npm run build`, `npm run lint`, `npm test`, `npm run simulate`, invariants check
