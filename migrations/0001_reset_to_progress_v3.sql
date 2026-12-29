-- VocabPass 破坏性迁移至 v3 分语言隔离架构
-- 注意：本脚本会删除旧版 progress 与 sync_creations 表及其全部旧版数据，仅适用于单用户或无需保留旧版数据的场景。
-- 执行方式：npx wrangler d1 execute vocab-pass-db --remote --file=./migrations/0001_reset_to_progress_v3.sql

DROP TABLE IF EXISTS progress;
DROP TABLE IF EXISTS sync_creations;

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
