-- Phone notifications (Web Push to the home-screen app). D-041.
-- Subscriptions are per device. The endpoint is a capability URL at the browser's push service: never exported or shown.
CREATE TABLE push_subscription (
  id TEXT PRIMARY KEY, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, label TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_sent_at TEXT, last_error TEXT, failures INTEGER NOT NULL DEFAULT 0, revoked_at TEXT
);
-- The server's VAPID signing key, generated on first use; private key encrypted with TOKEN_ENCRYPTION_KEY.
CREATE TABLE push_key (
  id TEXT PRIMARY KEY CHECK (id = 'vapid'), public_key TEXT NOT NULL, private_jwk_enc TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE notification_pref (
  kind TEXT PRIMARY KEY CHECK (kind IN ('checkin', 'morning', 'evening')),
  enabled INTEGER NOT NULL DEFAULT 1, hour INTEGER NOT NULL CHECK (hour BETWEEN 0 AND 23), updated_at TEXT NOT NULL
);
INSERT INTO notification_pref (kind, enabled, hour, updated_at) VALUES
  ('checkin', 1, 11, '2026-12-13T00:00:00Z'), ('morning', 1, 7, '2026-12-13T00:00:00Z'), ('evening', 1, 20, '2026-12-13T00:00:00Z');
-- One row per reminder per local day: claimed before sending, so a reminder never goes out twice.
CREATE TABLE notification_log (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, local_date TEXT NOT NULL, title TEXT, body TEXT,
  sent INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, UNIQUE (kind, local_date)
);
