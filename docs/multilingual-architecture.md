# VocabPass 多语言架构说明

本文档概述 VocabPass 支持英语与日语 JLPT N5–N1 词库的核心架构、数据隔离边界与维护流程。

## 1. 身份与词库分层

- **持久学习项身份**：`(lang, itemId)`。每种语言维护只追加、永不回收的数字注册表：
  - 英语：`data/en/item_registry.json`（20,169 个唯一词条，跨六个词库共用同一词条进度）
  - 日语：`data/ja/item_registry.json`（7,808 个唯一学习项，键格式 `{表记}|{读音}`，如 `開く|あく` 与 `開く|ひらく` 严格分离）
- **词库清单与分片注册**：
  - `www/data.js` 提供 `window.KV_DECKS`（显式声明 `id`、`lang`、`level`、`count`、`base`、`deriv`、`dataVersion`、`capabilities`）。
  - 所有分片统一通过 `window.__VP_REGISTER_DECK__(id, payload)` 注册至 `window.KV_DECK_SHARDS[id]`，彻底消除并发加载临时槽位竞态。
- **数组下标仅用于渲染**：运行时以 `byId` / `wordById(id)` 和多值索引 `wIndex`（`lower -> itemId[]`）读写学习进度。

## 2. 本地存储与同步绝对隔离

| 范围 | 存储键（localStorage / IndexedDB） | 内容 |
| --- | --- | --- |
| 设备公共设置 | `kv.device.v3` / `device:v3` | 当前语言、主题、壁纸、字号、假名/发音偏好 |
| 英语学习状态 | `kv.state.v3.en` / `state:v3:en` | 英语词库/范围、标记、FSRS、校准、归档、会话、`rev`、`resetGen` |
| 日语学习状态 | `kv.state.v3.ja` / `state:v3:ja` | 日语词库/范围、标记、FSRS、读音/词义/用法薄弱标记、会话、`rev`、`resetGen` |
| 同步元数据 | `kv.sync.meta.v3.<endpoint>.<key>.<lang>` | 按服务地址、同步码与语言三元组隔离的 `ver`、`dirty`、待同步队列、`resetConflict` |
| 迁移状态 | `kv.migration.v3` / `migration:v3` | 旧版 v2 英语迁移回执与歧义项待确认区 |

- **云端分区**：Cloudflare D1 `progress_v3(uid, lang, ver, reset_gen, payload, updated_at)`，主键 `(uid, lang)`，`CHECK (lang IN ('en', 'ja'))`。接口 `/api/sync-v3/{lang}` 校验路径语言、载荷语言、词库归属、禁用字段、`If-Match` 与 `reset_gen` 单调递增；旧 `/api/sync` 仅兼容 v2 英语客户端并拒绝 v3 或日语载荷。
- **二进制紧凑编码**：`b16` 定长 16 字节编码支持 32 位 `itemId`、分钟级 `last`、`reps`、`lapses`、`st` 及 `mute`、`calibrated`、`weakReading`、`weakMeaning`、`weakUsage` 标志位。
  - 全量英语（20,169 词）：437,143 B（426.9 KiB）< 512 KiB
  - 全量日语（7,808 词）：169,326 B（165.4 KiB）< 512 KiB
- **备份与恢复**：JSON 与坚果云 WebDAV 均按语言分区（`vocabpass-en-v3.json` / `vocabpass-ja-v3.json`），双向严格拒绝错误语言文件导入。

## 3. 日语学习体验与多语言发音（`www/audio.js`）

- **过词交互**：短语境正面 + 独立 `[看读音]` / `[听发音]` 按钮（纯假名词自动隐藏重复读音按钮）；翻卡展示安全 `{漢字|かんじ}` 振假名、搭配、双语例句与 `[听例句]`、语言标签与日中同形异义提示框，以及可折叠的自他对照 / 构词用法 / 来源许可区。
- **FSRS 适配**：查看读音只记 `weakReading`，不误判词义遗忘；展开构词/自他/来源折叠区与听音期间自动暂停停留计时；新词首次滑过禁止直接晋升为熟悉。
- **发音回退链**：已核验真人录音（Wikimedia Commons Tofugu/WaniKani、Tatoeba）→ 已核验预生成音频 → 本地匹配语言 TTS（`localService`）→ 用户主动启用的在线语音（离线自动禁用）→ 显示假名读音与提示。严禁使用英语/中文声音冒充日语。单词强制朗读核定假名，例句强制使用 `jaRead`。

## 4. 构建与更新命令

```bash
# 拉取并校验开源日语快照（写入 gitignored data/raw/ja/）
python scripts/fetch_jp_sources.py

# 检索并核验 Wikimedia Commons CC BY-SA 4.0 真人词音
python scripts/fetch_jp_wikimedia_audio.py --max-pages 10

# 重建全部五级日语词库分片并生成质量报告
python -m scripts.jp_pipeline.build_decks --levels all
python -m scripts.jp_pipeline.generate_full_audit

# 构建部署静态目录 (dist/site) 与离线单文件版 (dist/VocabPass.html)
python build_single.py

# 仅打包英语的轻量离线版
python build_single.py --include-decks
```
