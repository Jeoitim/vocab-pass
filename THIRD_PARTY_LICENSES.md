# 第三方数据许可与署名声明（Third-Party Data Licenses）

VocabPass 使用并遵循以下开放许可数据集的署名与共享要求。

> **JLPT 官方声明**：日本国际交流基金会 / JLPT 官方不公布现行 N5–N1 分级词表。VocabPass 中所有 JLPT 分级均标注为**参考词库**。

## 1. OpenJLPT
- **来源**：https://github.com/evanclan/OpenJLPT （固定提交 `cc55e75f14e911fa2ad6eb4d6fdfdf93e8779c40`）
- **用途**：JLPT N5–N1 参考分级词条、表记、假名读音、JMdict 编号映射、KANJIDIC2 分级汉字参考与例句索引
- **许可**：**CC BY-SA 4.0**（https://creativecommons.org/licenses/by-sa/4.0/）

## 2. JMdict / KANJIDIC2（EDRDG）
- **来源**：Electronic Dictionary Research and Development Group — https://www.edrdg.org/jmdict/j_jmdict.html 与 https://www.edrdg.org/wiki/KANJIDIC_Project.html
- **用途**：词条身份参考编号、词性/自他性映射、汉字释义构成参考
- **许可**：**CC BY-SA 4.0**（EDRDG Licence：https://www.edrdg.org/edrdg/licence.html）

## 3. Wiktionary / Kaikki.org (`zhwiktionary`)
- **来源**：https://kaikki.org/dictionary/ （简体与繁体日文词条导出）
- **用途**：经清洗与繁转简校对后的中文参考释义（`kaikki-zh-simp` / `kaikki-zh-trad`）
- **许可**：**CC BY-SA 4.0**

## 4. Tatoeba 语料库
- **来源**：https://tatoeba.org/en/downloads
- **用途**：日文例句与直连 `jpn-cmn` / 2 跳 `jpn-eng-cmn` 简体中文译文，以及经单条许可过滤（排除空许可及 NC/ND）的开放录音元数据
- **许可**：文本 **CC BY 2.0 FR** / **CC0**（https://en.wiki.tatoeba.org/articles/show/using-the-tatoeba-corpus）；音频按各录音独立标注（仅收录 `CC BY 4.0` / `CC BY-SA 4.0` / `CC0`）

## 5. Wikimedia Commons（Tofugu / WaniKani 日语词音）
- **来源**：https://commons.wikimedia.org/wiki/Category:Japanese_vocabulary_pronunciation_from_WaniKani_and_Tofugu
- **用途**：`www/decks/ja_audio_manifest.js` 中的真人日语词音直链与署名元数据（共核验收录 53 条唯一读音文件，零 NC/ND）
- **许可**：**CC BY-SA 4.0**（署名：Tofugu / WaniKani, via Wikimedia Commons）

## 6. 人工编校增补与衍生修改说明
- 仓库内 `data/ja/sample_100.json` 与 `data/ja/overrides/*.json` 中的人工简体中文释义与自编教学例句分别标注为 `curated-zh`、`curated-teaching`、`curated-zh-ja`，按 **CC BY-SA 4.0** 协议共享。
- 本项目未批量复制任何商业辞典（如小学馆《日中辞典》）或无再分发授权研究机构数据库的内容，且未编造任何高低音调标记。

## 7. 英语词库说明
- 沿用仓库既有构建来源（见 `README.md` 与 `scripts/en/build_data3.py`），本次日语开发未修改任何英语词库内容。
