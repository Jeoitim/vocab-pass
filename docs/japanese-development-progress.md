# VocabPass 日语 N5–N1 开发进度

## 当前状态

- **当前阶段**：P0–P5 及最终验收全部完成
- **开发分支**：`feat/japanese-jlpt`（基线提交 `45c8265`，未修改 `main`、未推送远端、未改动生产 D1）
- **最近更新**：2026-12-29

## 阶段总览

| 阶段 | 状态 | Commit | 说明 |
| --- | --- | --- | --- |
| P0 工程检查与数据准备 | 已完成 | `146d6cb` | 冻结英语 v2 映射、修复 `deck_switch.js`、固定 OpenJLPT 快照、构建 114 条日语试验词库 |
| P1 稳定词条身份与本地数据隔离 | 已完成 | `b5a9aa8` | 稳定 `(lang, itemId)`、v3 分片注册表、分语言 localStorage/IDB、切换事务、v2→v3 安全迁移 |
| P2 后端同步与备份系统 | 已完成 | `7abaa8c` | `progress_v3`、`/api/sync-v3/{lang}`、`b16` 32 位编码、分语言 JSON/WebDAV、本地 SQLite/D1 全场景集成测试 |
| P3 日语 UI、发音与学习体验 | 已完成 | `1fd262e` / `7ff9635` / `4fd545d` / `789c567` | 语言标签、日语短语境卡、构词/用法折叠、FSRS 适配、多语言发音与试学通过 |
| P4 完整 N5、N4 词库生产 | 已完成 | `4b29b86` / `4b84f84` / `054c09b` | 构建开源数据流水线、完成 JLPT N5 (674) 与 JLPT N4 (630) 全量词库及音频清单懒加载 |
| P5 完整 N3、N2、N1 词库与体验增强 | 已完成 | `e2df7d3` / `ad7fe0d` / `b610741` / `1e4fb73` | 升级 2 跳 Tatoeba 与 Wikimedia 音频发现、完成 N3 (1,658) / N2 (1,776) / N1 (3,070) 及进阶标签/筛选增强 |
| 最终验收（审计 / 浏览器 QA / 性能 / 文档） | 已完成 | `fb66ea2` / `01bf3ae` / QA-3（本次） | 全量审计报告、52 处片假名误配修复、真实浏览器多视口截图验收与芯片换行修复、性能基准、架构与许可文档 |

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

## P3 已完成事项（4 个独立提交）

1. **`1fd262e` 语言标签与日语界面整合**：`openDeckPicker()` 增加 `[英语][日语]` 可访问标签（独立预览状态、取消不改状态、未载入显示「待载入」、N5 隐藏范围开关、N4–N1 支持本级/累计去重）；首页、词表（含平片假名互通检索）、导出（含假名/级别/来源许可）、设置与来源说明全部适配日语并保持英语体验与零技术术语。
2. **`7ff9635` 日语读音与语境学习卡**：卡片正面独立显示短语境、`[看读音]`、`[听发音]`（纯假名隐藏重复看读音）；安全 `{漢字|かんじ}` 振假名渲染；主释义与搭配、例句 `[听例句]`、可折叠其他义项 / 自他动词对照（支持跳转）/ 构词与用法 / 数据来源与许可。
3. **`4fd545d` 日语无痛模式与 FSRS 适配**：`inferJapanesePainlessRating` 独立于英语；看读音记 `weakReading` 不误判词义遗忘；展开构词/自他/来源折叠区与播放音频自动暂停计时；听音题播放不降级；新词首次滑过禁止直接判为熟悉；`weakReading` 完整通过 `b16` 同步往返。
4. **多语言发音与回退（`www/audio.js`）**：优先级为已核验真人录音 → 已核验预生成音频 → 本地匹配语言语音（`localService`）→ 用户启用的在线语音（离线禁用）→ 假名回退提示；严禁使用英语/中文声音冒充日语；单词朗读强制使用核定假名，例句使用 `jaRead`；监听 `voiceschanged`；切卡/切语言/关弹窗立即中止旧音频。`build_single.py` 支持 `--include-decks`，默认将日语试学分片内联进 `dist/VocabPass.html`（17.90 MB）。
5. **修复累积范围 bug**：`buildDeckSet()` 在 `ja` 累计模式下按 `DECKS_CUMULATIVE_JA(curDeck)` 接受所有前级词条，修复 `jlpt-n4`/`n1` 累计模式下首页与词表漏掉前级词条的问题。
6. **测试验证（12/12 全部通过）**：`run2.js`, `painless_fsrs.js`, `sync_and_theme.js`, `deck_switch.js`, `exam_tags.js`, `single.js`（含离线切换日语）, `p0_baseline.js`, `ja_sample_baseline.js`, `language_isolation.js`, `migration.js`, `sync_v3_d1_integration.mjs`, `ja_learning_and_audio.js`（34/34）。

## P4 已完成事项（3 个独立提交）

1. **`4b29b86` 数据构建流水线**：扩展 `scripts/fetch_jp_sources.py` 拉取 OpenJLPT `kanji/n5..n1.json`、Tatoeba 日中直连/音频清单、Kaikki 中文 Wiktionary（简繁双库）至 gitignored `data/raw/ja/`；建立 `scripts/jp_pipeline/{normalize,sources,linguistics,build_decks}.py`。
2. **`4b84f84` JLPT N5 全量词库**：
   - 修复 `build_decks.py` 写入统一 LF 换行与 `pick_kaikki_glosses` 假名误配同音汉字问题；加固 `normalize.py`（Wiktionary 元数据/音标/动词活用噪声过滤 + 常用繁转简映射）。
   - 新增 `data/ja/overrides/n5_supplement.json`、`scripts/jp_pipeline/audit_gaps.py`、`scripts/jp_pipeline/inspect_shard.py`、`test/ja_n5_n4_quality.js`。
   - 实测 N5：**674/674**（读音 100.0%、简体中文释义 100.0%、双语例句及 `jaRead` 100.0%、构词/用法 559/674 = 82.9%、来源与许可追溯率 100.0%、多义词 5、开放许可 Tatoeba 音频 3、重复 0、噪声/英文泄漏/繁体残留/虚构音调均 0）。
   - 释义来源：`kaikki-zh-trad: 288`, `curated-zh: 212`, `kaikki-zh-simp: 174`；例句来源：`tatoeba-matched: 397`, `curated-teaching: 152`, `tatoeba-direct: 101`, `curated-zh-ja: 24`；校对状态：`wiktionary-verified: 462`, `reviewed: 212`。
3. **P4-3 JLPT N4 全量词库与音频清单懒加载**：
   - 修复 `sources.py` 合并覆盖项时嵌套 `source` 字典被整段替换的问题；进一步加固 `normalize.py` 繁转简与音标/维基噪声规则。
   - 新增 `data/ja/overrides/n4_supplement.json` 补齐 42 条缺释义+例句、80 条缺释义（保留 Tatoeba 验证例句）、99 条缺例句及 Kaikki 噪声项。
   - 实测 N4：**630/630**（读音 100.0%、简体中文释义 100.0%、双语例句及 `jaRead` 100.0%、构词/用法 534/630 = 84.8%、来源与许可追溯率 100.0%、多义词 3、开放许可 Tatoeba 音频 1、重复 0、与 N5 跨级重复 0、噪声/英文泄漏/繁体残留/虚构音调均 0）。
   - 释义来源：`curated-zh: 256`, `kaikki-zh-trad: 223`, `kaikki-zh-simp: 151`；例句来源：`tatoeba-matched: 375`, `curated-teaching: 142`, `tatoeba-direct: 91`, `curated-zh-ja: 22`；校对状态：`wiktionary-verified: 374`, `reviewed: 256`。
   - `www/app.js` 新增 `loadJaAudioManifest()` 在切到日语时按需加载 `decks/ja_audio_manifest.js`（英语首屏零额外请求）；`www/audio.js` 新增 `hasManifest()`；`build_single.py` 在包含日语分片时于 `audio.js` 之后内联音频清单。
   - `www/decks/ja_audio_manifest.js` 共收录 4 条严格过滤的开放许可（非 NC/ND）Tatoeba 例句音频元数据。
4. **测试验证**：`ja_n5_n4_quality.js`（N5+N4 全量质量 + 跨级去重 + 音频许可 + 懒加载 + 离线回退）及全部 13 套自动化测试待确认全绿。

## P5 与最终验收完成情况

1. **五级全量实测指标**（详见 `docs/reports/ja_full_audit_report.md`）：
   - N5=674、N4=630、N3=1,658、N2=1,776、N1=3,070，合计 **7,808** 唯一学习项（0 重复 ID、0 跨级重复 `(w,r)`、0 虚构音调）。
   - 读音、简体中文核心释义、双语例句与 `jaRead`、来源与许可追溯率全部 **7,808/7,808 (100.0%)**。
   - 构词/用法/辨析覆盖 **7,118/7,808 (91.2%)**；开放许可真人音频清单 **66 条**（61 词音 + 5 例句音，0 NC/ND，词音命中率 0.78%）。
   - 校对状态：`reviewed: 3,432`、`wiktionary-verified: 4,376`、`draft: 0`。
2. **关键缺陷修复**：
   - 修复 `normalize.py` 中 `META_GLOSS_RE` 误伤「见」开头释义及 `META_SUBSTR_RE` 误伤「假名拼写」的问题。
   - 修复 `build_decks.py` 中短片假名子串误配（52 处如 `トン→ボストン`、`ペット→カーペット`），补齐 28 条片假名人工例句。
   - 修复真实浏览器验收发现的 `词表` `#chips-filter` 单行裁切缺陷（改为 `flex-wrap: wrap` 并复验通过）。
3. **测试矩阵（15/15 全部通过）**：
   - `ja_n5_n4_quality.js`（全五级）、`multilingual_e2e_regression.js`、`perf_benchmark.js`、`run2.js`、`painless_fsrs.js`、`sync_and_theme.js`、`deck_switch.js`、`exam_tags.js`、`single.js`、`p0_baseline.js`、`ja_sample_baseline.js`、`language_isolation.js`、`migration.js`、`sync_v3_d1_integration.mjs`、`ja_learning_and_audio.js`。
4. **性能与构建实测（`test/perf_benchmark.js`）**：
   - 英语首屏启动 **817.6 ms**，额外加载日语分片/音频脚本 **0 个**。
   - 语言切换 EN→N5 **57.0 ms**，N5→N1 累计（7,808 词）**322.0 ms**。
   - 7,808 词全量检索均值 **18.7 ms/次**；200 张连续过词 **1,044.4 ms（5.22 ms/张）**。
   - `b16` 全量 FSRS 载荷：英语 20,169 词 **420.2 KiB**、日语 7,808 词 **162.7 KiB**（均 < 512 KiB）。
   - `dist/VocabPass.html`：**24.86 MiB**（含全部 5 个日语分片与 66 条音频清单）；日语分片+音频合计 **7.91 MiB**。
5. **已知限制与部署注意**：
   - 线上 Cloudflare D1 生产库未改动，部署前需按 `docs/sync-migration-and-deployment.md` 执行 `migrations/0001_reset_to_progress_v3.sql`。
   - 真人词音覆盖 61/7,808（0.78%），其余词条依赖设备本地 `ja-JP` TTS（无日语语音时提示并显示假名，绝不使用英语/中文声音冒充）。
   - 尚未执行跨操作系统实机（iOS Safari / Android Chrome / Windows Edge）人耳音质试听。

## 后续精简与统一整理（v3 破坏性清理 / UI 统一 / 脚本归档）

- **`9535bc0` 移除旧版 v2 迁移与兼容层**：单用户破坏性升级，删除 `functions/api/sync.js`、`migrations/0002_progress_v3.sql`、`data/migration/*`、`scripts/freeze_en_legacy_map.py`、`test/migration.js`、`www/decks/en_v2_pos_map.js` 及 `www/app.js` 内全部 v2 迁移/b10 兼容代码；新增 `migrations/0001_reset_to_progress_v3.sql` 重建纯净 `progress_v3`。
- **`cf5df16` 统一英/日学习卡 UI 与交互逻辑**：移除卡片内重复的 `#btn-ja-speak`（统一复用底部发音栏与 `S` 键），将读音与轻量「看读音」按钮移入词下音标槽位并新增 `R` 快捷键，统一 `#reveal-hint` 文案、`.outline`（`参考释义`）与 `.fold` 折叠区样式。已通过 14/14 自动化测试及桌面 `1440×900` / 手机 `375×812` 真实浏览器对比验收。
- **脚本目录整理（本提交）**：将根目录散落的 6 个 Python 脚本归入 `scripts/build_single.py` 与 `scripts/en/`（`build_data3.py`、`build_relmap.py`、`fetch_youdao.py`、`sense_judge.py`、`gloss_syn.py`），修复相对路径与包导入，更新 `package.json`（新增 `build` 脚本）、`.gitignore` 及相关文档。
