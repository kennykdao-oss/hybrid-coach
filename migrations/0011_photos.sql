-- The owner's own pictures for Today and Coach (D-044). Private: served only to a signed-in owner, never in the repo, export or connector.
CREATE TABLE photo (
  slot TEXT NOT NULL CHECK (slot IN ('lift','run','other','rest','coach')),
  variant TEXT NOT NULL CHECK (variant IN ('any','dark')),   -- 'dark' is optional; 'any' is used when it is missing
  mime TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/webp')),
  data_b64 TEXT NOT NULL, version TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (slot, variant)
);
