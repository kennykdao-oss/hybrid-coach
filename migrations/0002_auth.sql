-- Passkey (WebAuthn) login for the single owner. No passwords. Only public keys and hashes are stored.

CREATE TABLE auth_credential (
  id TEXT PRIMARY KEY,                 -- credential ID (base64url)
  public_key TEXT NOT NULL,            -- COSE public key (base64url)
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT, label TEXT, device_type TEXT, backed_up INTEGER,
  created_at TEXT NOT NULL, last_used_at TEXT
);

CREATE TABLE auth_challenge (
  id TEXT PRIMARY KEY, challenge TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('register','login')),
  expires_at TEXT NOT NULL
);

-- Session tokens are random 32-byte values; only their SHA-256 is stored.
CREATE TABLE auth_session (
  token_hash TEXT PRIMARY KEY, credential_id TEXT,
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL, last_seen_at TEXT, user_agent TEXT
);

-- One-time device setup codes (sent as a link fragment, never logged by servers). Only the hash is stored.
CREATE TABLE setup_code (
  code_hash TEXT PRIMARY KEY, label TEXT,
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT
);

CREATE TABLE auth_event (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, detail TEXT, created_at TEXT NOT NULL
);
CREATE INDEX auth_event_kind_time ON auth_event(kind, created_at);
