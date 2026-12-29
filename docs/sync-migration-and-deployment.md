# 多语言云同步（v3）部署说明

VocabPass 现仅保留干净的 **v3 分语言隔离同步架构**（`/api/sync-v3/{lang}` 与 D1 `progress_v3`），已移除旧版 v2 迁移兼容层、`progress` 旧表与 `/api/sync` 接口。

## 1. 上线与数据库重建

1. **破坏性重置已有旧版 D1 数据库**（会删除旧版 `progress` 与 `sync_creations` 表）：
   ```bash
   npx wrangler d1 execute vocab-pass-db --remote --file=./migrations/0001_reset_to_progress_v3.sql
   ```
   全新空库可直接执行 `schema.sql`。
2. **部署 Cloudflare Pages（包含 `functions/api/sync-v3/[lang].js`、`functions/api/dav.js`、`functions/api/bing.js`）**：
   - D1 绑定变量名：`DB` -> `vocab-pass-db`
   - 可选环境变量：`SYNC_ORIGIN`
   - **重要**：当前项目已将 `destination_dir` 设为 `www`，确保仓库根目录与 `www/` 保持构建产物一致（或将 Cloudflare Pages `destination_dir` 改为 `dist/site` 并在构建命令执行 `python3 scripts/build_single.py`）。
3. **验证端点**：
   - `OPTIONS /api/sync-v3/en` 与 `OPTIONS /api/sync-v3/ja` 返回 `204`
   - `GET /api/sync-v3/fr` 返回 `400`

## 2. 表结构与隔离边界

- `progress_v3(uid, lang, ver, reset_gen, payload, updated_at)`：
  - 复合主键 `(uid, lang)`，`CHECK (lang IN ('en', 'ja'))`。
  - 英语沿用 `SHA-256("vocabpass:v1:" + key)`；日语使用 `SHA-256("vocabpass:v1:ja:" + key)`。
  - `reset_gen` 单调递增，阻止离线旧设备在某语言清空后自动复活旧进度。

## 3. 载荷与容量规范

- 单次 UTF-8 载荷上限：`512 KiB`。
- 标记编码：`< 600` 词稀疏 JSON（`mf: "sp"`），否则 2-bit Base64（`mf: "b2"`）。
- FSRS 编码：`ff: "b16"` 定长 16 字节二进制 + Base64（32 位 `itemId`、分钟级 `last`、支持 `mute` / `calibrated` / `weakReading` / `weakMeaning` / `weakUsage` 标志位）。
- 坚果云 WebDAV 备份文件名：`vocabpass-en-v3.json`、`vocabpass-ja-v3.json`。
