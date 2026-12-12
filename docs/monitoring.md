# 运行监控与告警处置

## 接入

`/livez` 响应表示 API 可以处理请求，`/readyz` 同时访问数据库。队列是否有 worker 处理需单独观察。默认 `/metrics` 关闭，返回 404。向 API 注入独立的随机 `BB_METRICS_TOKEN` 后，抓取请求需要 `Authorization: Bearer …`。普通工作区管理员令牌不能用于监控。请只允许可信采集器访问该路径，避免代理记录认证头。

将[采集示例](../deploy/monitoring/prometheus.example.yml)合入内部 Prometheus，替换目标域名和 `deployment` 标签，令牌通过权限受限的 `credentials_file` 注入。示例使用 TLS 和内部反向代理。将[规则文件](../deploy/monitoring/alerts.yml)部署到相应的 `rule_files` 目录。告警通知接收方、值班轮换与升级策略由企业自己的 Alertmanager 管理，仓库没有连接通知渠道。

按 [Prometheus 配置参考](https://prometheus.io/docs/prometheus/latest/configuration/configuration/)核对采集目标和认证。示例每 15 秒抓取、每 30 秒评估。各个 API 实例读取同一部署的全局数据库视图，规则采用 `max by (deployment, job)` 聚合，不能对副本求和。每套数据库必须有唯一且稳定的 `deployment` 标签，采集作业名默认为 `blackbox`。静态目标的 `up = 0` 可检测网络和凭据故障。服务发现完全丢失某一部署时，还需要基于期望目标清单监测缺失序列。

## 指标

所有业务指标均为当前状态的 Gauge，缺失的已知状态输出 0。标签只使用固定集合中的 `status` 或 `state`。不输出工作区、用户、订单、任务、模型名称和异常消息。指标为全局聚合，跨部门可见性仍需要控制。

| 指标 | 解释 |
| --- | --- |
| `blackbox_workers` | 过去 60 秒内上报过心跳的 worker 数。滚动升级后老实例暂时计入 |
| `blackbox_due_runs` | 到期且没有有效租约、可立即领取的工作流数。审批等待单独统计 |
| `blackbox_queue_lag_seconds` | 最早可领取步骤距应执行时间的秒数，排除进行中与退避中的任务 |
| `blackbox_runs{status}` | 全部保留的任务按当前状态分组，含沙箱。未确认业务写入的状态是 `needs_reconciliation` |
| `blackbox_run_retries` | 现有任务累计的重试次数。清理历史记录后可能下降 |
| `blackbox_approval_age_seconds` | 尚未过期的待审批项中最早一项的等待时间 |
| `blackbox_overdue_approvals` | 已过期、worker 尚未清理的待审批记录数 |
| `blackbox_webhooks{state}` | 处于 pending、sending、delivered、dead 的发件箱记录数 |
| `blackbox_outbox_lag_seconds` | 已到期的待投递记录或已超出发送租约的记录中最大延迟 |
| `blackbox_evaluation_queue_lag_seconds` | 最早未启动的评估任务已等待的秒数，不含已开始的实验 |

独立运行与托管数据库角色使用同一份[聚合查询](../src/blackbox/metrics_query.py)。托管模式由迁移器安装受限函数。安装新版本后先运行对应的迁移以刷新定义。任务总量和累计重试需要扫描历史数据，大规模部署应在目标数据量下测试抓取时长和数据库开销，必要时降低抓取频率或使用汇总表。

## 告警与处置

下面的阈值是部署起点。审批年龄默认阈值适用于 1 小时审批有效期，调整有效期时请同步调整规则。所有告警使用 [Prometheus 的持续时间判断](https://prometheus.io/docs/prometheus/latest/configuration/alerting_rules/)，避免单次抖动触发通知。

| 告警 | 默认触发条件 | 优先排查 |
| --- | --- | --- |
| `BlackboxApiDown` | 所有抓取目标失败 2 分钟 | 查看目标错误、TLS、令牌轮换、`/readyz` 和数据库连通性 |
| `BlackboxWorkersMissing` | 活跃 worker 为零持续 1 分钟 | 查看进程重启、数据库连接池、心跳时间及上游超时 |
| `BlackboxQueueDelayed` | 可领取步骤延迟超过 30 秒持续 2 分钟 | 核对到期量和处理速率，检查数据库与依赖延迟，再决定扩容 |
| `BlackboxWriteUnresolved` | 有待核对写入持续 1 分钟 | 使用原操作 ID 查询商户回执，在控制台重新核对。禁止以新键发起同笔退款 |
| `BlackboxApprovalAging` | 待审年龄超过 30 分钟持续 2 分钟 | 通知独立审批人核查证据，避免在告警处理时扩大权限 |
| `BlackboxApprovalSweepDelayed` | 已过期待审项持续 2 分钟 | 检查 worker 可用性、时钟、队列与数据库锁 |
| `BlackboxWebhookDead` | 死信存在 1 分钟 | 检查接收方日志、签名与目的地址，修复后按原投递 ID 重新入队 |
| `BlackboxOutboxDelayed` | 投递过期超过 60 秒持续 2 分钟 | 检查配置中的租户绑定、出口证书、接收端超时和重试队列 |
| `BlackboxEvaluationDelayed` | 启动等待超过 5 分钟持续 2 分钟 | 查评估线程、候选版本路由、并发和模型服务配额 |

## 本地验证

运行 `make monitoring`。脚本使用固定摘要的 Prometheus 镜像。拉取后测试容器无网络、规则目录只读、临时存储使用内存挂载。它先检查配置语法，再用 [promtool 规则单元测试](https://prometheus.io/docs/prometheus/latest/configuration/unit_testing_rules/)覆盖短时抖动、多实例持续异常、单次告警和条件解除。配置语法通过不代表目标证书、令牌、网络和通知已在企业环境中可用。

运行 `uv run --locked pytest -q tests/test_telemetry.py` 可以检查过期边界、在途租约、退避、标签、积压统计和故障恢复后的归零。托管模式由 Compose 和 Kubernetes 演练验证数据库聚合权限。
