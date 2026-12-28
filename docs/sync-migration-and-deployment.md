# 多语言云同步（v3）迁移与部署说明

本文档说明如何安全部署 VocabPass v3 分语言隔离同步架构（`/api/sync-v3/{lang}` 与 D1 `progress_v3`）。

> **原则**：先部署数据库表与新接口，再上线新版前端；全程保留旧版 `progress` 表与 `/api/sync`，确保新旧客户端和平共存。

## 1. 上线顺序

1. **执行 D1 增量迁移**（仅在确认目标数据库环境后执行，开发测试阶段只使用本地 SQLite/D1）：
   ```bash
   npx wrangler d1 execute vocab-pass-db --remote --file=./migrations/0002_progress_v3.sql
   ```
   全新部署可直接执行 `schema.sql`。
2. **部署 Cloudflare Pages（包含 `functions/api/sync-v3/[lang].js` 与更新后的 `functions/api/sync.js`）**。
   - 构建输出目录：`dist/site`
   - D1 绑定变量名：`DB`
   - 可选环境变量：`SYNC_ORIGIN`（自定义跨域 Origin）
3. **验证端点**（不写入生产用户数据）：
   - `OPTIONS /api/sync-v3/en` 与 `OPTIONS /api/sync-v3/ja` 返回 `204`
   - `OPTIONS /api/sync-v3/fr` 返回 `400`
   - 旧 `/api/sync` 对 v2 英语载荷正常兼容，对 `v >= 3` 或 `lang: "ja"` 返回 `400`

## 2. 表结构与隔离边界

- 旧表 `progress(uid, ver, payload, updated_at)`：仅服务旧版 v2 英语客户端。
- 新表 `progress_v3(uid, lang, ver, reset_gen, payload, updated_at)`：
  - 复合主键 `(uid, lang)`，`CHECK (lang IN ('en', 'ja'))`。
  - 英语沿用 `SHA-256("vocabpass:v1:" + key)`；日语使用 `SHA-256("vocabpass:v1:ja:" + key)`。
  - 所有查询和乐观锁更新均同时限定 `uid` 与 `lang`。
  - `reset_gen` 单调递增，阻止离线旧设备在某语言已清空后自动复活旧进度。

## 3. 载荷与容量规范

- 单次 UTF-8 载荷上限：`512 KiB`（超限返回 `413`，客户端绝不静默截断）。
- 标记编码：`< 600` 词用稀疏 JSON（`mf: "sp"`），否则用 2-bit Base64（`mf: "b2"`）。
- FSRS 编码：`ff: "b16"` 定长 16 字节二进制 + Base64（32 位 `itemId`、分钟级 `last`、支持 `mute` / `calibrated` / `weakReading` / `weakMeaning` / `weakUsage` 标志位）。
- 禁止同步：设备设置（`theme` / `bg` / `bgShade` / `font` 等）、学习会话 `session`、同步码或 WebDAV 密码。

## 4. 坚果云 WebDAV 冷备份

- 通过同源反代 `/api/dav` 转发至 `https://dav.jianguoyun.com`（上限 `2 MiB`）。
- 文件名按语言分离：`vocabpass-en-v3.json`、`vocabpass-ja-v3.json`。
- 离线单文件版填写自定义同步地址时，客户端通过 `new URL(endpoint).origin + '/api/dav'` 显式解析反代地址。

## 5. 新旧客户端共存与回滚

- **旧服务端**：若客户端收到 `405` 或非 v3 `404`（无数字 `ver` 字段），保留本机数据与待同步队列并提示升级，**绝不**将日语或 v3 数据回退写入 `/api/sync`。
- **回滚**：回退前端部署即可恢复旧入口；`progress_v3` 与本机 `kv.state.v3.*`、待同步队列均保留不删，禁止反向覆盖旧 `progress` 表。
