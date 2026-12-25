# 自部署 VocabPass 云同步

想在自己的设备间同步进度，可以直接[使用官方服务](../README.md#多端同步)。想自己管理名额和数据，下面两种部署方式任选一种即可。

## 让 AI 助手带你部署

1. 注册或登录 [GitHub](https://github.com/signup) 和 [Cloudflare](https://dash.cloudflare.com/sign-up)。使用默认的 `pages.dev` 网址即可，无需购买域名。
2. 选一个能访问 GitHub、运行终端命令的 AI 助手（Agent），复制下方整段提示词发给它。
3. 按提示在官方页面登录、核对账号并授权。密码、验证码和密钥都不要发到聊天里。

```text
请帮我在自己的 Cloudflare 免费套餐上部署一套独立的 VocabPass。我不熟悉命令行，请直接完成你能做的操作，需要我参与时一次只告诉我下一步。

请先阅读 https://github.com/Jeoitim/vocab-pass 的 README 和 docs/cloud-sync.md，使用仓库主线源码。通过官方授权页面让我登录，远程终端可用 Wrangler 设备授权。创建资源前，请让我确认目标账号和新项目名。不要改动已有项目、使用官方数据库或开通付费服务。

请创建 Pages 站点和独立的 D1 数据库，初始化表结构，配置 Turnstile、密钥和限流，构建并发布网页。密钥只存入 Cloudflare Secrets，不要在聊天中显示或提交到仓库。定时清理如需部署，只开启统计模式。

完成后请检查站点和名额接口，把访问网址和同步地址发给我，带我用自己的设备完成首次验证和配对。若某一步权限不足，请告诉我在哪个页面点什么，以及哪些步骤还没完成。
```

部署成功后直接跳到[连接设备](#连接设备)。

## 手动部署

### 1. 创建站点和数据库

准备 [Cloudflare 账户](https://dash.cloudflare.com/)、Node.js 24 和 Python 3。将示例中的 `my-vocab-pass` 换成自己的项目名。

```sh
git clone https://github.com/Jeoitim/vocab-pass.git
cd vocab-pass
npx wrangler@4 login
npx wrangler@4 pages project create my-vocab-pass --production-branch main
npx wrangler@4 d1 create vocab-pass-db
```

复制 [wrangler.toml.example](../wrangler.toml.example) 为项目根目录下的 `wrangler.toml`。填写 Pages 项目名 `name` 和上一步返回的 `database_id`，保留绑定名 `DB`。

### 2. 配置验证和名额

在 [Cloudflare 控制台](https://dash.cloudflare.com/) 的 Turnstile 中创建 Managed 小组件，添加 Pages 分配的域名和实际使用的自定义域名。

- 把公开的 Site Key 填入 `wrangler.toml` 的 `TURNSTILE_SITE_KEY`。
- 在 Pages 项目的生产环境中添加两个加密变量。`TURNSTILE_SECRET` 使用小组件的 Secret Key，`SYNC_IP_SECRET` 使用密码管理器生成的独立随机密钥。不要把密钥提交到仓库。

在 `wrangler.toml` 中按需调整下列默认值。

| 配置 | 默认值 | 用途 |
| --- | ---: | --- |
| `MAX_SYNC_RECORDS` | 300 | 可同时保存的云端记录数 |
| `MAX_CREATIONS_PER_HOUR` | 5 | 同一公网 IP 每小时可成功申请的名额数 |
| `MAX_PAYLOAD_BYTES` | 524288 | 单条进度上限，默认 512 KiB |
| `SYNC_RETENTION_DAYS` | 365 | 不活跃记录保留天数 |

如果班级或学习小组共用校园网出口，可按预计同时申请的人数调整 `MAX_CREATIONS_PER_HOUR`。例如，20 人计划在同一节课首次申请，可将它设为 `"20"`。该值只限制新建，不改变总名额。

公开服务建议保持 Turnstile 开启。使用自定义域名时，可为 `/api/` 配置 [Cloudflare 边缘限流](https://developers.cloudflare.com/waf/rate-limiting-rules/)，初始可设为每个 IP 每 10 秒 60 次请求。

### 3. 初始化数据库并发布

```sh
npx wrangler@4 d1 migrations apply DB --remote
python3 build_single.py
npx wrangler@4 pages deploy dist/site --project-name my-vocab-pass --branch main
```

### 4. 可选的自动回收

复制 [清理任务配置](../cleanup-worker/wrangler.toml) 为同目录下的 `wrangler.local.toml`。绑定与 Pages **相同的 D1 数据库**，并保持 `SYNC_RETENTION_DAYS` 和 `ACCESS_TOUCH_INTERVAL_HOURS` 两处一致。

```sh
npx wrangler@4 deploy --config cleanup-worker/wrangler.local.toml
```

任务每天运行一次，默认只统计。确认日志中的候选数量符合预期后，才将 `CLEANUP_DRY_RUN` 改为 `"false"` 并重新发布清理任务。默认额外预留 24 小时，避免因访问时间记录间隔而提前删除。

## 连接设备

1. 先在「设置 → 数据与备份」导出本机进度。直接打开自己部署的站点，或在当前应用的「设置 → 多端同步 → 高级 → 自定义同步地址」填写 `https://你的域名/api/sync`。换到新站点时，可用「恢复进度」导入备份。
2. 检查可用名额，为自己的服务生成新同步码，点击「保存并同步」，按提示完成首次验证。
3. 在另一台设备上使用相同的服务地址和同步码，确认学习进度一致。请让每位同学使用自己的同步码，以免合并彼此的记录。
