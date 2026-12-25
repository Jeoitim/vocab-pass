# VocabPass 云同步部署和运维

纯本地使用只需打开构建后的 `dist/VocabPass.html`。在线版与安装到主屏幕的版本共用 Pages 站点。已有的安装清单不提供离线缓存，完全断网启动可用单文件版。同步和坚果云备份均需联网。

## 先在本地验证

需要 Node.js 24、Python 3 和 Wrangler 4。从仓库根目录执行。下文的远程命令仅供有权限的部署者在确认目标、备份和变更窗口后使用。

```sh
npm ci
npm test
cp wrangler.toml.example wrangler.toml   # 已有配置时手工合并，保留原绑定
npx wrangler@4 d1 migrations apply DB --local
npx wrangler@4 d1 migrations apply DB --local
npx wrangler@4 pages dev --port 8790
```

以本机专用随机值在未跟踪的 `.dev.vars` 中设置 `SYNC_IP_SECRET`。本地可使用 Turnstile 测试密钥，或仅在本地加 `--binding TURNSTILE_ENABLED=false`。缺少创建密钥时已有记录仍能同步。第二次迁移应提示没有待执行项。在设置中验证首次申请、第二设备配对、冲突、删除及另一设备暂停。检查 `/api/sync?capacity` 只返回汇总和公开配置。用独立测试数据验证清理，禁止把测试或预览项目指向生产库。

## 官方与自部署

1. 使用现有 Pages 项目或创建自己的项目。Git 构建命令用 `python3 build_single.py`，输出 `dist/site`，项目根目录保留 `functions/` 和 `lib/`。也可以在仓库根目录用 Wrangler 上传。仅发布静态 HTML 不会安装 Functions。保留构建产物中的 `_routes.json`，让静态资源绕过 Functions。安装清单、图标和 `/verify` 都应可访问。
2. 官方升级沿用原 D1。仅全新自部署且尚无数据库时执行 `npx wrangler@4 d1 create vocab-pass-db`。在本地 `wrangler.toml` 设置实际 Pages 名称、数据库名和 ID，绑定变量保持 `DB`。Pages 控制台部署时配置同名的生产绑定和下表变量。选择一处维护生产配置，使用 Wrangler 时以配置文件为准。预览部署使用独立测试绑定或不绑定，检查旧的预览网址也无法写入生产。
3. 在 Turnstile 控制台创建 Managed 小组件，仅允许实际服务域名。将公开 site key 放入 `TURNSTILE_SITE_KEY`。在 Pages 的生产环境中添加加密 Secret `TURNSTILE_SECRET` 以及独立、稳定、随机的 `SYNC_IP_SECRET`（例如用密码管理器生成 32 随机字节）。也可交互执行下面的命令。不要将值放入仓库、构建输出、URL 或日志。IP 密钥轮换会重置近一小时的来源识别。
4. 在自己的代理域名上配置下述 WAF 规则。确认 `pages.dev` 和其他域名的入口策略，按需在 Pages 侧重定向或限制别名。WAF 配在自有区域，无法覆盖区域外的直连地址。官方生产保持验证开启。
5. 先迁移，再部署 Pages。升级窗口暂停旧版新建或临时拦截同步 PUT，避免旧版仍可绕过限额。不要让两个不同策略的写入服务长期共用一个库。恢复流量前确认 GET、304、已有记录更新、新建验证、无凭证更新缺失记录返回 404。配置修改后重新发布相应服务，等待旧请求排空，再核对容量接口。
6. 单独部署清理 Worker，默认仅统计。真实删除需运维人员另行启用。调整保留期限时同时更新站点告知和下表对应配置。

```sh
npx wrangler@4 pages secret put TURNSTILE_SECRET --project-name <Pages项目名>
npx wrangler@4 pages secret put SYNC_IP_SECRET --project-name <Pages项目名>
```

### 迁移与发布

先核对账户、项目、D1 ID 和当前表结构。导出包含敏感数据，存至仓库以外受限且加密的备份位置，验证可恢复性。备份也须有到期策略。以下示例假设已安全设置 `BACKUP_PATH`。

```sh
npx wrangler@4 d1 export DB --remote --output="$BACKUP_PATH"
npx wrangler@4 d1 migrations list DB --remote
npx wrangler@4 d1 migrations apply DB --remote
npx wrangler@4 d1 execute DB --remote --command="SELECT count(*) AS used, count(last_accessed_at) AS initialized FROM progress"
python3 build_single.py
npx wrangler@4 pages deploy dist/site --project-name <Pages项目名> --branch main
```

分支名要与设置的生产分支一致。使用 Git 自动部署时用受控发布替代最后一条命令。新库和旧库走同一迁移链。0001 兼容原 `schema.sql` 和旧函数创建的表，0002 原位添加毫秒字段、索引和短期事件表。既有记录从迁移时刻向上取整到下一秒开始完整宽限，保留原版本、学习数据和修改时间。迁移前后总数应相等，初始化数应等于总数。由 `d1_migrations` 记录应用状态，仅使用 migrations apply，不重复直接执行 ALTER。若发现人工添加过同名列或索引，先对照迁移历史修复差异。空访问时间永不进入清理，下一次访问会补齐。

### 配置

| 变量 | 默认 | 位置与效果 |
|---|---:|---|
| MAX_SYNC_RECORDS | 300 | Pages，正整数。仅限制新建，调低不删除，调高随新版发布生效 |
| MAX_PAYLOAD_BYTES | 524288 | Pages，实际存储 UTF-8 字节。最高 1900000，须给 D1 的 2 MB 行上限留余量 |
| MAX_CREATIONS_PER_HOUR | 5 | Pages，每个来源滚动一小时的成功创建次数 |
| API_BURST_LIMIT | 60 | Pages，单实例每个来源 10 秒请求数，覆盖全部 API |
| TURNSTILE_ENABLED | true | Pages，只有字符串 `false` 明确关闭，自用私有部署可选。关闭后仍需 IP 密钥 |
| SYNC_ORIGIN | * | Pages，限制浏览器可读来源时填精确 Origin。保留 * 支持 file 和跨域客户端，不带 Cookie |
| SYNC_RETENTION_DAYS | 365 | Pages 对外显示，Worker 执行，须同步调整 |
| ACCESS_TOUCH_INTERVAL_HOURS | 24 | Pages 写入节流与 Worker 安全余量，1 到 168 小时 |
| CLEANUP_BATCH_SIZE | 100 | Worker，每批 1 到 500 |
| CLEANUP_MAX_BATCHES | 3 | Worker，每次 1 到 10 批 |
| CLEANUP_DRY_RUN | true | Worker，仅显式字符串 `false` 允许实际删除 |

数字必须是合法正整数。修改节流间隔时，先将清理端的余量设为新旧两者较大值，再改 Pages。缩短时须留足原间隔覆盖既有访问误差，最稳妥是保留较大余量一个完整保留期。不要把 Worker 安全余量配得比 Pages 小。降低保留期前先停用真实删除，通知用户并重新核对统计。两套配置可在同一发布流程维护。

### 清理 Worker

复制 `cleanup-worker/wrangler.toml` 到同目录未跟踪的 `wrangler.local.toml`，填入与 Pages **同一个** D1 的名称和 ID。无需新数据库。只有 scheduled 处理器，无公开路由，禁用 workers.dev 和预览 URL，每天 UTC 03:17 执行一次。

```sh
npx wrangler@4 deploy --dry-run -c cleanup-worker/wrangler.local.toml
# 部署者确认绑定后，发布只统计的定时任务
npx wrangler@4 deploy -c cleanup-worker/wrangler.local.toml
```

CLI 的 `--dry-run` 仅检查打包。运行时的 `CLEANUP_DRY_RUN=true` 只统计本轮最多可删条数，不删除任何数据。先观察定时日志和调用指标。确认有备份、时间戳合理且获得删除授权后，才可将其设为 `"false"` 并重新部署。恢复为 `"true"` 后重新部署即可停删。Cron 变更可能需要传播时间。

GET 和 304 先判断距离上次访问是否已满 24 小时，再用带相同条件的 UPDATE 防止并发重复刷新。成功 PUT 同时按最大值更新访问时间。按 `last_accessed_at < now - 保留期 - 节流间隔` 才能删除。默认记录的访问时间须早于 366 天前，再加每日调度和可能的积压。按访问索引取最早的一批 rowid，在同一 DELETE 内复查过期条件。更新先提交就会受到保护，删除先提交则后来的普通 PUT 收到 404。每次默认至多回收 300 条，失败后下次继续，日志只含汇总、耗时或固定错误。删除立即腾出逻辑名额，物理页可能留待复用。

### 边缘限流与客户端

在代理域名的 Security → WAF → Rate limiting rules 创建免费规则，表达式 `starts_with(http.request.uri.path, "/api/")`，按来源 IP，初值 60 次 / 10 秒，动作 Block 10 秒。共享区域有其他 API 时应改用精确路径集合并检查路径规范化。根据校园网和公共出口实际误伤调整。免费套餐只有一条规则、10 秒窗口，不支持按响应码统计成功创建。Workers Rate Limiting binding 为分地点近似计数，Pages 支持的绑定也有限，未将它作为硬约束。

WAF 有机会在进入 Functions 前拦截。应用中间件另用最多 2048 项的热实例短时保护，换实例、换 IP 或逐出后可绕过，已进入的请求仍计费。此层返回 429 和 Retry-After，WAF 自身的响应头由平台决定。/api/bing 保留上游和浏览器缓存，/api/dav 限定 HTTPS 坚果云、禁止跟随重定向、限制目录深度和 2 MiB 流式上传。跨域预检和所有 API 共用请求额度。无需求时可在边缘封锁可选代理。

设置中可填可信的 HTTPS 根网址或完整 `/api/sync`，本机调试可用 localhost 或 127.0.0.1。验证窗口使用该服务根路径 `/verify`，允许弹窗，并确保浏览器没有切断 opener。配对链接指向相同站点根页面，定制路径部署请手工输入同步码和地址。本地文件模式会用所选服务的 `/api/dav` 做手动备份代理。请只使用可信站点。CORS 不是身份验证，浏览器可能限制本地文件存储或网络访问。

首次申请需点击确认。线上验证窗口只接收公开站点键、来源和绑定摘要，返回时校验窗口、Origin 和绑定。Siteverify 在服务器核验 success、hostname、action 和 cdata（`SHA-256("create:" + uid)`）。有效期约 5 分钟。验证服务故障、过期和错误都拒绝新建，不影响已有记录。页面打开设置或申请时查询容量，客户端缓存 30 秒供展示。服务器独立决定能否新建。

## 数据一致性与协议

- 英语凭证为 `SHA-256("vocabpass:v1:" + trim(key))`，其他语言使用 `vocabpass:v1:<lang>:<key>`。每条语言记录独占名额。新码用浏览器安全随机数，24 个独立的 32 进制字符，约 120 位。原码仍可用。弱口令可被猜中，泄露的读写摘要本身即可读写。不要收集请求头、正文、配对链接或完整错误。此协议没有端到端加密。
- `GET /api/sync` 通过 X-Sync-Uid 查找，单次 SQL 用 CASE 判断版本，只在变化时从 D1 返回完整 payload。304 仍有请求和读成本。普通 PUT 以 If-Match 和 UPDATE RETURNING 原子更新，仅失败后查询完整冲突快照。旧版星号仍只能覆盖现存记录。新客户端使用明确版本。409 保留本地未推标记并按 last 合并记忆状态，立即重试一次，再冲突就退避。全量导入或重置保持明确的替换语义。
- 仅带 `X-Sync-Create: 1`、`If-Match: "v0"` 的 PUT 可以申请。提交 `{payload, token}`。D1 batch 事务首先用 INSERT SELECT 同时检查 UID 不存在、最近一小时成功数和当前 COUNT(*)，成功才写入唯一凭证摘要和本次随机 nonce。随后仅匹配本次 nonce 才插入进度，任一 SQL 失败则回滚。选择此方案便于直接绑定当前配置，省去触发器常量、配置表及计数器对账。所有写入必须走这条路径，直接 SQL 和旧部署可绕过服务策略。失败后查询只用于分类。删除进度不会抹掉成功事件。
- 来源只用 Cloudflare 的 CF-Connecting-IP，经独立密钥 HMAC 后存储。不要在允许伪造该头的代理后直接使用。事件无 UID 或学习内容，使用时间索引在每次申请时最多移除 10 条满一小时的事件，真实清理每次另移除至多一个任务上限。停用清理且无人申请时旧事件可能停留更久。共享 IP 会共用 5 次，切换 IP 或地址池可绕过该维度。成功令牌摘要的唯一性还能覆盖 Turnstile 检测重放的传播延迟。
- 512 KiB 是存储上限。流式请求体另限 `2 × MAX_PAYLOAD_BYTES + 4096` 字节，容纳 JSON 引号、反斜线二次转义及验证字段。Base64 已计入 payload。先按长度快速拒绝，再边读边限，严格解码 UTF-8，检查稀疏标记、b2 长度、旧 JSON 记忆数据和 b10 定长。不能用字符数估算字节数。旧的超限数据仍可读取，重新上传需满足新约束。
- DELETE 发送同一 UID 和 `{key, lang}`，双重确认后经 HTTPS 提交原码，服务重新派生完整摘要核对，重复删除返回 204。服务端不保存原码。非标准的截短摘要无法用此方法删除。请求体限定 8192 字节。当前设备清除绑定，其他设备收到 404 后保留本机并暂停。删除无法撤销其他设备已经下载的副本。旧客户端不能新建，需要更新客户端才能重新申请。
- 404 表示无记录，409 冲突，413 过大，403 验证拒绝，429 过频，507 + SYNC_CAPACITY_FULL 满额，503 区分数据库、配置和验证服务异常。满额和验证失败不自动重试。平台本身可能返回非 JSON 错误。
- 本地双写独立于网络。保留 20 秒静默合并和结束时 1.2 秒短延迟，启动查一次，前台恢复有 60 秒冷却，恢复联网按待上传状态处理。隐藏和退出尽力推送，超过 60000 字节不使用受限的 keepalive，未确认改动留到下次。单页面忙标记、Web Locks 和 storage 事件减少并发，不支持 Web Locks 时依赖版本冲突。进度指纹排除存盘时间，防止无变化上传。连续失败最多三次尝试，按 60 秒指数递增并加 0–25% 抖动，单次退避上限 15 分钟，服务指定更长的 Retry-After 优先。多标签本地同时修改同一词或范围设置仍有最后写入覆盖风险。没有服务器端逐词历史，建议定期导出。

## 资源预算

按 Cloudflare 公开免费套餐估算，部署时请复核账户和区域权益。Pages Functions 与 Workers 共用每日 100000 请求，UTC 零点重置。静态命中不调用 Functions。D1 每日 500 万行读、10 万行写，免费单库 500 MB、账户 5 GB。HTTP 和定时任务免费 CPU 预算各为每次 10 ms，等待数据库和外部网络的时间与 JS CPU 分开计算。免费账户最多 5 个 Cron Trigger，本项目使用 1 个。

300 × 524288 = 157286400 字节（150 MiB）纯 payload。平均每份 75 KiB 时约 22 MiB，每份 246 KiB 时约 72 MiB。另算 SQLite 页、溢出页、主键、访问索引及短期事件。删除可能不立即缩小文件。容量调整要结合行大小、历史存量和剩余空间判断。

下表假设每天 300 条都活跃，按每个名额跨设备合计。P 是成功更新，G 含 304。另计每天 600 次其他请求（预检、代理等），假定每条记录再有一次 GET 触达写入。展示查询保守按每次扫描 300 行预算。每次主键查询或更新按 2 行读，触达另加 2 行读。更新或触达按表和索引合计约 2–3 行写。未计新建、冲突、重试及其他项目。极端行展示未受平台阻断的需求量。

| 场景 | 每条 G / P | 每日容量查询 | 每日 Functions | 估计每日行读 | 估计每日行写 |
|---|---:|---:|---:|---:|---:|
| 常规分段学习 | 8 / 4 | 30 | 4230 | 16800 | 3000–4500 |
| 高频多设备 | 80 / 60 | 300 | 42900 | 174600 | 36600–54900 |
| 极端连续操作 | 240 / 180 | 600 | 127200 | 432600 | 108600–162900 |

- 公式为请求 `300 × (G + P) + 展示 + 600`，行读 `600 × (G + P + 1) + 300 × 展示`，行写 `300 × (P + 1) × (2 到 3)`。SQLite COUNT(*) 可能利用较小索引或快速计数，实际以 D1 meta.rows_read、rows_written 和控制台为准。每次正常 GET 不计数写入。访问索引增加写放大，换取按过期范围扫描。满员时每天新增 300 次尝试仅容量检查按上式另预留约 9 万行读。
- 新建一次是一个 Pages 请求、一次 Siteverify 子请求和一个 D1 batch，外加必要的客户端 GET 和预检。除 COUNT 外还有主键查找、来源和时间索引、事件和进度写入。每个成功事件连同进度约 7 行写，删除事件和进度也要计索引成本。300 次成功创建约 2100 行写。清理默认每轮至多 3 次进度 DELETE 和 1 次事件 DELETE，均删满时粗估约 2100 行写，dry-run 只读至多 300 个候选。按需检查 D1 存储量、慢查询和读写指标。
- JS 热点在解析、校验、编码大 JSON 以及返回大记录。304 不传 payload，b10 校验不逐卡解包，清理用 SQL 批量执行。假设平均 1 ms CPU/次，三档需求分别约 4.23、42.9、127.2 CPU 秒/日，仅用于量级比较。平台按单次限制，无法把空闲时间分配给个别大请求。旧 JSON 在接近上限时仍可能撞到 CPU 限制。本地模拟无法测出生产 p95，正式放量前在隔离预览环境测量大包、冲突、Cron 的 CPU 和错误率。
- 仅每秒两次请求就相当于每天 172800 次，可能低于突发阈值。分布式请求、轮换地址、低速访问和共享账户的其他项目都能耗尽免费额度。建议检查 Workers Analytics 的请求量、CPU、429/5xx 和 D1 用量，优先收紧边缘规则、暂停可选代理或新申请，保留静态站点和本地导出。容量上限没有提供免费额度保证。

## 回滚与恢复

1. 先将清理改为 dry-run 并重新发布，必要时移除定时触发器，确认已停止删除。配置问题优先修正配置并发布。暂停申请可暂时令新建验证失效，已有记录的读写不依赖验证密钥。
2. Pages 可回退上一个已验证的安全版本。若只有旧版可回退，先在边缘暂停同步写入或隔离数据库绑定，旧版会自动创建且不维护访问时间。保留新增的列、索引和表。不要删表、重复运行 ALTER 或手工清除迁移历史。旧版运行期间留有空值或漏记访问的，重新上线前保守重给宽限期，并重新观察 dry-run。
3. 若怀疑误删，先停止写入、保留当前备份，核实 D1 Time Travel（免费通常保留 7 天）和迁移前导出。先在隔离副本核验受影响范围，再经授权恢复。全库回退会丢失期间更新且可能恢复用户主动删除的记录，须核对授权和删除意愿。优先让用户从本机备份主动恢复。学习记录外的日志不得含同步凭证或数据。

## 验证记录与依据

`npm test` 包括真实 SQLite 执行的事务和迁移、模拟 Siteverify、jsdom 学习与冲突合并、单文件、配对窗口和清单检查。另在本地 Wrangler 4 模拟器完成两次迁移（第二次无待应用项），将上限改为 3 并同时发送 18 个不同 UID 的申请，3 成功、15 满额，最终 3/3。清理 Worker 已用 CLI dry-run 打包。Chromium 在两个本地来源验证在线与单文件配对、刷新、删除、暂停及断网学习。环境限制直接打开 file URL，相关路径由 jsdom 模拟。未连接生产数据库，未运行真实 Turnstile、WAF 或线上 Cron。上线前另验真实域名、弹窗、安装到主屏幕、文件双击、跨域预检、边缘响应和账户指标。

参考 [Pages 计费](https://developers.cloudflare.com/pages/functions/pricing/)、[Pages 绑定](https://developers.cloudflare.com/pages/functions/bindings/)、[Workers 限制](https://developers.cloudflare.com/workers/platform/limits/)、[D1 计费](https://developers.cloudflare.com/d1/platform/pricing/)、[D1 限制](https://developers.cloudflare.com/d1/platform/limits/)、[D1 batch](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)、[D1 迁移](https://developers.cloudflare.com/d1/reference/migrations/)、[WAF 套餐](https://developers.cloudflare.com/waf/rate-limiting-rules/#availability)、[Rate Limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)、[Siteverify](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/) 和 [Cron](https://developers.cloudflare.com/workers/configuration/cron-triggers/)。
