-- WHOOP integration (API v2). Secrets and tokens are AES-GCM encrypted with a Worker secret (TOKEN_ENCRYPTION_KEY).

CREATE TABLE integration (
  provider TEXT PRIMARY KEY,
  client_id TEXT, client_secret_enc TEXT,
  access_token_enc TEXT, refresh_token_enc TEXT, expires_at TEXT, scopes TEXT, external_user_id TEXT,
  status TEXT NOT NULL DEFAULT 'not_configured' CHECK (status IN ('not_configured','configured','connected','action_needed')),
  status_detail TEXT, connected_at TEXT, last_sync_at TEXT, last_error TEXT,
  backfill_from TEXT, backfill_cursor TEXT, backfill_done INTEGER NOT NULL DEFAULT 0,
  refresh_lock_until TEXT, updated_at TEXT NOT NULL
);

CREATE TABLE oauth_state (state_hash TEXT PRIMARY KEY, provider TEXT NOT NULL, expires_at TEXT NOT NULL);

-- Raw WHOOP records (one row per WHOOP id; re-syncs overwrite in place).
CREATE TABLE whoop_cycle (
  id INTEGER PRIMARY KEY, start_at TEXT NOT NULL, end_at TEXT, tz_offset TEXT, local_date TEXT NOT NULL,
  score_state TEXT, strain REAL, kilojoule REAL, avg_hr REAL, max_hr REAL, step_count INTEGER,
  updated_at TEXT, synced_at TEXT NOT NULL
);
CREATE INDEX whoop_cycle_date ON whoop_cycle(local_date);

CREATE TABLE whoop_recovery (
  cycle_id INTEGER PRIMARY KEY, sleep_id TEXT, score_state TEXT, user_calibrating INTEGER,
  recovery_score REAL, rhr REAL, hrv_ms REAL, spo2 REAL, skin_temp_c REAL,
  updated_at TEXT, synced_at TEXT NOT NULL
);

CREATE TABLE whoop_sleep (
  id TEXT PRIMARY KEY, cycle_id INTEGER, start_at TEXT, end_at TEXT, tz_offset TEXT, local_date TEXT NOT NULL, nap INTEGER,
  score_state TEXT, in_bed_ms INTEGER, awake_ms INTEGER, light_ms INTEGER, sws_ms INTEGER, rem_ms INTEGER, asleep_ms INTEGER,
  need_ms INTEGER, debt_ms INTEGER, respiratory_rate REAL, performance_pct REAL, consistency_pct REAL, efficiency_pct REAL,
  updated_at TEXT, synced_at TEXT NOT NULL
);
CREATE INDEX whoop_sleep_date ON whoop_sleep(local_date);

CREATE TABLE whoop_workout (
  id TEXT PRIMARY KEY, start_at TEXT, end_at TEXT, tz_offset TEXT, local_date TEXT NOT NULL,
  sport_name TEXT, sport_id INTEGER, score_state TEXT, strain REAL, avg_hr REAL, max_hr REAL, kilojoule REAL,
  percent_recorded REAL, distance_m REAL, altitude_gain_m REAL, zones_json TEXT,
  updated_at TEXT, synced_at TEXT NOT NULL
);
CREATE INDEX whoop_workout_date ON whoop_workout(local_date);
