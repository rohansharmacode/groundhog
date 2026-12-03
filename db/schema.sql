-- Section 7 of docs/CONTEXT.md. Postgres.
CREATE TABLE IF NOT EXISTS accounts (
  id text PRIMARY KEY,
  creem_customer_id text,
  creem_credit_account_id text,
  balance_cached integer NOT NULL DEFAULT 0,
  api_key_hash text NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts(id),
  set_id text NOT NULL,
  as_of timestamptz NOT NULL,
  mode text NOT NULL CHECK (mode IN ('frozen', 'live')),
  model text NOT NULL,
  status text NOT NULL DEFAULT 'created',
  contaminated boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS run_questions (
  run_id text NOT NULL REFERENCES runs(id),
  question_id text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'paused_payment', 'done', 'error')),
  transcript jsonb NOT NULL DEFAULT '[]',
  pending_tool_use jsonb,
  PRIMARY KEY (run_id, question_id)
);

CREATE TABLE IF NOT EXISTS tool_calls (
  id text PRIMARY KEY, -- idempotency key
  run_id text NOT NULL REFERENCES runs(id),
  question_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('search', 'fetch')),
  credits integer NOT NULL,
  keenable_cost_usd numeric(12, 6),
  state text NOT NULL CHECK (state IN ('reserved', 'debited', 'settled', 'reversed')),
  result jsonb
);

CREATE TABLE IF NOT EXISTS served_documents (
  run_id text NOT NULL REFERENCES runs(id),
  question_id text NOT NULL,
  tool_call_id text NOT NULL REFERENCES tool_calls(id),
  url text NOT NULL,
  acquired_at timestamptz NOT NULL,
  published_at timestamptz,
  leaked boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS forecasts (
  run_id text NOT NULL REFERENCES runs(id),
  question_id text NOT NULL,
  probability double precision NOT NULL CHECK (probability >= 0 AND probability <= 1),
  rationale text NOT NULL DEFAULT '',
  model_cost_usd numeric(12, 6) NOT NULL DEFAULT 0,
  PRIMARY KEY (run_id, question_id)
);

CREATE TABLE IF NOT EXISTS webhook_events (
  event_id text NOT NULL,
  order_id text,
  processed_at timestamptz,
  CONSTRAINT webhook_events_event_id_key UNIQUE (event_id)
);

CREATE TABLE IF NOT EXISTS credit_grants (
  order_id text NOT NULL,
  credits integer NOT NULL,
  granted_at timestamptz,
  CONSTRAINT credit_grants_order_id_key UNIQUE (order_id)
);

CREATE TABLE IF NOT EXISTS replay_store (
  run_id text NOT NULL REFERENCES runs(id),
  seq integer NOT NULL,
  source text NOT NULL CHECK (source IN ('keenable', 'model')),
  request jsonb,
  response jsonb NOT NULL,
  PRIMARY KEY (run_id, seq)
);

-- Runner lease and model usage (section 8). ALTER keeps databases made from the first schema working.
ALTER TABLE run_questions ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
ALTER TABLE run_questions ADD COLUMN IF NOT EXISTS usage jsonb NOT NULL DEFAULT '{"input_tokens":0,"output_tokens":0}';

-- Deploy settings written by POST /api/admin/setup (webhook secret, CREEM product ids). Env vars win over rows.
CREATE TABLE IF NOT EXISTS settings (
  key text PRIMARY KEY,
  value text NOT NULL
);

-- Lease fencing (sections 8 and 9). claim_token changes on every claim. A request writes only while it holds the token.
ALTER TABLE run_questions ADD COLUMN IF NOT EXISTS claim_token text;
ALTER TABLE tool_calls ADD COLUMN IF NOT EXISTS claim_token text;
-- Age of a reserved row, for the balance refresh (lib/db.ts setBalance).
ALTER TABLE tool_calls ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

-- API v2 (docs/api-v2.md). Run creation time, for the "latest" leaderboard entry and the leak pair.
ALTER TABLE runs ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
-- Rate limit of POST /v1/keys: 5 per IP per hour. The IP is stored as a SHA-256 hash only.
CREATE TABLE IF NOT EXISTS key_requests (
  ip_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS key_requests_ip_time ON key_requests (ip_hash, created_at);
-- Opt-in sharing: null until the owner calls POST /v1/runs/{id}/share. 128 random bits, never the run id.
ALTER TABLE runs ADD COLUMN IF NOT EXISTS share_id text;
CREATE UNIQUE INDEX IF NOT EXISTS runs_share_id ON runs (share_id);

-- Rolling backtest (docs/rolling.md). One group per POST /v1/rolling, one row per frozen run in it.
CREATE TABLE IF NOT EXISTS rolling_groups (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts(id),
  model text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS rolling_runs (
  rolling_id text NOT NULL REFERENCES rolling_groups(id),
  run_id text NOT NULL REFERENCES runs(id),
  set_id text NOT NULL,
  position int NOT NULL,
  PRIMARY KEY (rolling_id, run_id)
);

-- Keenable gives no acquired_at for some documents (live fetch). Such a row is stored with
-- acquired_at NULL and leaked = true (unknown counts as after the cutoff). Idempotent: a second run changes nothing.
ALTER TABLE served_documents ALTER COLUMN acquired_at DROP NOT NULL;
