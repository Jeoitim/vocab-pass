# VocabPass 日语 N5–N1 开发进度

## 当前状态

- **当前阶段**：P1 完成，准备进入 P2
- **开发分支**：`feat/japanese-jlpt`（基线提交 `45c8265`，未修改 `main`）
- **最近更新**：2026-12-29

## 阶段总览

| 阶段 | 状态 | Commit | 说明 |
| --- | --- | --- | --- |
| P0 工程检查与数据准备 | 已完成 | `146d6cb` | 冻结英语 v2 映射、修复 `deck_switch.js`、固定 OpenJLPT 快照、构建 114 条日语试验词库 |
| P1 稳定词条身份与本地数据隔离 | 已完成 | 待本阶段提交后回填 | 稳定 `(lang, itemId)`、v3 分片注册表、分语言 localStorage/IDB、切换事务、v2→v3 安全迁移 |
| P2 后端同步与备份系统 | 待开始 | — | `progress_v3`、`/api/sync-v3/{lang}`、32 位二进制编码、分语言 JSON/WebDAV、本地 D1 集成测试 |
| P3 日语 UI、发音与学习体验 | 待开始 | — | 语言标签、日语短语境卡、构词/用法折叠、FSRS 适配、多语言发音与百词试学 |
| P4 完整 N5、N4 词库生产 | 待开始 | — | OpenJLPT + JMdict + Tatoeba + 开源中文释义流水线，完成 N5 (674) 与 N4 (630) |
| P5 完整 N3、N2、N1 词库与最终验收 | 待开始 | — | 完成 N3 (1658)、N2 (1776)、N1 (3070)，数据质量审计、浏览器验收、构建优化与文档收尾 |

## P0 已完成事项（`146d6cb`）

1. 创建 `feat/japanese-jlpt` 分支，保留既有 `README.md` 与 `docs/japanese-roadmap.md`。
2. 修复 `test/deck_switch.js`，分别断言大纲主分母、额外掌握派生分母和弹窗总量。
3. 生成冻结英语 v2 映射：`data/migration/en_v2_legacy_manifest.json`、`data/migration/en_v2_pos_map.json`（765.6 KiB，0 还原误差）。
4. 固定 OpenJLPT `cc55e75f14e911fa2ad6eb4d6fdfdf93e8779c40` 快照至 `data/raw/ja/`（已 gitignore），总计 7,808 条。
5. 生成 114 条高质量日语试验词库 `data/ja/sample_100.json` 与 12 组发音审计用例 `data/ja/pronunciation_audit_cases.json`。

## P1 已完成事项

1. **稳定词条身份注册表**（`scripts/build_multilingual_decks.py`）：
   - `data/en/item_registry.json`：20,169 个唯一规范化英语词条（`abandon=988` 跨六库一致，`credit=967` vs `credibility=6910` 独立）。
   - `data/ja/item_registry.json`：114 个唯一日语 `(w|r)` 学习项（`開く|あく=0` vs `開く|ひらく=38` 独立，刻意与 `en:0/42` 重叠编号以压测隔离）。
2. **分片注册契约升级**：全部 11 个分片（6 个公开英语库 + 5 个 P1 门控隐藏的日语试学库）统一使用 `__VP_REGISTER_DECK__` 注入 `window.KV_DECK_SHARDS`，消除并发 `window.KV_DECK_WORDS` 竞态；生成按需懒加载迁移映射 `www/decks/en_v2_pos_map.js`。保留 `window.KV_WORDS` 兼容 `perf.js` / `single.js`。同步更新 `build_data3.py`。
3. **本地数据绝对隔离（`www/app.js`）**：
   - 运行时彻底替换数组下标读写为 `byId` / `wordById(id)`，`wIndex` 改为 `lower -> itemId[]`。
   - 分离存储：`kv.device.v3` / `device:v3`（仅设备公共设置）、`kv.state.v3.en|ja` / `state:v3:en|ja`（各语言独立进度与会话）、`kv.sync.meta.v3.en|ja`（各语言独立同步元数据）、`kv.migration.v3` / `migration:v3`。
   - 分语言独立防抖保存定时器 `saveTimers = { en, ja }`，多标签页 `storage` 事件按语言路由。
   - 事务化 `switchContext(targetLang, targetDeckId, opts)`：切换前强制提交旧语言改动、停止音频、关闭弹窗/菜单、通过 `switchGen` 丢弃迟到的旧加载响应；跨语言切换保留原语言未完成会话。
   - 分语言 `resetLanguageProgress`（递增 `resetGen`）、`buildLanguageBackup`、`restoreLanguageBackup`（严格拒绝错语言或缺失 `lang` 的 v3 备份）。
   - P1 期间公开词库弹窗仅展示英语六库，日语通过 `__VP_TEST__` 测试验证，待 P3 开放标签 UI。
4. **一次性英语 v2 → v3 安全迁移引擎**：
   - 保留原始 `kv.state.v2` 与 IDB `state` 不改不删，支持仅 LS、仅 IDB、较新副本选择与旧版 v2 英语备份。
   - 歧义位置下标（如 `pos 0`）绝不按 `settings.deck` 猜测，隔离进 `pendingReview.ambiguous` 并保留候选列表；支持预览、导出、手动确认/忽略。
   - 临时键 `.tmp` 写入并回读校验数量守恒（0 静默丢弃），支持幂等重跑、写入中断恢复、预存 v3 优先保留与 `rollbackLegacyV2`。
   - 全程不触碰日语分区 `kv.state.v3.ja`。
5. **测试验证（10/10 全部通过）**：
   - `node test/run2.js`：通过
   - `node test/painless_fsrs.js`：通过
   - `node test/sync_and_theme.js`：通过
   - `node test/deck_switch.js`：通过（新增 `abandon` 跨词库继承 & `due(id=0)` 零污染断言）
   - `node test/exam_tags.js`：通过
   - `node test/single.js`：通过（`dist/VocabPass.html` 17.70 MB）
   - `node test/p0_baseline.js`：通过（确认 v3 稳定 ID 已解决历史冲突）
   - `node test/ja_sample_baseline.js`：通过
   - `node test/language_isolation.js`：通过（39+ 项隔离断言全绿）
   - `node test/migration.js`：通过（26+ 项迁移断言全绿）

## 已知问题与待办

- 同步接口仍为兼容 `/api/sync`，将在 **P2** 升级为独立 `/api/sync-v3/{lang}` + D1 `progress_v3` + 32 位二进制编码 + 本地 D1 集成测试。

## 下一步工作

进入 **P2：后端同步与备份系统**。
