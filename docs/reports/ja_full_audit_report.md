# VocabPass 日语 JLPT N5–N1 全量数据质量审计报告

> 本报告全部数字均由脚本直接读取已构建的 `www/decks/jlpt-n*.js` 与 `www/decks/ja_audio_manifest.js` 实测计算，不含任何估算值。

## 一、分级实测总表

| 级别 | 词条数 | 读音 | 简体释义 | 多义词 | 双语例句 | 例句读音 | 构词/用法 | 真人词音 | 真人例句音 | 来源/许可 | 重复 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| N5 | 674 | 674 (100.0%) | 674 (100.0%) | 5 | 674 (100.0%) | 674 (100.0%) | 561 (83.2%) | 27 | 2 | 674 (100.0%) | 0 |
| N4 | 630 | 630 (100.0%) | 630 (100.0%) | 3 | 630 (100.0%) | 630 (100.0%) | 539 (85.6%) | 18 | 0 | 630 (100.0%) | 0 |
| N3 | 1658 | 1658 (100.0%) | 1658 (100.0%) | 2 | 1658 (100.0%) | 1658 (100.0%) | 1541 (92.9%) | 10 | 0 | 1658 (100.0%) | 0 |
| N2 | 1776 | 1776 (100.0%) | 1776 (100.0%) | 3 | 1776 (100.0%) | 1776 (100.0%) | 1569 (88.3%) | 1 | 0 | 1776 (100.0%) | 0 |
| N1 | 3070 | 3070 (100.0%) | 3070 (100.0%) | 0 | 3070 (100.0%) | 3070 (100.0%) | 2908 (94.7%) | 5 | 3 | 3070 (100.0%) | 0 |
| **合计** | **7808** | **7808 (100.0%)** | **7808 (100.0%)** | **13** | **7808 (100.0%)** | **7808 (100.0%)** | **7118 (91.2%)** | **61** | **5** | **7808 (100.0%)** | **0** |

## 二、关键完整性指标

- 唯一学习项 ID 总数：**7808**（重复 ID：**0**）
- 唯一 `(w, r)` 键总数：**7808**（跨级重复：**0**）
- 虚构音调标记 (`pitch`) 数量：**0**（无可靠公开声调来源，保持留空）
- 开放许可音频清单总条目：**66**（词音 `61` + 例句音 `5`；命中当前词库词音 `61` 条 = **0.78%**，命中当前例句音 `5` 条）
- 预生成合成音频覆盖率：**0 / 7808 (0.0%)**（运行时回退设备本地 `ja-JP` TTS，严禁英语/中文冒充）
- 音频类型分布：`{'human': 66}`
- 音频许可分布：`{'CC BY 4.0': 5, 'CC BY-SA 4.0': 61}`

## 三、来源、许可、审校状态与语言标签分布

- 释义来源：`{'kaikki-zh-trad': 2593, 'curated-zh': 3456, 'kaikki-zh-simp': 1759}`
- 例句来源：`{'tatoeba-indirect': 2342, 'curated-teaching': 2345, 'tatoeba-direct': 678, 'tatoeba-matched': 2354, 'curated-zh-ja': 89}`
- 校对状态：`{'wiktionary-verified': 4352, 'reviewed': 3456}`（待人工复核 draft：`0`）
- 词条许可组成：`{'CC BY-SA 4.0': 7808}`
- 语言现象标签：`{'kana_only': 1155, 'loanword': 535, 'compound_verb': 114, 'transitivity_pair': 101, 'onomatopoeia': 67, 'false_friend': 46, 'homograph': 19, 'formal': 19, 'polysemous': 13, 'spoken': 13, 'register_formal': 13, 'conjugation_focus': 3}`

## 四、分层随机抽样检查（每级 5 条，共 25 条，固定种子 `20261229`）

| 级别 | ID | 表记 | 读音 | 核心释义 | 例句节选 | 释义来源 | 例句来源 | 状态 |
| --- | ---: | --- | --- | --- | --- | --- | --- | --- |
| N5 | 332 | 声 | こえ | 声音；(人、 动物发出的)声，声音 | あなたの声が聞けてうれしいわ。 | kaikki-zh-trad | tatoeba-direct | wiktionary-verified |
| N5 | 464 | 食べ物 | たべもの | 食物，食品（总称）；某一种食物 | 宇宙でどうやって食べ物をみつけるの？ | kaikki-zh-trad | tatoeba-matched | wiktionary-verified |
| N5 | 294 | 今日 | きょう | 今天 | 今日はとてもいい天気です。 | curated-zh | curated-teaching | reviewed |
| N5 | 577 | 入る | はいる | 进入；到达 | 学校のオーケストラに入るつもりなのだ | kaikki-zh-trad | tatoeba-matched | wiktionary-verified |
| N5 | 297 | 去年 | きょねん | 去年 | あなたは去年どこに住んでいましたか。 | kaikki-zh-trad | tatoeba-matched | wiktionary-verified |
| N4 | 1321 | もちろん | もちろん | 勿论： 当然 | もちろん、真実は美しい。だが嘘もまた | kaikki-zh-trad | tatoeba-matched | wiktionary-verified |
| N4 | 881 | ガソリンスタンド | ガソリンスタンド | 加油站 | 旅行の前にガソリンスタンドで車を満タ | curated-zh | curated-teaching | reviewed |
| N4 | 791 | 意見 | いけん | 看法；异议 | 彼には自分の意見というものがない。 | kaikki-zh-trad | tatoeba-matched | wiktionary-verified |
| N4 | 1281 | 変 | へん | 改变；奇怪，怪异 | そのオレンジは後味が変だった。 | kaikki-zh-trad | tatoeba-indirect | wiktionary-verified |
| N4 | 1250 | 飛行場 | ひこうじょう | 飞机场 | バスで飛行場まで四十分ほどかかります | curated-zh | curated-teaching | reviewed |
| N3 | 1731 | 義務 | ぎむ | 人在社会应尽的职责 | 選手はすべてルールを守る義務がある。 | kaikki-zh-trad | tatoeba-matched | wiktionary-verified |
| N3 | 2534 | トン | トン | 吨 | このチョコレート工場が毎日２０トンの | kaikki-zh-trad | tatoeba-matched | wiktionary-verified |
| N3 | 1479 | 祝う | いわう | 庆祝，祝贺 | 私たちはいっしょに祝うべきだ。 | kaikki-zh-trad | tatoeba-matched | wiktionary-verified |
| N3 | 2739 | 再び | ふたたび | 再，再次 | 火山が再び活動を始めた。 | kaikki-zh-simp | tatoeba-indirect | wiktionary-verified |
| N3 | 1524 | 援助 | えんじょ | 援救帮助 | 私は喜んであなたの援助をします。 | kaikki-zh-trad | tatoeba-indirect | wiktionary-verified |
| N2 | 4256 | 鈍い | にぶい | 迟钝，笨拙；微弱，不明亮 | 寝不足のせいで頭の回転が鈍く、簡単な | curated-zh | curated-teaching | reviewed |
| N2 | 3765 | 消毒 | しょうどく | 消毒，杀菌 | 調理を始める前には、石けんで手を洗い | curated-zh | curated-teaching | reviewed |
| N2 | 4616 | 巡る | めぐる | 巡游，走访；围绕（某议题） | 春の連休を利用して、京都の歴史ある寺 | curated-zh | curated-teaching | reviewed |
| N2 | 4457 | プラスチック | プラスチック | 塑料，塑胶；塑料制品 | この椅子はプラスチックからできている | kaikki-zh-simp | tatoeba-direct | wiktionary-verified |
| N2 | 3951 | 揃う | そろう | 到齐，齐全；一致 | 必要な書類がすべて揃ったら、来週中に | curated-zh | curated-teaching | reviewed |
| N1 | 7524 | 乱す | みだす | 打乱，扰乱，破坏（秩序、节奏等） | 一人の独断専行が組織全体の規律を乱し | curated-zh | curated-teaching | reviewed |
| N1 | 5509 | 禁じる | きんじる | 禁止，不许，不准 | 彼女は喫煙を禁じられた。 | kaikki-zh-trad | tatoeba-indirect | wiktionary-verified |
| N1 | 7518 | ミスプリント | ミスプリント | 误印，错印，排印错误 | 発送直前の検品でパンフレットにミスプ | curated-zh | curated-teaching | reviewed |
| N1 | 6313 | セクション | セクション | 部门，科室；章节，段落 | 部署を再編したことで、開発と品質管理 | curated-zh | curated-teaching | reviewed |
| N1 | 6495 | 脱する | だっする | 脱离，摆脱 | 一時は重篤な容態だったが、懸命な治療 | curated-zh | curated-teaching | reviewed |
