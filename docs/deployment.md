# 部署与日常运维

推荐使用 Docker Compose v2.24+ 与 Linux 容器。默认示例在本机回环地址提供 UI 和 API。数据库不映射宿主端口。工作区数据保存在命名卷中。

## 本机演示

```sh
docker compose up -d --build --wait
docker compose ps
```

访问 [127.0.0.1:8787](http://127.0.0.1:8787)。演示环境自动登录管理员，所有能访问它的人都有同样权限。请勿配置公网转发。执行 `docker compose down` 可停止服务，保留数据与数据库凭据卷。不要删除这些卷。若使用非默认端口，请同步设置 `BB_PORT` 和 `BB_PUBLIC_URL`。

## 自托管

请为自托管使用独立的 Compose 项目名与全新数据卷。以下示例先在本机验收，部署到远程前使用独立网络、反向代理和 TLS。将 `.env.example` 中所需配置写入仅管理员可读的 `.env`。也可由部署平台向服务提供环境变量。

```ini
COMPOSE_PROJECT_NAME=blackbox-team
BB_MODE=self-hosted
BB_PORT=8788
BB_PUBLIC_URL=http://127.0.0.1:8788
BB_STEP_DELAY_MS=0
```

```sh
docker compose up -d --build --wait
docker compose exec -T api python -m blackbox bootstrap team --name "Example" --example-orders
```

最后一条命令仅执行一次，输出首个管理员令牌，90 天到期。请直接存入密码管理器，避免打印到共享终端、聊天、CI 或日志中。正式工作区省略 `--example-orders`。浏览器控制台使用令牌登录时仅在内存中保存。SDK 与 CLI 从 `BB_TOKEN` 读取凭据。实际接入步骤见[接口指南](integrations.md)。

数据库密码首次启动时随机生成。owner 凭据卷仅挂载到初始化与数据库相关容器，API 与 worker 使用单独的运行凭据，默认进程 UID 为 10001。事件表和退款账本的日常账号只有读取和新增权限。租户过滤由应用和复合外键实现，当前未部署 PostgreSQL RLS。高隔离需求请使用独立实例和密钥。应用层哈希链不防范拥有数据库管理权限的攻击者整体重算历史。生产前应配置独立的只追加备份和定期外部锚定。

## 身份与权限

| 能力 | 观察员 | 操作员 | 审批人 | 管理员 |
| --- | --- | --- | --- | --- |
| 查看工作区、回放、核对审计 | ✓ | ✓ | ✓ | ✓ |
| 发起、取消、复测、运行本地评估 | | ✓ | | ✓ |
| 审批他人任务、重新核对回执 | | | ✓ | ✓ |
| 修改策略、签发与撤销令牌、运行远程评估 | | | | ✓ |

操作员令牌可绑定一个 Agent。绑定后仅可查询自己的任务与事件，不能访问整租户审批、审计工作台、评估或策略。建议单个服务使用独立主体，不要共享身份。审批人与提交人必须不同。在写入前，worker 再次核对执行人与审批人的凭据、角色和主体。撤销、有效期届满、审批人退出 SSO 会话或角色不匹配都会阻止尚未派发的写入。迁移到 `0004` 之前已经批准而尚未执行的自托管任务没有绑定审批凭据，会被阻止，需核对记录后重新提交。核对已经派发的操作不受暂停影响。

### OIDC

使用 [OpenID Connect 授权码流程](https://openid.net/specs/openid-connect-core-1_0.html)，采用 PKCE S256、state、nonce 以及签名与受众校验。仅支持 HTTPS、一个签发者和一个目标租户。身份提供方必须支持 client_secret_basic，返回包含 `groups` 列表的 RS256 或 ES256 ID Token。把 `BB_PUBLIC_URL/auth/callback` 注册为精确回调。映射必须唯一匹配一个角色。会话寿命不超过 ID Token 有效期与 `BB_SESSION_TTL` 中的较短者。应用登出会撤销本地会话。外部身份源移除用户后，既有会话在本地到期前可能继续有效。

## 维护

- `/livez` 表示 API 进程在线，`/readyz` 检查数据库访问，worker 独立写入心跳。控制台展示最近心跳时间。
- 为 `BB_METRICS_TOKEN` 提供独立随机值，使用 Bearer 认证抓取 `/metrics`。建议监测 worker 为零、队列延迟持续增加、待核对任务和死信数。指标是数据库视图，多个 API 副本不得直接相加。
- 临时扩容可以执行 `docker compose up -d --scale worker=3 --wait`。多 worker 只建议用于 PostgreSQL。所有 worker 必须共享同一配置。
- 发布前先备份，在验证环境演练迁移。Compose 的 migrate 服务执行 `alembic upgrade head`、最小权限授予与按需演示初始化。不要并行运行多个迁移器。
- 网关前置代理需要保留 Host 和 Origin。对事件流关闭响应缓冲，读取超时大于心跳间隔。网关限制 API 并发与请求速率，禁止公开访问监控和内部服务。
- 外部模型、业务系统、Webhook 各用独立最小权限密钥。不要在工作区中存放真实客户敏感信息。请求原因只做基础规则清洗，不能视为完整 DLP。

### 备份

在有权限的私有目录中保存加密备份。定期演练恢复，明确保留期和恢复点目标。

```sh
umask 077
docker compose exec -T database pg_dump -U blackbox_owner -d blackbox -Fc --no-owner --no-acl > blackbox.dump
docker compose exec -T database pg_restore --list < blackbox.dump
```

将备份恢复到**全新的空数据库**，先隔离外部网络并暂停 worker。使用 `pg_restore --exit-on-error --no-owner --no-acl`，完成后重复 migrate 以授予应用角色权限。核对迁移版本、事件数量、账本及独立保存的摘要。对备份之后可能已发往业务系统的操作，先在隔离环境按操作 ID 与业务系统对账。未完成核对前不要启动写入。单份 SQL 备份不包含外部密钥、SSO 配置或密钥卷。

## 可复现实验

以下命令会停止并重新启动**指定验收项目**的 worker 和 API。请只在隔离项目执行。需要 uv 和 Docker。

```sh
export COMPOSE_PROJECT_NAME=blackbox-verification BB_MODE=demo BB_PORT=18880
export BB_PUBLIC_URL=http://127.0.0.1:18880 BB_STEP_DELAY_MS=160 BB_TICK_MS=70 BB_LEASE_MS=3500
docker compose up -d --build --wait
uv run python scripts/smoke.py --url "$BB_PUBLIC_URL"
uv run python scripts/compose_drill.py
BB_STEP_DELAY_MS=0 BB_LEASE_MS=60000 docker compose up -d --no-deps --scale worker=3 --wait worker
uv run python scripts/load_check.py --url "$BB_PUBLIC_URL" --runs 100 --parallel 12
docker compose down
```

短租约仅用于本地故障实验，外部网络服务保持默认的长租约。验收脚本包含两个退出点，分别在工作流领取后与账本提交后。负载脚本仅使用沙箱，请求总量包含 20% 的重复键。
