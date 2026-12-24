# Data Model

SQLite (Cloudflare D1). Conventions:
- **IDs**: ULID text primary keys (sortable, stable across exports).
- **Time**: instants as UTC ISO-8601 (`*_at`). Calendar days as `local_date TEXT 'YYYY-MM-DD'` plus an explicit `tz` (IANA).
- **Units**: canonical = kg, kcal, g, mg, mL, seconds, metres. The original value and unit are always kept in raw records; display converts to lb.
- **Every row** has `created_at`, `updated_at`. Derived tables carry a `computed_from_version`.
- **Three tiers**: `raw_record` (immutable source payloads) → canonical tables (one fact per day/measurement, with provenance) → derived tables (recomputable; safe to drop).

## Entity-relationship diagram

```mermaid
erDiagram
  user_profile ||--o{ goal : has
  user_profile ||--o{ preference : has
  user_profile ||--o{ nutrition_phase : has
  nutrition_phase ||--o{ target_version : governs
  target_version ||--|{ target_daytype : "training / rest rows"
  user_profile ||--o{ training_plan_version : has
  data_source ||--o{ raw_record : produced
  import_job ||--o{ raw_record : loaded
  import_job ||--o{ import_issue : found
  sync_run ||--o{ raw_record : loaded
  raw_record ||--o{ weight_measurement : "normalized into"
  raw_record ||--o{ nutrition_day : "normalized into"
  raw_record ||--o{ recovery_day : "normalized into"
  raw_record ||--o{ sleep_session : "normalized into"
  raw_record ||--o{ workout : "normalized into"
  daily_record ||--o| nutrition_day : aggregates
  daily_record ||--o| recovery_day : aggregates
  daily_record ||--o{ weight_measurement : aggregates
  daily_record ||--o{ workout : aggregates
  daily_record }o--|| target_version : "evaluated against"
  correction }o--|| daily_record : amends
  weekly_summary ||--o{ action_item : sets
  weekly_summary ||--o| coaching_session : "discussed in"
  coaching_session ||--o{ macro_proposal : produces
  coaching_session ||--o{ checkin_response : records
  macro_proposal ||--o| approval : "decided by"
  approval ||--o| target_version : creates
  macro_proposal ||--|| decision_journal : "documented in"
  decision_journal ||--o{ decision_outcome : evaluated
  coaching_note }o--o| weekly_summary : about
  context_item }o--o| user_profile : "personal knowledge"
  alert }o--|| alert_rule : "fired by"
  data_source ||--o| integration_credential_ref : "secret held in KV"
```

## Core tables (abridged DDL; full migrations in `migrations/0001_init.sql` in Phase 2)

```sql
-- Identity & preferences ------------------------------------------------------
CREATE TABLE user_profile (id TEXT PRIMARY KEY, display_name TEXT, birth_date TEXT,
  height_cm REAL, sex TEXT, tz TEXT NOT NULL DEFAULT 'America/New_York',
  display_weight_unit TEXT NOT NULL DEFAULT 'lb', created_at TEXT, updated_at TEXT);

CREATE TABLE preference (id TEXT PRIMARY KEY, category TEXT NOT NULL,      -- food_like, food_dislike, milk, cuisine, lifestyle
  value TEXT NOT NULL, note TEXT, active INTEGER NOT NULL DEFAULT 1, source TEXT, created_at TEXT, updated_at TEXT);

CREATE TABLE goal (id TEXT PRIMARY KEY, kind TEXT NOT NULL,                -- goal_weight, strength, running, hyrox, health
  target_value REAL, unit TEXT, target_date TEXT, priority INTEGER, status TEXT, note TEXT, created_at TEXT, updated_at TEXT);

-- Phases & targets ------------------------------------------------------------
CREATE TABLE nutrition_phase (id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('cut','maintenance','build','competition_prep','calibration','travel')),
  start_date TEXT NOT NULL, end_date TEXT, label TEXT, objective TEXT,
  provenance TEXT NOT NULL CHECK (provenance IN ('user_confirmed','historical_inferred','historical_labeled')),
  approved_via TEXT, created_at TEXT, updated_at TEXT);

CREATE TABLE target_version (id TEXT PRIMARY KEY, phase_id TEXT REFERENCES nutrition_phase(id),
  effective_from TEXT NOT NULL, effective_to TEXT,                         -- half-open [from, to)
  origin TEXT NOT NULL CHECK (origin IN ('approved_proposal','manual','historical_import')),
  approval_id TEXT REFERENCES approval(id), source_ref TEXT,               -- e.g. 'Nutrition!K1534:M1534'
  created_at TEXT, updated_at TEXT);
CREATE TABLE target_daytype (target_version_id TEXT REFERENCES target_version(id),
  day_type TEXT NOT NULL CHECK (day_type IN ('training','rest','all','refeed')),
  protein_g REAL, carbs_g REAL, fat_g REAL, fiber_g REAL, water_ml REAL,
  kcal REAL GENERATED ALWAYS AS (4*protein_g + 4*carbs_g + 9*fat_g) STORED,
  PRIMARY KEY (target_version_id, day_type));

CREATE TABLE training_plan_version (id TEXT PRIMARY KEY, effective_from TEXT NOT NULL,
  weekday INTEGER NOT NULL, planned TEXT NOT NULL, day_type TEXT NOT NULL, optional INTEGER DEFAULT 0);

-- Provenance ------------------------------------------------------------------
CREATE TABLE data_source (id TEXT PRIMARY KEY, kind TEXT NOT NULL,         -- whoop, apple_health, cronometer_csv, workbook, manual
  priority INTEGER NOT NULL, status TEXT, last_success_at TEXT, last_error TEXT, created_at TEXT, updated_at TEXT);

CREATE TABLE raw_record (id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES data_source(id),
  external_id TEXT,                                                       -- WHOOP UUID, HK sample UUID, 'Nutrition!B1534'
  record_type TEXT NOT NULL, observed_at TEXT, local_date TEXT, tz TEXT,
  payload_json TEXT NOT NULL, payload_sha256 TEXT NOT NULL,
  import_job_id TEXT, sync_run_id TEXT, superseded_by TEXT, received_at TEXT NOT NULL,
  UNIQUE (source_id, record_type, external_id, payload_sha256));          -- idempotency

CREATE TABLE import_job (id TEXT PRIMARY KEY, kind TEXT, file_name TEXT, file_sha256 TEXT UNIQUE,  -- same file twice = no-op
  started_at TEXT, finished_at TEXT, status TEXT,
  n_ok INTEGER, n_incomplete INTEGER, n_skipped INTEGER, n_conflict INTEGER, summary_json TEXT);
CREATE TABLE import_issue (id TEXT PRIMARY KEY, import_job_id TEXT, source_ref TEXT, local_date TEXT,
  field TEXT, raw_value TEXT, issue TEXT,                                 -- typo_suspected, non_numeric, partial_day, conflict, unit_inferred
  proposed_value TEXT, resolution TEXT, resolved_at TEXT);
CREATE TABLE sync_run (id TEXT PRIMARY KEY, job TEXT, source_id TEXT, started_at TEXT, finished_at TEXT,
  status TEXT, attempt INTEGER, cursor TEXT, n_upserted INTEGER, error_redacted TEXT);

-- Canonical facts ---------------------------------------------------------------
CREATE TABLE weight_measurement (id TEXT PRIMARY KEY, measured_at TEXT, local_date TEXT NOT NULL, tz TEXT,
  kg REAL NOT NULL CHECK (kg BETWEEN 30 AND 250), fasted INTEGER, source_id TEXT, raw_record_id TEXT,
  status TEXT NOT NULL DEFAULT 'ok', excluded_reason TEXT, created_at TEXT, updated_at TEXT);

CREATE TABLE nutrition_day (local_date TEXT PRIMARY KEY, tz TEXT,
  kcal REAL, protein_g REAL, carbs_g REAL, fat_g REAL, fiber_g REAL, water_ml REAL,
  sat_fat_g REAL, sodium_mg REAL, alcohol_g REAL,
  completeness TEXT NOT NULL CHECK (completeness IN ('complete','partial','missing','estimated','provisional','corrected')),
  primary_source_id TEXT, raw_record_ids TEXT, macro_kcal_gap_pct REAL, created_at TEXT, updated_at TEXT);

CREATE TABLE recovery_day (local_date TEXT PRIMARY KEY, whoop_cycle_id TEXT, recovery_score REAL,
  hrv_rmssd_ms REAL, rhr_bpm REAL, spo2_pct REAL, skin_temp_c REAL, day_strain REAL, kilojoules REAL,
  score_state TEXT,                                                       -- SCORED, PENDING_SCORE, UNSCORABLE
  created_at TEXT, updated_at TEXT);
CREATE TABLE sleep_session (id TEXT PRIMARY KEY, whoop_sleep_id TEXT UNIQUE, start_at TEXT, end_at TEXT, local_date TEXT,
  nap INTEGER, asleep_s INTEGER, in_bed_s INTEGER, performance_pct REAL, efficiency_pct REAL,
  consistency_pct REAL, need_s INTEGER, debt_s INTEGER, score_state TEXT, created_at TEXT, updated_at TEXT);

CREATE TABLE workout (id TEXT PRIMARY KEY, local_date TEXT, start_at TEXT, end_at TEXT, sport TEXT,
  duration_s INTEGER, strain REAL, avg_hr REAL, max_hr REAL, kcal REAL, distance_m REAL, pace_s_per_km REAL,
  sources_json TEXT,                                                      -- [{source:'whoop',id:..},{source:'apple',id:..}]
  match_confidence REAL, match_status TEXT,                               -- single, merged, needs_review, user_split
  created_at TEXT, updated_at TEXT);

CREATE TABLE daily_record (local_date TEXT PRIMARY KEY, tz TEXT,
  day_type_planned TEXT, day_type_actual TEXT, day_type_override TEXT,
  steps INTEGER, active_kcal REAL, target_version_id TEXT,
  status TEXT,                                                            -- provisional, final
  context_tags TEXT, created_at TEXT, updated_at TEXT);

CREATE TABLE correction (id TEXT PRIMARY KEY, table_name TEXT, row_key TEXT, field TEXT,
  old_value TEXT, new_value TEXT, reason TEXT, actor TEXT NOT NULL, created_at TEXT);   -- append-only audit

-- Coaching ------------------------------------------------------------------------
CREATE TABLE weekly_summary (id TEXT PRIMARY KEY, week_start TEXT NOT NULL UNIQUE, week_end TEXT,
  data_pack_json TEXT NOT NULL, draft_md TEXT, final_md TEXT, is_formal_review INTEGER,
  status TEXT CHECK (status IN ('data_ready','drafted','in_conversation','finalized')), created_at TEXT, updated_at TEXT);
CREATE TABLE coaching_session (id TEXT PRIMARY KEY, weekly_summary_id TEXT, channel TEXT, ai_provider TEXT,
  summary_md TEXT, transcript_ref TEXT, started_at TEXT, finalized_at TEXT);
CREATE TABLE checkin_response (id TEXT PRIMARY KEY, coaching_session_id TEXT, question_key TEXT,
  rating INTEGER CHECK (rating BETWEEN 1 AND 5), text TEXT, created_at TEXT);
CREATE TABLE action_item (id TEXT PRIMARY KEY, weekly_summary_id TEXT, text TEXT NOT NULL, metric TEXT, target TEXT,
  status TEXT CHECK (status IN ('open','done','partial','missed','carried')), carried_from TEXT, created_at TEXT, updated_at TEXT);

CREATE TABLE macro_proposal (id TEXT PRIMARY KEY, coaching_session_id TEXT, created_by TEXT NOT NULL,  -- 'ai:claude' | 'user'
  proposed_targets_json TEXT NOT NULL, previous_target_version_id TEXT, rationale_md TEXT NOT NULL,
  expected_outcome TEXT, uncertainties TEXT, effective_from TEXT, followup_date TEXT,
  safety_check_json TEXT NOT NULL,                                        -- computed server-side against floors
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','expired','superseded')),
  created_at TEXT, updated_at TEXT);
CREATE TABLE approval (id TEXT PRIMARY KEY, proposal_id TEXT UNIQUE, decision TEXT CHECK (decision IN ('approved','rejected')),
  edited_targets_json TEXT, note TEXT, actor TEXT NOT NULL CHECK (actor = 'owner'),
  webauthn_assertion_id TEXT NOT NULL, decided_at TEXT NOT NULL);

CREATE TABLE decision_journal (id TEXT PRIMARY KEY, proposal_id TEXT, decision_date TEXT, phase_id TEXT,
  context_json TEXT, reason TEXT, previous_targets_json TEXT, proposed_targets_json TEXT, expected_outcome TEXT,
  uncertainties TEXT, user_decision TEXT, effective_date TEXT, followup_date TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE decision_outcome (id TEXT PRIMARY KEY, journal_id TEXT, evaluated_on TEXT, metrics_json TEXT,
  assessment TEXT CHECK (assessment IN ('as_expected','partially','not_as_expected','inconclusive')), note TEXT);

CREATE TABLE coaching_note (id TEXT PRIMARY KEY, author TEXT CHECK (author IN ('former_coach','client','hybrid_ai','owner')),
  local_date TEXT, body TEXT NOT NULL, source_ref TEXT, sensitivity TEXT DEFAULT 'private', created_at TEXT);
CREATE TABLE context_item (id TEXT PRIMARY KEY, kind TEXT,                -- event, travel, preference, injury, intervention_history
  title TEXT, body TEXT, start_date TEXT, end_date TEXT, source TEXT, confirmed INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT);

-- Alerts ---------------------------------------------------------------------------
CREATE TABLE alert_rule (key TEXT PRIMARY KEY, enabled INTEGER, params_json TEXT, severity TEXT);  -- coaching | professional
CREATE TABLE alert (id TEXT PRIMARY KEY, rule_key TEXT, fingerprint TEXT, fired_at TEXT, evidence_json TEXT,
  status TEXT, notified_via TEXT, resolved_at TEXT, UNIQUE (rule_key, fingerprint));

-- Secrets are NOT stored here. integration_credential_ref only names the KV key; tokens are encrypted (AES-GCM, key in Worker secret).
CREATE TABLE integration_credential_ref (source_id TEXT PRIMARY KEY, kv_key TEXT, scopes TEXT, expires_at TEXT, revoked_at TEXT);
```

## Training (migration 0008, D-039)
```sql
CREATE TABLE training_block (id, name, start_date /* Monday */, weeks, deload, program_json /* snapshot */, deload_json /* frozen 60% loads */,
  status /* active|completed|cancelled */, origin /* owner|approved_proposal */, created_at, updated_at);
CREATE TABLE training_week (block_id, week, conditioning /* own|f45 */, updated_at, PRIMARY KEY (block_id, week));
CREATE TABLE training_session (id, block_id, week, slot, planned_date, scheduled_date, f45_only, status /* planned|done|skipped */,
  main_skipped, low_recovery, short_version, finisher_done, run_miles_manual, notes, completed_at, created_at, updated_at, UNIQUE (block_id, week, slot));
CREATE TABLE training_set (id, session_id, exercise_key, exercise_name, kind /* warmup|top|backoff|work */, set_index,
  weight_kg /* kg canonical; NULL = not logged */, reps, rpe, done, created_at, updated_at, UNIQUE (session_id, exercise_key, kind, set_index));
CREATE TABLE training_exercise_change (id, block_id, slot, scope /* session|block */, session_id, from_week, op /* add|edit|remove */,
  exercise_key, data_json, actor, created_at, reverted_at);
```
- The program is copied into the block when it is created, so changing `src/trainingProgram.ts` never rewrites an existing block.
- Accessories may carry a superset group `ss` (D-042); partners are logged separately, under their own `exercise_key`.
- Exercise changes are append-only and replayed in order (`T.applyChanges`); Undo sets `reverted_at`. A rename is a remove plus an add with a new key, so the new exercise starts its own history.
- Moves and status changes of a session are logged in `correction` (actor = owner). Days inside a block are rest days unless a session is scheduled there; a manual `day_override` still wins.
- Holidays, trips and busy stretches are `context_item` rows (kind holiday|travel|busy, source owner).

## Notifications (migration 0009, D-041)
- `push_subscription` (one row per device; endpoint unique, never exported; `revoked_at` when turned off or the push service answers 404/410), `push_key` (VAPID key pair, private key encrypted), `notification_pref` (checkin / morning / evening: enabled + local hour), `notification_log` (one row per reminder per local day, claimed before sending).

## Key rules
- **Idempotency:** `raw_record` has a unique key on source + type + external id + payload hash. Re-imports are no-ops. A changed payload for the same external id creates a new raw row, supersedes the old one, and logs a `correction` (actor = source).
- **Conflict policy:** canonical values come from the highest-priority *available* source per field (nutrition: Cronometer CSV > Apple Health > workbook; weight: manual > scale > workbook; recovery: WHOOP only). If two sources disagree by more than a tolerance (kcal > 50, weight > 0.3 kg), the conflict becomes an `import_issue` and the existing value stays.
- **Manual corrections win.** They are never overwritten by a later sync; the sync logs a conflict instead.
- **Historical adherence is frozen to the target version effective that day** (`daily_record.target_version_id`).
- **Workout dedupe:** an Apple and a WHOOP workout merge when their time overlap is ≥ 60% of the shorter one, they start within 10 minutes of each other, and their sport families are compatible. Overlap between 30% and 60% → `needs_review`.
- **Day status:** today = `provisional`. Becomes `final` at the 07:30 job when the day is complete or 48 h have passed.
- **Backups:** nightly logical export of all tables (JSON lines + `sqlite3 .dump` via D1 export) to R2, keeping 30 dailies + 12 monthlies. Weekly Mac pull. Quarterly restore test (TEST_PLAN).
- **Migrations:** forward-only numbered SQL files, applied by `wrangler d1 migrations apply`. Each migration is tested on a copy of the latest backup.

## Pictures (migration 0011, D-044)
```sql
CREATE TABLE photo (slot /* lift|run|other|rest|coach */, variant /* any|dark */, mime, data_b64, version, updated_at, PRIMARY KEY (slot, variant));
```
- `version` is random and part of the picture's address, so a replaced picture is never shown from an old cache.
- Not in `/api/export` and not reachable from `/mcp`.
