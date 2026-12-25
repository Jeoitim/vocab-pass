-- 兼容已使用旧 schema.sql 或运行时建表的数据库。
CREATE TABLE IF NOT EXISTS progress (
  uid TEXT PRIMARY KEY,
  ver INTEGER NOT NULL,
  payload TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
