# VocabPass 日语 N5–N1 开发进度

## 当前状态

- **当前阶段**：P0 完成，准备进入 P1
- **开发分支**：`feat/japanese-jlpt`（基线提交 `45c8265`，未修改 `main`）
- **最近更新**：2026-12-29

## 阶段总览

| 阶段 | 状态 | Commit | 说明 |
| --- | --- | --- | --- |
| P0 工程检查与数据准备 | 已完成 | 待本阶段提交后回填 | 冻结英语 v2 映射、修复 `deck_switch.js`、固定 OpenJLPT 快照、构建 114 条日语试验词库 |
| P1 稳定词条身份与本地数据隔离 | 待开始 | — | 稳定 `(lang, itemId)`、分语言 localStorage/IDB、切换事务、v2→v3 迁移与待确认区 |
| P2 后端同步与备份系统 | 待开始 | — | `progress_v3`、`/api/sync-v3/{lang}`、32 位二进制编码、分语言 JSON/WebDAV、本地 D1 集成测试 |
| P3 日语 UI、发音与学习体验 | 待开始 | — | 语言标签、日语短语境卡、构词/用法折叠、FSRS 适配、多语言发音与百词试学 |
| P4 完整 N5、N4 词库生产 | 待开始 | — | OpenJLPT + JMdict + Tatoeba + 开源中文释义流水线，完成 N5 (674) 与 N4 (630) |
| P5 完整 N3、N2、N1 词库与最终验收 | 待开始 | — | 完成 N3 (1658)、N2 (1776)、N1 (3070)，数据质量审计、浏览器验收、构建优化与文档收尾 |

## P0 已完成事项

1. **分支与基线保护**：从 `main` (`45c8265`) 创建独立分支 `feat/japanese-jlpt`，完整保留既有 `README.md` 与 `docs/japanese-roadmap.md` 修改。
2. **修复 `test/deck_switch.js` 断言**：分别从 `w.KV_DECKS` 校验考研与四级的首页主分母（大纲词 5490 / 5354）、额外掌握派生词分母（7328 / 5958）及弹窗总词数（12818 / 11312），未放宽断言。
3. **冻结英语 v2 六库映射**（`scripts/freeze_en_legacy_map.py`）：
   - `data/migration/en_v2_legacy_manifest.json`（SHA-256、词数、范围及冲突样例）
   - `data/migration/en_v2_pos_map.json`（765.6 KiB，覆盖 87,077 条词库成员 / 20,169 唯一归一化词条，无损还原 0 误差）
   - 复现确认：16,205 / 18,437 个位置下标在跨词库间指向不同单词（如 `pos 0`: `kaoyan=due(i=0)` vs `cet4=a(i=12818)`）。
4. **基线回归测试**：新增 `test/p0_baseline.js`，固化校验冻结映射与 v2 下标混用缺陷。
5. **固定开放日语数据源**：新增 `scripts/fetch_jp_sources.py` 拉取 OpenJLPT `cc55e75f14e911fa2ad6eb4d6fdfdf93e8779c40` 快照至 `data/raw/ja/`（已 gitignore），实测数量与路线图完全一致（N5: 674, N4: 630, N3: 1658, N2: 1776, N1: 3070，合计 7808，`withJmdictId=7797`, `withExamples=7275`）；编写 `docs/japanese-data-sources.md`。
6. **100+ 日语试验词库与测试集**：
   - `scripts/build_jp_sample.py` → `data/ja/sample_100.json`：**114 条**人工整理词条（N5: 26, N4: 24, N3: 24, N2: 20, N1: 20，`jmdictLinked=97`）
   - 覆盖同形异读 10 组、多义词 18 条、自他动词对照 24 条、纯假名/外来语/拟声拟态词 23 条、复合动词 11 条、日中同形异义词 13 条
   - `data/ja/pronunciation_audit_cases.json`：12 组发音试听审计用例
   - `test/ja_sample_baseline.js`：全部校验通过（无编造音调标记，100% 假名/中文释义/双语例句/朗读文本/来源/许可覆盖）。

## 关键技术决策

1. 仓库中 `data/raw/` 与 `data/youdao/` 已 gitignore 且本地缺失，故 `www/data.js` 与 `www/decks/*.js` 为当前英语词库唯一权威构建产物，P0–P3 期间不运行 `build_data3.py`。
2. 英语 v2 映射使用归一化词表索引 + `kinds` 紧凑字符串保存，仅 765.6 KiB 即可无损还原全部六库 `(pos, i, w, k)`。
3. GitHub REST API 存在匿名限流，`scripts/fetch_jp_sources.py` 直接使用固定 commit 的 `raw.githubusercontent.com` URL 下载并记录 SHA-256。
4. 日语词条 `pitch` 留空，避免无可靠开源声调来源时编造音调标记。

## 已知问题（待 P1 解决）

- `www/app.js` 中 `buildDeckSet()` / `markOf()` / `S.marks` / `S.fsrs` 使用分片数组位置下标，而 `rebuildIndex()` 映射词面到全局 `x.i`，导致跨词库切换时进度冲突且非考研词库 `findWord()` 失效。

## 测试结果（P0）

- `node test/run2.js`：通过
- `node test/painless_fsrs.js`：通过
- `node test/sync_and_theme.js`：通过
- `node test/deck_switch.js`：通过（已修复 2 处基线断言）
- `node test/exam_tags.js`：通过
- `node test/single.js`：通过
- `node test/p0_baseline.js`：通过
- `node test/ja_sample_baseline.js`：通过

## 下一步工作

进入 **P1：稳定词条身份与本地数据隔离**。
