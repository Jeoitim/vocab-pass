# VocabPass 日语 N5–N1 开发进度

## 当前状态

- **当前阶段**：P2 完成，准备进入 P3
- **开发分支**：`feat/japanese-jlpt`（基线提交 `45c8265`，未修改 `main`）
- **最近更新**：2026-12-29

## 阶段总览

| 阶段 | 状态 | Commit | 说明 |
| --- | --- | --- | --- |
| P0 工程检查与数据准备 | 已完成 | `146d6cb` | 冻结英语 v2 映射、修复 `deck_switch.js`、固定 OpenJLPT 快照、构建 114 条日语试验词库 |
| P1 稳定词条身份与本地数据隔离 | 已完成 | `b5a9aa8` | 稳定 `(lang, itemId)`、v3 分片注册表、分语言 localStorage/IDB、切换事务、v2→v3 安全迁移 |
| P2 后端同步与备份系统 | 已完成 | `7abaa8c` | `progress_v3`、`/api/sync-v3/{lang}`、`b16` 32 位编码、分语言 JSON/WebDAV、本地 SQLite/D1 全场景集成测试 |
| P3 日语 UI、发音与学习体验 | 待开始 | — | 语言标签、日语短语境卡、构词/用法折叠、FSRS 适配、多语言发音与百词试学 |
| P4 完整 N5、N4 词库生产 | 待开始 | — | OpenJLPT + JMdict + Tatoeba + 开源中文释义流水线，完成 N5 (674) 与 N4 (630) |
| P5 完整 N3、N2、N1 词库与最终验收 | 待开始 | — | 完成 N3 (1658)、N2 (1776)、N1 (3070)，数据质量审计、浏览器验收、构建优化与文档收尾 |

## P2 已完成事项

1. **D1 表结构与迁移脚本**：
   - 更新 `schema.sql`：保留旧表 `progress`，新增 `progress_v3(uid, lang, ver, reset_gen, payload, updated_at)`（主键 `(uid, lang)`，`CHECK (lang IN ('en', 'ja'))`）与索引 `idx_progress_v3_updated`。
   - 新增幂等增量迁移脚本 `migrations/0002_progress_v3.sql`。
   - 更新 `wrangler.toml.example`（`compatibility_date = "2026-12-01"`、`observability` 配置、迁移指令）。
   - 新增部署与回滚说明 `docs/sync-migration-and-deployment.md`。
2. **Pages Functions 接口**：
   - 新增 `functions/api/sync-v3/[lang].js`：仅允许 `en`/`ja`，校验 `X-Sync-Uid`、UTF-8 512 KiB 上限、载荷版本/语言/词库归属/`mf`/`ff=b16`、禁用字段，所有 SQL 条件限定 `(uid, lang)`，拒绝 `If-Match: *` 盲覆盖已存在记录，强制校验 `reset_gen` 单调递增阻止旧设备复活已清空进度。
   - 更新 `functions/api/sync.js`：保留旧 v2 英语同步兼容，严格拒绝 `v >= 3` 或 `lang === 'ja'` 写入旧表，并改用 `TextEncoder` 精确计算 UTF-8 字节长度。
3. **客户端同步与二进制编码（`www/app.js`）**：
   - 新增 `b16` 定长 16 字节二进制编解码（32 位 `itemId`、分钟级 `last`、`reps` 0–255、`lapses` 0–63、`st` 及 `mute`/`calibrated`/`weakReading`/`weakMeaning`/`weakUsage` 标志位）。
   - `applyCurveCalibration()` 写入 `calibrated: 1`。
   - 同步元数据按 `(endpoint, key, lang)` 分键，换码或换地址绝不自动投递旧队列；各语言独立 `syncBusyByLang` / `syncPushTimers` / `syncBackoffByLang` / `syncLastPullByLang`。
   - 在途修订安全：PUT 成功后仅清理与发送快照匹配的 `pendingMarks`；迟到响应只写所属语言，不触碰 UI 或打断进行中的学习会话。
   - 旧服务端（`405` 或无数字 `ver` 的 `404`）保留本机数据并提示升级，日语绝不回退 `/api/sync`。
   - `resetConflict` 检测与 `acceptRemoteReset(lang)` 显式确认流程。
   - WebDAV 改为分语言文件名 `vocabpass-en-v3.json` / `vocabpass-ja-v3.json`，`file://` 下通过 `new URL(ep).origin + '/api/dav'` 显式解析反代地址。
4. **实测满量 UTF-8 同步载荷体积**：
   - 英语全量（20,169 词，`b2` + `b16`）：**437,143 字节（426.9 KiB）**（< 512 KiB，余量 85.1 KiB）
   - 日语全量（7,808 词，`b2` + `b16`）：**169,326 字节（165.4 KiB）**（< 512 KiB，余量 346.6 KiB）
5. **测试验证（11/11 全部通过）**：
   - `run2.js`, `painless_fsrs.js`, `sync_and_theme.js`（升级至 `/api/sync-v3/en` 与 `b16`）, `deck_switch.js`, `exam_tags.js`, `single.js`, `p0_baseline.js`, `ja_sample_baseline.js`, `language_isolation.js`, `migration.js`, `sync_v3_d1_integration.mjs`（32/32 真实 SQLite/D1 场景全绿）。

## 下一步工作

进入 **P3：日语 UI、发音与学习体验**。
