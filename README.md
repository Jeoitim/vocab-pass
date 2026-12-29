<p align="center">
  <img src="www/icons/icon.svg" alt="VocabPass Logo" width="84" height="84">
</p>

<h1 align="center">VocabPass · 无痛过词</h1>

<p align="center">
  <b>既要无痛，也要完全掌控</b><br>
  面向英语考试（考研 / 四六级 / 雅思 / 托福 / GRE）与日语 JLPT N5–N1 参考词库的轻量过词工具：左右滑动流畅过词、英日学习进度完全隔离、自动三态归类与复习调度、多端无缝同步。
</p>

<p align="center">
  <img src="docs/home.png" alt="VocabPass 首页截图" width="880">
</p>

---

## 启发与产品理念

已完成英语六大词库与日语 **JLPT N5–N1 参考词库（共 7,808 词）** 的完整支持，详见：
- [多语言架构说明](docs/multilingual-architecture.md)
- [日语词库数据来源与构建规范](docs/japanese-data-sources.md)
- [日语全量数据质量审计报告](docs/reports/ja_full_audit_report.md)
- [开发进度记录](docs/japanese-development-progress.md)
- [第三方数据许可与署名](THIRD_PARTY_LICENSES.md)
- [路线图文档](docs/japanese-roadmap.md)

### 启发来源

VocabPass 受到「**无痛单词**」产品理念的深刻启发：传统背单词软件往往带有强烈的打卡焦虑与“单词债”压力——几天没打开就积压数百个待复习词，每次过词都要在“认识 / 模糊 / 忘记”之间做大量细碎决策，消耗自控力，最终让人放弃。

### 产品理念：既要无痛，也要完全掌控

我们相信好的学习工具不该在「省心」与「自由」之间二选一：

- **既要无痛**：默认进入**无痛模式**。打开只需在「无痛混合 / 优先复习 / 优先新词」中任选其一，点一下「开始无痛过词」，像刷卡片一样**左右滑动**即可切换新旧单词。不需要手动给每个词打分，系统会根据你的自然浏览节奏自动完成「熟悉 / 认识 / 困难」三态标注并安排下次见面，没有红点催债，随时开始、随时停下。
- **也要完全掌控**：无痛不等于黑盒。当你需要针对性冲刺时，所有掌控权依然完全交给你——
  - **聚焦必备大纲词**：主进度条、首页统计与默认过词均只计入核心大纲词（如考研 5490 词），降低心理负担；派生词降级为额外拓展考核，在主进度条下方以独立卡片记录「额外掌握派生词」，选择含派生词或全部词时按固定 20% 比例优先穿插与本次大纲词同根关联的派生词；
  - 随时展开手动范围筛选（仅大纲词 / 全部词 / 仅熟词生义 / 仅派生词）；
  - 随时在词表中检索、查看逐义项释义与真题例句、手动微调任意词条状态；
  - 随时一键导出「认识 + 困难」词表（支持带释义例句、纯词表或表格文件）带去其他工具或打印背诵；
  - 支持考研、四级、六级、雅思、托福、GRE 词库自由切换，已学记录跨词库永久保留；
  - 多端同步只同步你的学习进度与所选词库范围，外观壁纸与深浅主题由每台设备各自独立保存。

---

## 技术细节

> 面向用户的界面中隐藏所有技术术语，以下实现细节集中记录于此。

### 无痛模式与 FSRS-5 记忆调度

1. **核心算法（FSRS-5）**：
   - 采用标准 FSRS-5 19 参数权重与遗忘曲线 $R(t, S) = (1 + \frac{19}{81} \cdot \frac{t}{S})^{-0.5}$（目标保留率 $90\%$）。
   - 为每个已学词条维护 `{ s, d, due, last, reps, lapses, st }`（稳定性 Stability、难度 Difficulty、下次到期时间、上次复习时间、复习次数、遗忘次数、学习状态），分别处理同日内短间隔与跨日长间隔更新。
2. **无感行为推断（隐式评分）**：
   - 无痛模式下隐藏手动分类按钮，依据自然浏览行为自动推断评分（`1` Again / `2` Hard / `3` Good / `4` Easy）：
     - 未展开释义直接滑过：停留 $< 3.5\text{s}$ 判为 `Easy (4)`，否则判为 `Good (3)`。
     - 轻点展开释义：快速确认（展开后 $< 2\text{s}$ 且总计 $< 4.5\text{s}$）判为 `Good (3)`；正常阅读（展开后 $< 6.5\text{s}$）判为 `Hard (2)`；长时间细看（$\ge 6.5\text{s}$）判为 `Again (1)`。
3. **自动三态标注与记忆曲线规则（`熟悉 / 认识 / 困难`）**：
   - **禁止一次通过**：新词首次滑过最高按 `Good (3)` 起步并标为 **认识 (`2`)**，安排 1~2 天后二次确认；至少经过 **2 次确认** 且稳定性 `s >= 4.0` 天才晋升为 **熟悉 (`1`)**。
   - **多次认识逐步降低复习权重**：每次 `Hard (2)` 复习均稳步提升稳定性与间隔（并随次数递增间隔下限），在到期排序中施加频次阻尼，使多次认识词逐渐让位于新遗忘/困难词；连续 4 次以上认识且稳定性 `s >= 5.0` 天时自然沉淀为熟悉。
   - **动态遗忘回流 & 困难词本轮复现**：记忆保留率 $R(t, S) < 85\%$ 自动回流待复习队列；本轮判为 **困难 (`3`)** 的词会在 6 词后轻度复现一次（每轮最多一次）。
4. **三种无痛策略**：
   - **无痛混合（默认）**：按可提取性 $R$ 升序取出到期复习词，与未学新词自然穿插，避免集中“还债”。
   - **优先复习**：优先推送到期复习词（含历史认识/困难词），再补充新词。
   - **优先新词**：优先推送未学新词，再穿插待复习词。
5. **交互手势与快捷键**：
   - 卡片支持触摸与鼠标**左右滑动**切换新旧单词（左滑下一个并触发自动记录，右滑回看上一个且不重复计次），并兼容键盘 `←` / `→`、`Space` / `Enter` 与 `S` 发音。

### 本地存储与多端同步架构

- **本地双写存储**：`localStorage` 同步快照（秒开）+ `IndexedDB` 主副本（大容量、防丢失），支持随时导出/恢复 JSON 备份。
- **Cloudflare D1 主力云同步（`/api/sync`）**：
  - 免注册同步码（客户端 SHA-256 派生 `X-Sync-Uid`）。
  - `If-None-Match` + `ETag` 实现 304 零流量检查。
  - 词条标记支持稀疏 JSON / 2-bit Base64 紧凑打包；FSRS 状态采用**定长 10 字节二进制 + Base64 编码**（`ff: "b10"`，每词固定 10 字节存 `wordIdx / s / d / last / dueDelta / reps / lapses / st`，考研 5490 词全量约 73.5 KB，GRE 全量含派生约 246 KB；服务端单次同步上限已扩容至 **512 KB**，可覆盖约 38,000 词），向下兼容旧 JSON 格式，多端合并按 `last` 时间戳保留最新记录。
  - **多语言可扩展设计**：同步 UID 已预留语言命名空间（英语沿用 `vocabpass:v1:<key>`，未来新增日语等语言时自动派生 `vocabpass:v1:<lang>:<key>`），用户仅需 1 个同步码即可在云端按语言独立分片同步；朗读接口亦按词库 `lang` 自动切换语音。
  - **同步范围隔离**：仅同步学习标记、FSRS 进度与词库/过词范围偏好（`deck`, `pmode`, `kind`, `round`, `limit`, `order`, `skipKnown`）；外观、壁纸、模糊度、背景压暗（默认 `30%`）与深浅主题仅保存于本机，不在设备间互相覆盖。
  - 乐观锁 `If-Match` 推送，遇 `409 Conflict` 自动拉取合并增量后重试；20 秒延迟合并推送降低请求开销。
- **坚果云 WebDAV 冷备份（`/api/dav`）**：通过同源反代解决跨域限制，服务端不持久化账号密码。

### 义项归类逻辑

见 `scripts/en/sense_judge.py`。每个义项分成三类：

- **大纲义**（`g:0`）：匹配大纲释义（含同义扩展）、或带考研/四级/六级/高中标签、或与大纲释义同词性且共享长公共子串。
- **熟词生义**（`g:1`）：都不命中，但该义项带双语例句 —— 有例句才值得提示。
- **中性义**（`g:2`）：不命中且没例句，展示但不标生义。

例：`rare` 大纲是「稀有的,难得的,珍奇的;稀薄的,稀疏的」，有道分词得到「少见的 / 稀罕的 / 稀薄的」三个都归大纲义，只有「半熟的」「极好的」这类才是生义。`scripts/en/gloss_syn.py` 负责拉平中文近义表达，避免熟义误标生义。

### 词库范围

| 词库 | 词条 | 大纲 | 说明 |
|---|---|---|---|
| 考研英语 | 12818 | 5490 | 大纲 5500 词 + 四六级基础词 |
| 四级 | 11312 | 5354 | 高考 + 初中基础词 + cet4 标签 |
| 六级 | 13497 | 7109 | 四级 + cet6 标签 |
| 雅思 | 14808 | 8509 | ielts/toefl 标签 + 六级 |
| 托福 | 16205 | 10517 | toefl 标签 + 六级 |
| GRE | 18437 | 12578 | gre 标签 + 六级 |

词条数 = 大纲词 + 派生词形。因 ECDICT 单标签存在漏标，国内官方大纲考试按层级并集（初中 ⊂ 高考 ⊂ 四级 ⊂ 六级）取词表。标记按全局唯一 `i` 记录，切换词库不会丢掉已学记录。

### 目录结构

```
www/                 源文件（开发用）
  index.html
  style.css
  app.js
  data.js            词库清单 + 默认词库数据（由构建脚本生成）
  decks/*.js         词库分片（切换词库时按需加载）
  icons/             SVG + PNG 图标（产品 Logo）
  desk/              海湾自习室像素壁纸（清晨、白天、黄昏、夜晚）
  manifest.webmanifest
docs/
  home.png           首页截图
dist/
  VocabPass.html     单文件版（离线双击即用）
  site/              可直接部署到 Cloudflare Pages 的静态站点
scripts/
  build_single.py    打包单文件版 + 部署目录
  build_multilingual_decks.py  多语言 v3 分片与注册表同步
  en/                英语词库构建脚本（build_data3 / sense_judge / gloss_syn / build_relmap / fetch_youdao）
  jp_pipeline/       日语 JLPT 数据流水线与质量审计
test/                jsdom 功能测试、无痛模式 FSRS 测试、隔离与同步测试
```

### 日语 JLPT N5–N1 参考词库（官方不公布分级词表）

| 词库 | 参考词条 | 唯一 ID | 读音 / 简体释义 / 双语例句 / 来源许可 | 真人词音 / 例句音 |
|---|---:|---:|---:|---:|
| JLPT N5 | 674 | 674 | 100.0% | 27 / 2 |
| JLPT N4 | 630 | 630 | 100.0% | 18 / 0 |
| JLPT N3 | 1,658 | 1,658 | 100.0% | 10 / 0 |
| JLPT N2 | 1,776 | 1,776 | 100.0% | 1 / 0 |
| JLPT N1 | 3,070 | 3,070 | 100.0% | 5 / 3 |
| **合计** | **7,808** | **7,808** | **100.0%（0 跨级重复）** | **61 / 5** |

英日学习进度严格按 `(lang, itemId)` 隔离，支持独立本地存储、`/api/sync-v3/{lang}` + `progress_v3` 分区同步（`b16` 32 位定长编码：全量英语 420.2 KiB，全量日语 162.7 KiB，均 < 512 KiB）、分语言备份恢复（`vocabpass-en-v3.json` / `vocabpass-ja-v3.json`）及多语言发音回退（`www/audio.js`）。

### 构建、测试与部署

```bash
python3 scripts/en/build_data3.py  # 英语词库构建（需 data/raw/ecdict.csv）
python scripts/fetch_jp_sources.py
python scripts/fetch_jp_wikimedia_audio.py --max-pages 10
python -m scripts.jp_pipeline.build_decks --levels all
python scripts/build_single.py     # 生成 dist/VocabPass.html (24.84 MiB) 与 dist/site/
node test/ja_n5_n4_quality.js
node test/multilingual_e2e_regression.js
node test/perf_benchmark.js
node test/painless_fsrs.js
node test/run2.js
node test/sync_and_theme.js
node test/sync_v3_d1_integration.mjs
```

#### Cloudflare Pages + D1 云同步部署

1. 将仓库接入 Cloudflare Pages，构建输出目录设为 `dist/site`（Cloudflare 会自动部署根目录的 `functions/api/`）。
2. **破坏性重建 D1 数据库**（单用户无需保留旧版表）：
   ```bash
   npx wrangler d1 execute vocab-pass-db --remote --file=./migrations/0001_reset_to_progress_v3.sql
   ```
   全新部署可直接执行 `schema.sql`。
3. 在 Cloudflare Pages 项目 **Settings → Functions → D1 database bindings** 中，添加绑定变量名 `DB` 指向 `vocab-pass-db`。
4. 完成后即可使用 `/api/sync`（D1 主力同步）、`/api/dav`（坚果云可选冷备份反代）与 `/api/bing`（必应每日壁纸）。
