# 自部署 VocabPass 云同步

想在自己的设备间同步进度，可以直接[使用官方服务](../README.md#多端同步)。如果名额已满，或希望自己管理数据、容量和保留期限，可以用 Cloudflare Pages、D1 和 Turnstile 搭建独立服务。

部署完成后，直接打开自己的站点，或在「设置 → 多端同步 → 高级 → 自定义同步地址」填写 `https://你的域名/api/sync`。建议先导出本机备份，再为新服务生成独立同步码。其他设备使用相同的服务地址和同步码。

## 1. 创建站点和数据库

准备 [Cloudflare 账户](https://dash.cloudflare.com/)、Node.js 24 和 Python 3。将示例中的 `my-vocab-pass` 换成自己的项目名。

```sh
git clone https://github.com/Jeoitim/vocab-pass.git
cd vocab-pass
npx wrangler@4 login
npx wrangler@4 pages project create my-vocab-pass --production-branch main
npx wrangler@4 d1 create vocab-pass-db
```

复制 [wrangler.toml.example](../wrangler.toml.example) 为项目根目录下的 `wrangler.toml`。填写 Pages 项目名 `name` 和上一步返回的 `database_id`，保留绑定名 `DB`。

## 2. 配置验证和名额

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

公开服务建议保持 Turnstile 开启。使用自定义域名时，可为 `/api/` 配置 [Cloudflare 边缘限流](https://developers.cloudflare.com/waf/rate-limiting-rules/)，初始可设为每个 IP 每 10 秒 60 次请求。

## 3. 初始化数据库并发布

```sh
npx wrangler@4 d1 migrations apply DB --remote
python3 build_single.py
npx wrangler@4 pages deploy dist/site --project-name my-vocab-pass --branch main
```

打开站点的「设置 → 多端同步」，检查名额显示，生成同步码并完成首次验证。在第二台设备输入同一码，确认进度能同步。

## 4. 可选的自动回收

复制 [清理任务配置](../cleanup-worker/wrangler.toml) 为同目录下的 `wrangler.local.toml`。绑定与 Pages **相同的 D1 数据库**，并保持 `SYNC_RETENTION_DAYS` 和 `ACCESS_TOUCH_INTERVAL_HOURS` 两处一致。

```sh
npx wrangler@4 deploy --config cleanup-worker/wrangler.local.toml
```

任务每天运行一次，默认只统计。确认日志中的候选数量符合预期后，才将 `CLEANUP_DRY_RUN` 改为 `"false"` 并重新发布清理任务。默认额外预留 24 小时，避免因访问时间记录间隔而提前删除。
