-- Write-only tokens for devices that push data (the iPhone Shortcut). Only the SHA-256 of each token is stored.
CREATE TABLE device_token (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL CHECK (scope IN ('apple_health')),
  created_at TEXT NOT NULL, last_used_at TEXT, last_payload_summary TEXT, revoked_at TEXT
);
