# 日语词库数据来源与构建规范

本文档记录 VocabPass 日语 JLPT N5–N1 参考词库的数据来源、许可条款、署名义务与可重复构建流程。

> **重要声明**：日本国际交流基金会 / JLPT 官方不公布现行 N5–N1 分级词表。本项目中所有级别均标注为 **JLPT 参考词库**，基于社区通行的开放分级表与词典数据整理而成。

---

## 一、可开放再分发的数据源

| 数据源 | 用途 | 许可协议 | 快照 / 地址 | 署名与约束 |
| --- | --- | --- | --- | --- |
| **OpenJLPT** (`evanclan/OpenJLPT`) | N5–N1 参考分级、表记、假名读音、`jmdict_id`、词性、例句索引 | **CC BY-SA 4.0** | 固定提交 `cc55e75f14e911fa2ad6eb4d6fdfdf93e8779c40` | 需署名 OpenJLPT 及上游来源，衍生数据集沿用 CC BY-SA 4.0 |
| **JMdict** (EDRDG) | 词条编号对齐、读音限制、词性、自他性、义项核验 | **CC BY-SA 4.0** (EDRDG Licence) | https://www.edrdg.org/jmdict/j_jmdict.html | 需注明 EDRDG 版权归属并保留许可链接；可通过 `scriptin/jmdict-simplified` 获取 JSON 版 |
| **KANJIDIC2** (EDRDG) | 汉字音训读、释义、笔画与部件辅助 | **CC BY-SA 4.0** (EDRDG Licence) | https://www.edrdg.org/wiki/KANJIDIC_Project.html | 仅取汉字属性，不使用其 2010 年前旧四级 JLPT 字段 |
| **Tatoeba 语料库** | 日文例句（含田中语料库 B 行）及中日直连译文 | 文本 **CC BY 2.0 FR** / **CC0** | https://tatoeba.org/en/downloads | 保留 `tatoeba_id` 链接；录音许可按单条独立核验，空许可或非允许协议一律不收录 |
| **Wiktionary / Kaikki.org** (`wiktextract`) | 开源中日释义补充与义项交叉核验 | **CC BY-SA 4.0** | https://kaikki.org/dictionary/ | 仅在核验后入库，并保留修改记录与 CC BY-SA 4.0 许可 |
| **Wikimedia Commons 日语词音** | 后续精校真人词音候选（如 WaniKani/Tofugu 公开条目） | 逐文件核验 | https://commons.wikimedia.org/wiki/Category:Japanese_vocabulary_pronunciation_from_WaniKani_and_Tofugu | 必须逐文件确认说话人授权、署名与离线分发许可后方可收录 |

### 本机已固定快照校验（`data/raw/ja/`，已加入 `.gitignore`）

使用 `python scripts/fetch_jp_sources.py` 从 OpenJLPT 固定提交 `cc55e75f14e911fa2ad6eb4d6fdfdf93e8779c40` 下载并校验：

| 文件 | 条目数 | 字节数 | SHA-256（前 16 位） |
| --- | ---: | ---: | --- |
| `data/json/vocab/n5.json` | 674 | 903,547 | `a8b27f967a397824` |
| `data/json/vocab/n4.json` | 630 | 836,848 | `406f5184ae55cda1` |
| `data/json/vocab/n3.json` | 1,658 | 2,046,328 | `2323655eeffb63f7` |
| `data/json/vocab/n2.json` | 1,776 | 1,982,677 | `8dcb7321af7dd02c` |
| `data/json/vocab/n1.json` | 3,070 | 3,233,496 | `352f462f51dcb808` |
| **合计** | **7,808** | **9,002,896** | — |

此外，`scripts/fetch_jp_sources.py` 已缓存 OpenJLPT `kanji/n5..n1.json`、Tatoeba 日中直连与 2 跳（`jpn-eng_links.tsv.bz2`、`eng-cmn_links.tsv.bz2`）及录音元数据、Kaikki 中文 Wiktionary 简繁双库；`scripts/fetch_jp_wikimedia_audio.py` 核验收录 Wikimedia Commons（Tofugu / WaniKani，CC BY-SA 4.0）真人词音并写入 `data/ja/wikimedia_audio_verified.json`。完整 7,808 词实测审计见 [ja_full_audit_report.md](reports/ja_full_audit_report.md)。

覆盖率实测：`withJmdictId = 7,797 / 7,808 (99.86%)`，`withExamples = 7,275 / 7,808 (93.17%)`。完整校验值保存在本机 `data/raw/ja/source_manifest.json`。

---

## 二、仅作参考核对、不直接批量复制的资源

以下资料未获得开放再分发许可，或需单独研究/机构授权。在本项目中仅用于允许范围内的语义查核与外链跳转，**禁止批量抓取并入词库发布**：

- **小学馆《日中辞典》**：https://www.shogakukan.co.jp/books/09515653 （商业出版物）
- **国立国语研究所（NINJAL）基本动词手册**：https://www2.ninjal.ac.jp/verbhandbook/about.html
- **国立国语研究所（NINJAL）复合动词词典（複合動詞レキシコン）**：https://www2.ninjal.ac.jp/vvlexicon/about.html
- **日本语教育语汇表（JEV）**：需按官方条款核验，不默认随静态站点再分发。

---

## 三、数据来源标记与审校原则

1. **如实标注来源**：每条词条分别记录表记/读音来源、中文释义来源、例句来源与译文来源（如 `curated` 自编教学例句、`tatoeba` 开放语料、`openjlpt+jmdict` 词典对齐）。
2. **禁止冒充权威原文**：自编教学例句统一标为 `curated`，不得标为真题或商业词典原文；未经人工审校的辅助生成内容不得标为 `reviewed`。
3. **高低音调留空**：无可靠公开声调来源时不编造音调核数字（`pitch` 默认留空）。
4. **构词分析克制准确**：仅标注确定的汉字构词、接头/接尾词、复合动词、自他对照、外来语原词及日中同形异义辨析；不强行拆解固定读法，不编造历史词源。
5. **同形异读独立学习项**：以 `(lang, itemId)` 作为持久身份，学习项去重键结合表记、读音与义项范围（如 `開く|あく` 与 `開く|ひらく` 严格分离），活用形不新增独立学习项。

---

## 四、可重复构建流水线架构

```text
data/raw/ja/                   # 原始快照（gitignored，由 scripts/fetch_jp_sources.py 拉取）
  openjlpt/                    # OpenJLPT N5-N1 + NOTICE.md + LICENSE
  source_manifest.json         # 版本与 SHA-256 校验清单
data/ja/
  item_registry.json           # P1/P4 维护的只追加日语 itemId 注册表（永不回收）
  sample_100.json              # P0 100+ 高质量试验词条（覆盖 N5-N1 与六类语言现象）
  pronunciation_audit_cases.json # 发音与 TTS 试听回归用例
  overrides/                   # P4/P5 人工修订与校对层（优先覆盖自动生成结果）
scripts/
  fetch_jp_sources.py          # 拉取并校验开放原始快照
  build_jp_sample.py           # 生成与校验 100+ 试验词条
  jp_pipeline/                 # P4 完整 N5-N1 词库构建流水线
www/decks/jlpt-n*.js           # 发布到静态站点与离线包的日语分片
```
