CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status text NOT NULL CHECK (status IN ('open', 'ended')),
  stage text NOT NULL CHECK (stage IN ('lobby', 'A', 'B', 'C')),
  version bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS participants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  name text NOT NULL,
  token_hash text NOT NULL,
  join_seq int NOT NULL,
  joined_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, join_seq)
);

CREATE INDEX IF NOT EXISTS idx_participants_session ON participants(session_id);
CREATE INDEX IF NOT EXISTS idx_participants_token_hash ON participants(token_hash);

CREATE TABLE IF NOT EXISTS tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  participant_id uuid NOT NULL UNIQUE REFERENCES participants(id) ON DELETE CASCADE,
  grid jsonb NOT NULL,
  premarked_count int NOT NULL CHECK (premarked_count BETWEEN 0 AND 4),
  signature text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, signature)
);

CREATE INDEX IF NOT EXISTS idx_tickets_session ON tickets(session_id);

CREATE TABLE IF NOT EXISTS called_numbers (
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  number int NOT NULL CHECK (number BETWEEN 1 AND 90),
  seq int NOT NULL,
  called_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, number),
  UNIQUE (session_id, seq)
);

CREATE TABLE IF NOT EXISTS prize_winners (
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  prize_code text NOT NULL CHECK (prize_code IN ('P1', 'P2', 'P3', 'P4', 'P5')),
  participant_id uuid NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  number_seq int NOT NULL,
  awarded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, prize_code),
  UNIQUE (session_id, participant_id)
);

CREATE TABLE IF NOT EXISTS tech_words (
  id serial PRIMARY KEY,
  term text NOT NULL UNIQUE,
  meaning text NOT NULL,
  aliases text[] NOT NULL DEFAULT '{}',
  category text NOT NULL,
  difficulty text NOT NULL DEFAULT 'medium'
);

CREATE TABLE IF NOT EXISTS tech_rounds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  stage text NOT NULL CHECK (stage IN ('A', 'B')),
  word_id int NOT NULL REFERENCES tech_words(id),
  term text NOT NULL,
  meaning text NOT NULL,
  contestant_id uuid REFERENCES participants(id) ON DELETE SET NULL,
  status text NOT NULL CHECK (status IN ('pending', 'running', 'paused', 'matched', 'expired', 'skipped')),
  started_at timestamptz,
  ends_at timestamptz,
  paused_remaining_ms int,
  duration_ms int NOT NULL DEFAULT 300000,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tech_rounds_session ON tech_rounds(session_id, created_at DESC);

CREATE TABLE IF NOT EXISTS guesses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id uuid NOT NULL REFERENCES tech_rounds(id) ON DELETE CASCADE,
  participant_id uuid NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  guess_text text NOT NULL,
  is_correct boolean NOT NULL,
  seq bigserial,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_guesses_round_seq ON guesses(round_id, seq);

CREATE TABLE IF NOT EXISTS round_winner (
  round_id uuid PRIMARY KEY REFERENCES tech_rounds(id) ON DELETE CASCADE,
  participant_id uuid NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  guess_id uuid NOT NULL REFERENCES guesses(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS game_events (
  id bigserial PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_game_events_session ON game_events(session_id, id DESC);
