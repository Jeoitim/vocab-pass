-- VocabPass Cloudflare D1 云同步数据表
-- 执行方式：npx wrangler d1 execute vocab-pass-db --remote --file=./schema.sql

CREATE TABLE IF NOT EXISTS progress (
  uid TEXT PRIMARY KEY,
  ver INTEGER NOT NULL,
  payload TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
