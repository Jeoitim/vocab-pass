-- VocabPass Cloudflare D1 云同步数据表
-- 执行方式：npx wrangler d1 execute vocab-pass-db --remote --file=./schema.sql
-- 升级已有数据库请使用：npx wrangler d1 execute vocab-pass-db --remote --file=./migrations/0002_progress_v3.sql

-- 旧版 v2 英语同步表（保留兼容旧客户端）
CREATE TABLE IF NOT EXISTS progress (
  uid TEXT PRIMARY KEY,
  ver INTEGER NOT NULL,
  payload TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 新版 v3 分语言隔离同步表（英语 / 日语按 (uid, lang) 独立存储与版本控制）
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
