-- Migration 0002: Add language-isolated v3 cloud sync table (idempotent)
-- Safe to run on existing databases containing legacy `progress` table.
-- Does NOT modify or drop legacy `progress`.

CREATE TABLE IF NOT EXISTS progress_v3 (
  uid TEXT NOT NULL,
  lang TEXT NOT NULL CHECK (lang IN ('en', 'ja')),
  ver INTEGER NOT NULL,
  reset_gen INTEGER NOT NULL DEFAULT 0,
  payload TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (uid, lang)
);

CREATE INDEX IF NOT EXISTS idx_progress_v3_updated
  ON progress_v3(lang, updated_at);
