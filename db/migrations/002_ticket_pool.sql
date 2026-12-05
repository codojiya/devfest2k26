CREATE TABLE IF NOT EXISTS ticket_pool (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  grid jsonb NOT NULL,
  signature text NOT NULL,
  claimed_by uuid UNIQUE REFERENCES participants(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, signature)
);

CREATE INDEX IF NOT EXISTS idx_ticket_pool_unclaimed
  ON ticket_pool(session_id)
  WHERE claimed_by IS NULL;
