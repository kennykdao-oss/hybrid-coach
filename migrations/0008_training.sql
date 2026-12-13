-- Training tracker (D-039): blocks of 4 weeks + deload, scheduled sessions the owner can move, logged sets, exercise changes.
-- Canonical load unit is kg (display converts). A blank set is NULL, never 0. Planned-but-not-done stays 'planned'.
-- Holidays / trips / busy stretches reuse context_item (kind 'holiday' | 'travel' | 'busy', source_id 'owner').

CREATE TABLE training_block (
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  start_date TEXT NOT NULL,                         -- a Monday
  weeks INTEGER NOT NULL DEFAULT 4 CHECK (weeks BETWEEN 1 AND 8),
  deload INTEGER NOT NULL DEFAULT 1 CHECK (deload IN (0,1)),
  program_json TEXT NOT NULL,                       -- snapshot of the program at creation (sessions, prescriptions, week RPEs)
  deload_json TEXT,                                 -- deload loads, frozen when the deload week starts
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','cancelled')),
  origin TEXT NOT NULL CHECK (origin IN ('owner','approved_proposal')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX training_block_start ON training_block(start_date);

-- Per-week settings. conditioning = 'f45': F45 class replaces lift-day finishers and the long run moves to Sunday.
CREATE TABLE training_week (
  block_id TEXT NOT NULL REFERENCES training_block(id), week INTEGER NOT NULL,
  conditioning TEXT NOT NULL DEFAULT 'own' CHECK (conditioning IN ('own','f45')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (block_id, week)
);

CREATE TABLE training_session (
  id TEXT PRIMARY KEY, block_id TEXT NOT NULL REFERENCES training_block(id),
  week INTEGER NOT NULL, slot TEXT NOT NULL,        -- slot key from program_json ('LA', 'EZ', …)
  planned_date TEXT NOT NULL, scheduled_date TEXT NOT NULL,
  f45_only INTEGER NOT NULL DEFAULT 0,              -- only shown in weeks with conditioning = 'f45'
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','done','skipped')),
  main_skipped INTEGER NOT NULL DEFAULT 0, low_recovery INTEGER NOT NULL DEFAULT 0, short_version INTEGER NOT NULL DEFAULT 0,
  finisher_done REAL, run_miles_manual REAL, notes TEXT,
  completed_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (block_id, week, slot)
);
CREATE INDEX training_session_date ON training_session(scheduled_date);

CREATE TABLE training_set (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES training_session(id),
  exercise_key TEXT NOT NULL,                       -- 'main', 'prim' or an accessory key
  exercise_name TEXT NOT NULL,                      -- name at the time of logging
  kind TEXT NOT NULL CHECK (kind IN ('warmup','top','backoff','work')),
  set_index INTEGER NOT NULL CHECK (set_index BETWEEN 0 AND 19),
  weight_kg REAL CHECK (weight_kg IS NULL OR weight_kg BETWEEN 0 AND 500),
  reps INTEGER CHECK (reps IS NULL OR reps BETWEEN 0 AND 100),
  rpe REAL CHECK (rpe IS NULL OR rpe BETWEEN 1 AND 10),
  done INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (session_id, exercise_key, kind, set_index)
);

-- Owner edits to accessories: one session, or this week onward for the block. Applied in created order; reverting sets reverted_at.
CREATE TABLE training_exercise_change (
  id TEXT PRIMARY KEY, block_id TEXT NOT NULL REFERENCES training_block(id), slot TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('session','block')),
  session_id TEXT REFERENCES training_session(id), from_week INTEGER NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('add','edit','remove')), exercise_key TEXT NOT NULL, data_json TEXT,
  actor TEXT NOT NULL, created_at TEXT NOT NULL, reverted_at TEXT
);
CREATE INDEX training_change_block ON training_exercise_change(block_id, slot);
