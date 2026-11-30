-- Allow import issues to be closed as "dismissed" (reviewed, data left exactly as imported).
CREATE TABLE import_issue_new (
  id TEXT PRIMARY KEY, import_job_id TEXT REFERENCES import_job(id), source_id TEXT,
  source_ref TEXT, local_date TEXT, field TEXT, raw_value TEXT,
  issue TEXT NOT NULL, detail TEXT, proposed_value TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','kept','excluded','dismissed')),
  resolved_at TEXT, created_at TEXT NOT NULL,
  UNIQUE (source_id, source_ref, field, issue)
);
INSERT INTO import_issue_new SELECT id, import_job_id, source_id, source_ref, local_date, field, raw_value, issue, detail, proposed_value, status, resolved_at, created_at FROM import_issue;
DROP TABLE import_issue;
ALTER TABLE import_issue_new RENAME TO import_issue;
