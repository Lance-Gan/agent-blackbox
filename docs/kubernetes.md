# Kubernetes 自托管

[部署清单](../deploy/kubernetes)使用 [Kustomize](https://kubernetes.io/docs/tasks/manage-kubernetes-objects/kustomization/)，分为一次性迁移 Job 和常驻服务两部分。默认运行两个 API、两个 worker、一个内部 Service。API 与 worker 的工作流状态都在 PostgreSQL 中。副本数量不等于可用性保证，数据库、存储、入口和集群本身也需要独立容灾设计。

## 先做离线检查

在仓库根目录运行。以下三条命令都不访问 Kubernetes API。

```bash
kubectl kustomize deploy/kubernetes/migrate
kubectl kustomize deploy/kubernetes/runtime
uv run --locked python scripts/check_kubernetes.py
```

## 部署前准备

1. 准备专用 namespace，例如 `blackbox`。使用符合 [Restricted 标准](https://kubernetes.io/docs/concepts/security/pod-security-standards/)的准入配置。Pod 默认 UID / GID 10001、只读根文件系统、丢弃所有 Linux capabilities，不挂载 ServiceAccount token。限制其他主体在该命名空间创建 Pod、执行 exec、端口转发及读取 Secret 的权限。能够在 API 容器中执行命令的主体可签发管理员令牌。
2. 构建同一份可追溯镜像，放入组织控制的私有仓库。两套清单中的 `agent-blackbox:0.3.1` 是本地镜像名。为两套清单使用相同的 `images` Kustomize 覆盖项，设置 `name: agent-blackbox`、`newName` 和可信 `digest: sha256:…`。配置私有拉取凭据。更新时必须改变摘要，避免复用已缓存的同名标签。
3. 预置独立的 PostgreSQL 集群与名为 `blackbox` 的数据库。迁移角色为 `blackbox_owner`，需要表及函数所有权，以及创建和调整两个固定运行角色的能力。首次使用前在一次性数据库验证权限，[角色初始化逻辑](../src/blackbox/postgres.py)会修改集群级登录角色与密码。不能与同名角色的其他项目共用集群。不支持角色管理的托管数据库需由 DBA 适配。CI 中的临时 PostgreSQL Pod 没有持久卷，不属于部署清单。
4. 设置 [runtime.env](../deploy/kubernetes/runtime/runtime.env) 中的 `BB_PUBLIC_URL` 为实际 HTTPS 来源，不带路径和尾部斜杠。OIDC 的非机密信息写入 [api.env](../deploy/kubernetes/runtime/api.env)，模型与连接器的非机密地址等写入共享配置。禁止将密码、密钥或令牌写入这些文件。连接器默认为本地账本。
5. 配置可信 HTTPS 入口。后端为 `blackbox-api:8787`，保留 Host 和 Origin，关闭 SSE 响应缓冲。只向受信任网络开放，单独限制 `/metrics`。模板不创建公网负载均衡器、证书或 DNS 记录。

### 凭据

用已有 Secret 管理器在目标 namespace 注入下表对象。每个数据库 Secret 都包含 `url` 和 `password` 两个键。`url` 不含密码。`password` 使用各自独立的随机秘密，建议各 32 字节随机数再编码为十六进制。owner 密码应与 DBA 创建时的密码一致。迁移会把两个应用角色的密码设置为指定值。

| Secret 名称 | 使用方 | 值 |
| --- | --- | --- |
| `blackbox-owner` | 仅迁移 | `postgresql+psycopg://blackbox_owner@db.example.invalid:5432/blackbox?sslmode=verify-full&sslrootcert=system` |
| `blackbox-runtime` | 迁移和 API | 同上，用户名改为 `blackbox_app` |
| `blackbox-worker` | 迁移和 worker | 同上，用户名改为 `blackbox_worker` |
| `blackbox-api-auth` | 仅 API，按需 | `oidc-client-secret`、`metrics-token` |
| `blackbox-worker-auth` | 仅 worker，按需 | `connector-token`、`model-key`、`webhook-secret` |

以上连接串假设数据库证书由镜像信任的根 CA 签发、主机名与证书匹配。使用私有 CA 时为三个工作负载额外挂载只读 CA 文件，并将 `sslrootcert` 指向该文件。参阅 [libpq 的 TLS 验证参数](https://www.postgresql.org/docs/18/libpq-ssl.html)。数据库密码只挂载必要的键，读入时去除首尾空白。Secret 更新后进程不会自动重读密码或环境变量，轮换需协调迁移和两个服务滚动更新。

### 网络

[迁移策略](../deploy/kubernetes/migrate/network.yaml)与[运行策略](../deploy/kubernetes/runtime/network.yaml)默认仅允许向 kube-system 的 kube-dns 发起 TCP / UDP 53 查询、向同一命名空间中标记为 `app=blackbox-postgres` 的 Pod 访问 TCP 5432。仅允许来自 `ingress-nginx` 命名空间、标记 `app.kubernetes.io/component=controller` 的入口代理访问 API。请在部署前按目标 DNS、PostgreSQL、反向代理和监控的实际位置收窄或替换规则。

接入外部数据库、SSO、模型、商户或 Webhook 时，需要为具体调用方配置相应出站路径。推荐使用可验证目标地址的出口网关。标准 [NetworkPolicy](https://kubernetes.io/docs/concepts/services-networking/network-policies/) 依赖集群网络插件实施，策略允许集合会叠加。必须在目标环境同时测试允许与拒绝的连接。CI 的临时集群只验证对象被接受、依赖能连通，不证明目标集群已经隔离。

## 首次安装

先复核 `kubectl config current-context` 和目标 namespace。以下命令假设已在独立部署副本中按以上要求改好镜像和网络，使用 kubectl 当前上下文。使用覆盖目录时把 `-k` 后的路径换为对应的 overlay。

```bash
kubectl -n blackbox apply --dry-run=server -k deploy/kubernetes/migrate
kubectl -n blackbox apply -k deploy/kubernetes/migrate
kubectl -n blackbox wait --for=condition=complete job/blackbox-migrate --timeout=610s
```

只有迁移成功后才继续。对失败的 Job 先调查并恢复数据库状态。禁止并行启动迁移或在迁移失败后继续上线。

```bash
kubectl -n blackbox apply --dry-run=server -k deploy/kubernetes/runtime
kubectl -n blackbox apply -k deploy/kubernetes/runtime
kubectl -n blackbox rollout status deployment/blackbox-api
kubectl -n blackbox rollout status deployment/blackbox-worker
```

工作区由运维人员在受控终端创建，下面的命令将输出一次性可见的管理员令牌。仅在安全终端执行，不要把值写入工单、CI 日志或 Git。样例订单仅适合隔离验收。

```bash
kubectl -n blackbox exec deploy/blackbox-api -- python -m blackbox bootstrap team --name 'Operations'
```

## 验收、升级与回退

- API 的[启动和存活探针](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/)检查 `/livez`，就绪探针检查 `/readyz` 和数据库。worker 独立在 `/tmp` 记录成功心跳。核对受保护的 `/metrics`，先用测试租户执行沙箱任务，再验收审批流。
- 使用 `kubectl -n blackbox scale deployment/blackbox-worker --replicas=3` 可临时扩容。长期容量调整请修改声明式配置，同时测算 PostgreSQL 连接预算和外部商户限额。滚动更新允许额外一个副本，两个服务各有一个最小可用副本的中断预算。
- 每次发布前备份并在隔离环境执行恢复演练。核实旧新版本的数据兼容性，对于不兼容迁移先暂停提交并停掉旧运行服务。保留上一轮 Job 日志与备份后，使用新的 Job 名称或清理已结束的迁移 Job 再运行。重复 apply 已完成的同名 Job 不会重新执行迁移。
- 仅在数据库向后兼容时回滚应用摘要。否则使用经演练的数据库恢复流程，并逐项核对备份之后可能已派发的外部操作。未决退款禁止自动重新出款。

[集群验收脚本](../scripts/kind_check.py)仅在 GitHub 托管 Linux runner 上运行，使用[固定版本的 kind](https://github.com/kubernetes-sigs/kind/releases/tag/v0.33.0)与私有临时 kubeconfig。脚本在审批期间将 worker 从 2 扩至 3，滚动重启两个 Deployment，使用相同幂等键重新提交，核对同一份审批指纹、单条网关执行事件和数据库中的唯一一笔 ¥5,000 账目，最后删除该临时集群。
