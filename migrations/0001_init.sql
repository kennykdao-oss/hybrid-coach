-- HYBRID schema v1 (Phase 2: data foundation).
-- Canonical units: kg, kcal, g, mg, mL. Instants are UTC ISO-8601; calendar days are local_date 'YYYY-MM-DD' + tz.
-- Tiers: raw_record (immutable source payloads) -> canonical tables -> derived (computed at read time for now).

PRAGMA foreign_keys = ON;

CREATE TABLE user_profile (
  id TEXT PRIMARY KEY DEFAULT 'owner',
  display_name TEXT, birth_date TEXT, height_cm REAL, sex TEXT,
  tz TEXT NOT NULL DEFAULT 'America/New_York',
  display_weight_unit TEXT NOT NULL DEFAULT 'lb' CHECK (display_weight_unit IN ('lb','kg')),
  reference_weight_kg REAL, reference_weight_date TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE preference (
  id TEXT PRIMARY KEY, category TEXT NOT NULL, value TEXT NOT NULL, note TEXT,
  active INTEGER NOT NULL DEFAULT 1, source TEXT NOT NULL DEFAULT 'owner',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (category, value)
);

CREATE TABLE goal (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, target_value REAL, unit TEXT, target_date TEXT,
  priority INTEGER, status TEXT NOT NULL DEFAULT 'active', note TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE nutrition_phase (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('cut','maintenance','build','competition_prep','calibration','travel','unknown')),
  start_date TEXT NOT NULL, end_date TEXT, label TEXT, objective TEXT,
  provenance TEXT NOT NULL CHECK (provenance IN ('owner_confirmed','historical_inferred','historical_labeled')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

-- Targets are grams-first; kcal is derived. Versions are half-open [effective_from, effective_to).
CREATE TABLE target_version (
  id TEXT PRIMARY KEY, phase_id TEXT REFERENCES nutrition_phase(id),
  effective_from TEXT NOT NULL, effective_to TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('approved_proposal','manual','historical_import')),
  approval_id TEXT, source_ref TEXT, note TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX target_version_from ON target_version(effective_from);
CREATE TABLE target_daytype (
  target_version_id TEXT NOT NULL REFERENCES target_version(id) ON DELETE CASCADE,
  day_type TEXT NOT NULL CHECK (day_type IN ('training','rest','all')),
  protein_g REAL, carbs_g REAL, fat_g REAL, fiber_g REAL, water_ml REAL,
  kcal REAL GENERATED ALWAYS AS (4*protein_g + 4*carbs_g + 9*fat_g) STORED,
  PRIMARY KEY (target_version_id, day_type)
);

CREATE TABLE training_plan (
  effective_from TEXT NOT NULL, weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  planned TEXT NOT NULL, day_type TEXT NOT NULL CHECK (day_type IN ('training','rest')),
  optional INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (effective_from, weekday)
);

-- Provenance ---------------------------------------------------------------------
CREATE TABLE data_source (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, priority INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active', last_success_at TEXT, last_error TEXT
);
INSERT INTO data_source (id, kind, priority) VALUES
  ('manual','manual',100), ('cronometer_csv','cronometer_csv',80), ('apple_health','apple_health',60),
  ('whoop','whoop',70), ('workbook','workbook',40), ('profile_seed','profile_seed',90);

CREATE TABLE import_job (
  id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES data_source(id), file_name TEXT,
  file_sha256 TEXT NOT NULL UNIQUE, started_at TEXT NOT NULL, finished_at TEXT,
  status TEXT NOT NULL, summary_json TEXT
);

CREATE TABLE raw_record (
  id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES data_source(id),
  record_type TEXT NOT NULL, external_id TEXT NOT NULL, local_date TEXT,
  payload_json TEXT NOT NULL, payload_sha256 TEXT NOT NULL,
  import_job_id TEXT REFERENCES import_job(id), superseded_by TEXT,
  received_at TEXT NOT NULL
);
CREATE INDEX raw_record_ext ON raw_record(source_id, record_type, external_id);

CREATE TABLE import_issue (
  id TEXT PRIMARY KEY, import_job_id TEXT REFERENCES import_job(id), source_id TEXT,
  source_ref TEXT, local_date TEXT, field TEXT, raw_value TEXT,
  issue TEXT NOT NULL, detail TEXT, proposed_value TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','kept','excluded')),
  resolved_at TEXT, created_at TEXT NOT NULL,
  UNIQUE (source_id, source_ref, field, issue)
);

-- Canonical facts ------------------------------------------------------------------
CREATE TABLE weight_measurement (
  id TEXT PRIMARY KEY, local_date TEXT NOT NULL, measured_at TEXT, tz TEXT,
  kg REAL NOT NULL CHECK (kg BETWEEN 30 AND 250), fasted INTEGER,
  source_id TEXT NOT NULL REFERENCES data_source(id), raw_record_id TEXT, source_ref TEXT,
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','excluded','needs_review')), excluded_reason TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (local_date, source_id)
);

CREATE TABLE nutrition_day (
  local_date TEXT PRIMARY KEY, tz TEXT,
  kcal REAL, protein_g REAL, carbs_g REAL, fat_g REAL, fiber_g REAL, water_ml REAL,
  sat_fat_g REAL, sodium_mg REAL, alcohol_g REAL,
  completeness TEXT NOT NULL CHECK (completeness IN ('complete','partial','estimated','provisional','corrected','needs_review')),
  primary_source_id TEXT NOT NULL REFERENCES data_source(id), raw_record_ids TEXT, source_ref TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

-- Per-day context that historically came from the workbook (later: WHOOP/Apple)
CREATE TABLE daily_metric (
  local_date TEXT NOT NULL, metric TEXT NOT NULL,   -- steps, sleep_hours, peak_stress
  value REAL NOT NULL, source_id TEXT NOT NULL REFERENCES data_source(id), source_ref TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (local_date, metric, source_id)
);

CREATE TABLE day_override (
  local_date TEXT PRIMARY KEY, day_type TEXT NOT NULL CHECK (day_type IN ('training','rest')),
  reason TEXT, created_at TEXT NOT NULL
);

-- Append-only audit of every change to a canonical value.
CREATE TABLE correction (
  id TEXT PRIMARY KEY, table_name TEXT NOT NULL, row_key TEXT NOT NULL, field TEXT NOT NULL,
  old_value TEXT, new_value TEXT, reason TEXT, actor TEXT NOT NULL, created_at TEXT NOT NULL
);

-- Coaching memory (historical notes now; HYBRID notes later) ------------------------
CREATE TABLE coaching_note (
  id TEXT PRIMARY KEY, author TEXT NOT NULL CHECK (author IN ('former_coach','client','hybrid_ai','owner')),
  local_date TEXT, body TEXT NOT NULL, source_id TEXT, source_ref TEXT,
  created_at TEXT NOT NULL, UNIQUE (source_id, source_ref)
);
CREATE TABLE context_item (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT, body TEXT, start_date TEXT, end_date TEXT,
  source_id TEXT, source_ref TEXT, confirmed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (source_id, source_ref)
);

CREATE TABLE sync_run (
  id TEXT PRIMARY KEY, job TEXT NOT NULL, source_id TEXT, started_at TEXT NOT NULL, finished_at TEXT,
  status TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 1, n_upserted INTEGER, error_redacted TEXT
);
