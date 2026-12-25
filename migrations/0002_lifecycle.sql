-- 仅通过 wrangler d1 migrations apply 执行一次。历史 updated_at 不是最后访问时间。
ALTER TABLE progress ADD COLUMN last_accessed_at INTEGER;
UPDATE progress SET last_accessed_at = unixepoch() * 1000 + 1000
WHERE last_accessed_at IS NULL;
CREATE INDEX progress_access ON progress(last_accessed_at);

-- 独立于 progress 的短期成功事件，主动删除不会重置限流或允许重放。
CREATE TABLE sync_creations (
  proof TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  source TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX creation_source ON sync_creations(source, created_at);
CREATE INDEX creation_time ON sync_creations(created_at);
