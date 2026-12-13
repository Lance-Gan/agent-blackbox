# 部署与日常运维

[English self-hosting guide](self-hosting.md)

推荐使用 Docker Compose v2.24+ 与 Linux 容器。默认示例在本机回环地址提供 UI 和 API。数据库不映射宿主端口。工作区数据保存在命名卷中。多副本集群部署请参考 [Kubernetes 自托管](kubernetes.md)。

## 本机演示

```sh
docker compose up -d --build --wait
docker compose ps
```

访问 [127.0.0.1:8787](http://127.0.0.1:8787)。演示环境自动登录管理员，所有能访问它的人都有同样权限。请勿配置公网转发。执行 `docker compose down` 可停止服务，保留数据与数据库凭据卷。不要删除这些卷。若使用非默认端口，请同步设置 `BB_PORT` 和 `BB_PUBLIC_URL`。

## 离线交付

若目标主机不能访问包仓库，在**联网的构建机**安装 Docker、Compose、Python 3.13、uv、Git 和 Node.js 24。构建机和目标 Docker 守护进程使用相同 Linux 架构，当前脚本接受 `amd64` 或 `arm64`。两端需要 Docker API 1.48+。脚本核对每个本地镜像的操作系统和架构，发现不符时停止。打包与导入使用 Docker 的[单平台导出](https://docs.docker.com/reference/cli/docker/image/save/)和[导入](https://docs.docker.com/reference/cli/docker/image/load/)。

```sh
uv sync --locked
uv run --locked python scripts/package_offline.py --out-dir dist/offline
uv run --locked python scripts/check_offline.py dist/offline/agent-blackbox-*-linux-*.tar.gz
```

打包结束后脚本只清理本次创建的临时镜像标签。每个标签最多等待 20 秒，失败时输出待核对的标签名并继续。构建、导出和文件校验错误仍会使打包失败。独立验收脚本对临时 Compose 项目的启动、前端文件复制和回收分别设置 180、45 和 90 秒的进程超时。启动超时会尝试回收该项目并返回失败。若回收也失败，请按输出中的唯一项目名核对该批测试资源。

1. 打包脚本从 `git archive HEAD` 读取源码，构建带提交标识的应用，按摘要选取 PostgreSQL 和密钥初始化镜像，同时构建 wheel、源码包、npm 包、OpenAPI 和内嵌三段实录的[离线验收页](demo/runtime/README.md#离线验收页)。部署文件保留变量占位符，构建机的 `.env`、数据库、密钥卷和未提交改动不会进入 Git 快照。请在可信的干净检出中执行，构建前检查已跟踪的文件和构建脚本。生成的归档包含完整源代码，分发前请核对源代码和依赖项的使用许可。
2. 复现脚本要求本机当前提交与归档一致。它校验 SHA-256，解压到独立临时目录，逐字节比对重建的 `review.html`，导入并核验镜像，在随机命名项目中通过 [Compose](https://docs.docker.com/reference/cli/docker/compose/up/) 的 `--no-build --pull never` 参数启动，核对 Web 和 OpenAPI。接着运行[库存演练](demo/runtime/README.md)，离线复算两份会话实验及一份固定输入对照，再验证审批、退款回执、重试和审计。结束时仅清理该临时项目和临时卷，导入的镜像保留。测试验证本地依赖完整性，没有模拟机房网络物理断开。
3. 将一个归档放入独立目录，把外层摘要通过受信任渠道交给接收方。接收方先独立核验，再按[离线启动指南](offline-quickstart.md)导入。同一路径已经存在时打包脚本会拒绝覆盖，使用其他输出目录区分构建。校验和不能代替签名或供应链身份验证。
4. 离线包只交付程序。迁移已有工作区还要进行[备份与恢复](#备份)。若要分发可选的 Python MCP 扩展，另行准备其依赖源。

### 从私有仓库提取 Linux AMD64 验收包

此选项只适用于组织自行维护的私有副本。公开仓库的工作流不会留存这份离线镜像包。可按上文从可信提交在本机制作。

常规 push 只会运行离线构建与启动测试。需要保留可下载镜像时，在私有仓库的 [Verify Agent Blackbox](https://github.com/Lance-Gan/agent-blackbox/actions/workflows/verify.yml) 选择 `main` 分支，点击「Run workflow」并选中 `retain_offline_kit`。也可以在仓库内使用已授权的 GitHub CLI。

```sh
gh workflow run verify.yml --ref main -f retain_offline_kit=true
```

打开本次手动运行，核对提交号及四项作业的结果。在 Artifacts 内下载 `blackbox-offline-linux-amd64-<完整提交号>`。也可以将本次运行的数字 ID 和完整提交号分别写入 `RUN_ID` 与 `COMMIT` 后执行下列命令。

```sh
gh run download "$RUN_ID" --name "blackbox-offline-linux-amd64-$COMMIT" --dir "dist/$COMMIT/amd64"
cd "dist/$COMMIT/amd64"
sha256sum -c *.tar.gz.sha256
```

macOS 可改用 `shasum -a 256 -c *.tar.gz.sha256`。请将外层压缩包的 SHA-256 与可信构建记录中的 `Verified offline kit` 输出独立比对。验收产物包含源代码和运行镜像，按仓库权限管理，配置的保留期为 7 天。普通 push、PR、非主分支和公开仓库均不会执行该离线包上传步骤。仓库公开前也应检查之前生成的产物及日志的可见范围。[工作流输入文档](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#onworkflow_dispatchinputs)与[产物保留配置](https://github.com/actions/upload-artifact#retention-period)说明了相应选项。

## 自托管

请为自托管使用独立的 Compose 项目名与全新数据卷。迁移 `0005` 添加部署模式标记。初始化时会检查旧工作区，API 和 worker 在启动时检查数据库标记。不兼容的模式会导致启动失败。用另一套数据库建立演示环境，禁止把业务库重用为演示库。以下示例先在本机验收，部署到远程前使用独立网络、反向代理和 TLS。将 `.env.example` 中所需配置写入仅管理员可读的 `.env`。也可由部署平台向服务提供环境变量。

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

如启用远程模型，先分别核对[退款模型发布条件](evaluations.md#让评估结果约束远程模型)与[通用工具选择的发布检查](runtime-release.md)。两者可使用同一模型地址，各自要求独立的评估依据。凭据只由部署方配置，不在控制台切换。

### 管理员令牌轮换和恢复

具备部署操作权限的维护人员可在本机容器内为已有工作区签发另一个管理员令牌。此操作不通过 HTTP 暴露。有效期为 1 到 90 天，默认 30 天。

```sh
docker compose exec -T api python -m blackbox issue-admin team --subject ops-owner --ttl-days 30
```

命令仅输出一次令牌。请使用未被录制的私有终端，立即保存到受控凭据库。服务端只保存 SHA-256 摘要。审计事件记录签发渠道、主体、密钥 ID 与到期时间。若原管理员令牌已经过期，可以通过相同命令恢复访问。

1. 在独立浏览器会话或 SDK 中使用新令牌访问 `GET /v1/me`，确认租户、主体和管理员角色。
2. 检查原身份是否仍有待派发的任务或已审批操作，安排切换。新令牌签发后旧令牌仍可用。
3. 通过新管理员的「接入设置」或 `DELETE /v1/tokens/{key_id}` 撤销旧令牌。再次用旧令牌请求 `/v1/me` 应返回 401。平台不允许使用当前令牌撤销自身。

### 数据库与服务边界

Compose 首次启动时生成 3 个独立随机密码。API 与 worker 以 UID 10001 运行。数据库端口保持在 Compose 网络内，owner 卷仅供密钥初始化、数据库和迁移程序使用。应用容器分别挂载自己的只读密码卷。部署时请勿将整个 `.env` 挂进服务。Compose 只传递声明过的参数。

| 身份 | 数据范围与权限 |
| --- | --- |
| `blackbox_owner` | 初始化、迁移、恢复与权限配置。只供受信任的部署操作 |
| `blackbox_app` | 单次 API 事务只可见当前工作区。不能新增退款账本、修改订单退款额、写入回执或修改审批证据。持有 SSO 与监控凭据 |
| `blackbox_worker` | 跨工作区领取任务，执行业务写入。能新增账本，无法更改或删除历史账本，不能读取令牌摘要或修改策略内容。持有外部业务、模型和 Webhook 凭据 |

两个运行角色均不能 UPDATE 或 DELETE 事件。Compose 迁移器为[授权清单](../src/blackbox/postgres.py)中的 19 张租户表启用 [PostgreSQL 行级安全策略](https://www.postgresql.org/docs/18/ddl-rowsecurity.html)。API 先按高熵凭据摘要查得工作区并验证身份，业务事务把身份中的租户 ID 写入[事务级配置](https://www.postgresql.org/docs/18/functions-admin.html#FUNCTIONS-ADMIN-SET)。无上下文时看不到业务行，连接回池时配置自动清除。跨工作区的身份定位和聚合监控通过两项[限定权限的函数](https://www.postgresql.org/docs/18/sql-createfunction.html#SQL-CREATEFUNCTION-SECURITY)实现。登录临时状态和 worker 心跳属于部署层。

这层隔离用于防止遗漏查询条件和错写其他工作区。受信任的 API 进程仍可设置租户上下文，worker 需要跨工作区访问队列。RLS 无法抵御运行账号被完全控制或管理员重算审计历史。高隔离需求请使用独立实例、密钥和外部只追加审计存储。自行连接 PostgreSQL 时，单独执行 Alembic 只迁移表结构，需按部署环境配置角色与策略。SQLite 仅执行应用层过滤和外键约束。

## 身份与权限

| 能力 | 观察员 | 操作员 | 审批人 | 管理员 |
| --- | --- | --- | --- | --- |
| 查看工作区、回放、核对审计 | ✓ | ✓ | ✓ | ✓ |
| 发起、取消、复测、运行本地评估 | | ✓ | | ✓ |
| 审批他人任务、重新核对退款回执 | | | ✓ | ✓ |
| 只读核对通用会话的外部变更回执 | | ✓ | | ✓ |
| 修改策略、签发与撤销令牌、运行远程评估 | | | | ✓ |

自托管通用会话另有[运行时授权](agent-runtime.md)与默认关闭的[外部变更接口](record-changes.md)。只读和写入分别配置权限与执行器密钥。

操作员令牌可绑定一个 Agent。绑定后仅可查询自己的任务与[受限执行轨迹](api.md#机器身份的执行轨迹)，不能访问整租户审批、审计工作台、评估或策略。建议单个服务使用独立主体，不要共享身份。审批人与提交人必须不同。在写入前，worker 再次核对执行人与审批人的凭据、角色和主体。撤销、有效期届满、审批人退出 SSO 会话或角色不匹配都会阻止尚未派发的写入。迁移到 `0004` 之前已经批准而尚未执行的自托管任务没有绑定审批凭据，会被阻止，需核对记录后重新提交。核对已经派发的操作不受暂停影响。

### 每个 Agent 的权限

工作区策略的 `allowed_agents` 是准入名单。`agent_grants` 可以进一步限制其中的特定 Agent。以下是新建演示库的配置。自托管工作区默认只允许 `refund-assistant`。控制台中新加入的主体默认设为只读。

```json
{
  "auto_limit_cents": 100000,
  "hard_limit_cents": 1000000,
  "approval_ttl_seconds": 3600,
  "suspended": false,
  "allowed_agents": ["refund-assistant", "order-reader", "returns-desk"],
  "agent_grants": {
    "order-reader": {"allow_refunds": false},
    "returns-desk": {"auto_limit_cents": 20000, "hard_limit_cents": 300000}
  }
}
```

- 未单独限制的 Agent 继承工作区默认值。自动额度与硬上限分别取两层策略较低值，自动额度不会超过有效硬上限。适用金额按同一订单的累计退款计算。将自动额度设为 0 可要求每笔退款都审批。
- `order-reader` 的退款意图在读取订单和调用规划器前就会被阻止。即使提供审批也不能越过只读规则。`returns-desk` 的 ¥200.01 退款需要审批，¥3,000.01 的申请会被拦截。
- 自托管请将机器令牌绑定到指定 Agent。无绑定的操作员可选择名单中的任意 Agent。
- `PUT /v1/policy` 使用最近一次读取的 `revision` 和完整 `policy` 替换策略。已有单独授权时，旧客户端省略 `agent_grants` 会收到 409。显式传入空对象会移除全部单独限制。请先逐项确认。

### OIDC

使用 [OpenID Connect 授权码流程](https://openid.net/specs/openid-connect-core-1_0.html)，采用 PKCE S256、state、nonce 以及签名与受众校验。仅支持 HTTPS、一个签发者和一个目标租户。身份提供方必须支持 client_secret_basic，返回包含 `groups` 列表的 RS256 或 ES256 ID Token。把 `BB_PUBLIC_URL/auth/callback` 注册为精确回调。映射必须唯一匹配一个角色。会话寿命不超过 ID Token 有效期与 `BB_SESSION_TTL` 中的较短者。应用登出会撤销本地会话。外部身份源移除用户后，既有会话在本地到期前可能继续有效。身份源使用私有 CA 时，向 API 容器只读挂载 PEM 证书包，设置 `BB_OIDC_CA_FILE` 为容器内的路径。该配置独立于 worker 的 `BB_OUTBOUND_CA_FILE`。浏览器与入口网关也需要各自信任相应证书。

### 令牌与会话处置

在「接入设置 → 凭据管理」按主体 ID 或有效状态筛选。管理员可签发 1 小时、24 小时、7 天或 30 天的令牌。原始令牌仅在创建完成时显示一次。新建操作员令牌默认绑定订单名单中的第一个 Agent，也可选择已启用的通用会话 Agent。绑定依据为 Agent ID，同名主体若同时具有订单与会话授权，令牌可进入两个执行通道，各按通道策略复核。需要隔离时为两种用途配置不同的 ID。控制台的开发者示例在自托管环境默认提交只读查询。发起受限写入前，先验证凭据角色与审批条件。

选择「登录会话」可查看本工作区 SSO 会话。终止会话后，服务会拒绝用该会话认证的后续请求，已打开的控制台在事件流或下一次请求检测到失效时退出。过期或撤销不会撤回已经派发的业务操作。结束本地会话不会禁用外部账号，人员离职时应同步处理身份源、所有本地会话和独立服务令牌。

- `GET /v1/tokens` 默认只返回令牌元数据。传 `kind=session` 单独查看会话。支持 `state=active|revoked|expired`、`q` 主体搜索和 `limit`、`offset` 分页。`current` 标记当前登录凭据。
- `DELETE /v1/tokens/{id}` 撤销指定令牌或会话。不能从此入口撤销当前登录使用的凭据。浏览器会话可通过「退出」结束自身登录。管理员轮换请先用第二个身份确认新令牌可用。
- 登录主体格式为 `sso-` 加签发者与稳定主体标识摘要的前 32 位。该标识可从当前工作区信息或审计事件核对。令牌主体为签发时指定的服务名，不代表身份源的人事账号。

![自托管接入、登录会话与 Webhook 失败队列](images/settings.png)

## 维护

- `/livez` 表示 API 进程在线，`/readyz` 检查数据库访问，worker 独立写入心跳。控制台展示最近心跳时间。
- 为 `BB_METRICS_TOKEN` 提供独立随机值，使用 Bearer 认证抓取 `/metrics`。建议监测 worker 为零、队列延迟持续增加、待核对任务和死信数。指标是数据库视图，多个 API 副本不得直接相加。采集配置、14 条告警规则和处置步骤见[运行监控与告警](monitoring.md)。
- 临时扩容可以执行 `docker compose up -d --scale worker=3 --wait`。多 worker 只建议用于 PostgreSQL。所有 worker 必须共享同一配置。
- 迁移 `0008` 在投递表创建工作区事件唯一索引和按状态查找的索引。对大型历史表，请提前验证构建用时并安排维护窗口。若已有同租户同事件的重复记录，先审计来源并核对处理状态。
- 若有多个系统或操作员可申请退款，统一分配退款业务号，并在客户端升级后启用必填。[迁移 `0012`](refund-references.md#数据与迁移边界) 对旧退款不补号，存在新占号记录时禁止直接降级。
- 从 0.2.0 升级到 0.3.x 时，先阅读[版本变更、迁移与回退条件](../CHANGELOG.md#从-020-升级)。
- 发布前先备份，在验证环境演练迁移。[预算迁移](refund-budgets.md#升级验证) `0010` 会回填已有工作区的用量，需要在暂停接单和旧 worker 的维护窗口完成。Compose 的 migrate 服务执行 `alembic upgrade head`、最小权限授予与按需演示初始化。不要并行运行多个迁移器。
- 网关前置代理需要保留 Host 和 Origin。对事件流关闭响应缓冲，读取超时大于心跳间隔。网关限制 API 并发与请求速率，禁止公开访问监控和内部服务。
- 外部模型、业务系统、Webhook 各用独立最小权限密钥。不要在工作区中存放真实客户敏感信息。请求原因只做基础规则清洗，不能视为完整 DLP。

### 备份

在有权限的私有目录中保存加密备份。定期演练恢复，明确保留期和恢复点目标。

```sh
umask 077
docker compose exec -T database pg_dump -U blackbox_owner -d blackbox -Fc --no-owner --no-acl > blackbox.dump
docker compose exec -T database pg_restore --list < blackbox.dump
```

将备份恢复到**全新的空数据库**，先隔离外部网络并暂停 worker。若新集群中还没有策略引用的角色，先运行 `docker compose up -d --wait database` 和 `docker compose run --rm --no-deps migrate restore-roles`。使用 `pg_restore --exit-on-error --no-owner --no-acl` 恢复后，执行 `docker compose run --rm --no-deps migrate init`，重新建立函数及最小授权。恢复期间禁止应用账号连接。核对迁移版本、事件数量、账本及独立保存的摘要。对备份之后可能已发往业务系统的操作，先在隔离环境按操作 ID 与业务系统对账。未完成核对前不要启动写入。单份 SQL 备份不包含外部密钥、SSO 配置或密钥卷。

使用[隔离项目恢复演练](verification.md#复现实验)验证新集群的角色、工作区隔离、原回执与待审批任务。验收脚本只用于合成数据，会将测试备份短暂保存在内存中。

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

### 多人并发申请与审批

在新的终端进入仓库根目录。下面的脚本只接受指定的本机自托管验收项目。运行前确认使用默认 Compose 文件、未启用企业连接器。每轮会创建两个带示例订单的独立工作区，写入本地测试账本。请勿连接生产环境。

```sh
export COMPOSE_PROJECT_NAME=blackbox-secure-verification BB_MODE=self-hosted BB_PORT=18881
export BB_PUBLIC_URL=http://127.0.0.1:18881 BB_STEP_DELAY_MS=0 BB_TICK_MS=70 BB_LEASE_MS=60000
export BB_CONNECTOR=ledger BB_INTEGRATION_TENANT=
docker compose up -d --build --wait --scale worker=3
uv run --locked python scripts/settlement_race.py
docker compose down
```

[并发验收脚本](../scripts/settlement_race.py)通过 HTTP 走正常认证、审批和调度路径，再单独使用 PostgreSQL 连接核对每个任务对应的账本记录、金额、订单余额和版本。最后检查预算余量和事件链。

| 场景 | 预期结果 |
| --- | --- |
| 6 个不同的受限身份同时申请同一业务号的 ¥50 退款 | 仅受理一次，5 次冲突。原申请人重试取回原任务，其他受限身份无法读出该任务 |
| 接着向 3 张订单并发申请 12 笔各 ¥25 的退款，工作区共 ¥150 额度 | 4 笔成功、8 笔因工作区预算不足被拦截。含首笔共 5 条账，总额 ¥150，未决预占为零 |
| 另一工作区的两张订单各申请 ¥5,000。3 名审核人同时批准两笔，工作区额度为 ¥5,000 | 只记录 2 个审批决定，拒绝 4 次重复决定。写入前再次检查预算，只有 1 笔入账，另 1 笔被拦截 |

并发调度顺序可以变化。断言依据最终账本和审计内容，不要求某位操作员或某一笔订单总是先提交。
