-- Phase 5: Claude connector (OAuth 2.1 + MCP), proposals with passkey approval, action items, check-ins.
-- Passkey challenges gain purposes: 'oauth' (connector consent) and 'approve:<proposal id>' (step-up). Challenges are short-lived, so rebuild.
DROP TABLE auth_challenge;
CREATE TABLE auth_challenge (
  id TEXT PRIMARY KEY, challenge TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('register','login','oauth') OR kind LIKE 'approve:%'),
  expires_at TEXT NOT NULL
);

-- Only SHA-256 hashes of secrets (client secrets, codes, tokens) are stored.
CREATE TABLE oauth_client (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, redirect_uris TEXT NOT NULL,        -- JSON array, exact-match
  secret_hash TEXT, auth_method TEXT NOT NULL CHECK (auth_method IN ('none','client_secret_post','client_secret_basic')),
  created_at TEXT NOT NULL, revoked_at TEXT
);
CREATE TABLE oauth_code (
  code_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES oauth_client(id), redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL, resource TEXT, scope TEXT NOT NULL,
  expires_at TEXT NOT NULL, used_at TEXT
);
CREATE TABLE oauth_token (
  token_hash TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('access','refresh')),
  client_id TEXT NOT NULL REFERENCES oauth_client(id), family TEXT NOT NULL, scope TEXT NOT NULL,
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT, last_used_at TEXT
);
CREATE INDEX oauth_token_family ON oauth_token(family);
CREATE INDEX oauth_token_client ON oauth_token(client_id);

-- AI-originated target changes. Nothing here changes targets until the owner approves with a fresh passkey assertion.
CREATE TABLE proposal (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('targets')),
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','superseded')),
  effective_from TEXT NOT NULL, payload TEXT NOT NULL, current_snapshot TEXT, rationale TEXT NOT NULL, evidence TEXT,
  safety TEXT NOT NULL, is_formal_review INTEGER NOT NULL DEFAULT 0, author TEXT NOT NULL, client_id TEXT,
  created_at TEXT NOT NULL, decided_at TEXT, decision_note TEXT, target_version_id TEXT REFERENCES target_version(id)
);
CREATE INDEX proposal_status ON proposal(status, created_at);

CREATE TABLE action_item (
  id TEXT PRIMARY KEY, text TEXT NOT NULL, due_date TEXT, week_start TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','dropped')),
  author TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE checkin (
  id TEXT PRIMARY KEY, local_date TEXT NOT NULL,
  energy INTEGER, hunger INTEGER, training_quality INTEGER, sleep_quality INTEGER, stress INTEGER,
  notes TEXT, author TEXT NOT NULL, created_at TEXT NOT NULL
);
