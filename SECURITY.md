# Security · 安全边界与部署检查

## Report a concern privately

Use an established private channel with the repository owner. Include the revision, deployment mode, expected behavior and a reproduction with synthetic data. Do not put secrets, tokens, unredacted logs or customer records in a public issue. A maintainer will never need an original private key or a copy of a business database to receive a report.

## Before connecting a business system

- Keep the unauthenticated demo on loopback. Use a separate self-hosted deployment with TLS, scoped credentials or OIDC and independent submitter and reviewer identities.
- Restrict business access and network egress to registered destinations. Make the gateway the sole path for writes. Validate provider-side version checks, stable operation IDs, deduplication and independent receipt lookup. Reconcile uncertain outcomes before any further write.
- Treat workers, database administrators and identity providers as trusted infrastructure. Protect backups and audit exports as sensitive data. Retain audit checkpoints and signing trust policies independently of the deployment.
- Sandbox branches run over captured observations. They do not provide isolation for arbitrary untrusted programs. Remote model evaluations require explicit configuration and may transmit data and incur costs.
- Verify role separation, revocation, tenant boundaries, logging, restore and network controls in your own environment. The included fixtures and failure tests cover only the documented scenarios.

## 部署适用范围

Agent Blackbox 适用于受控环境的功能与可靠性验收。部署前需要结合企业实际身份、网络、数据与支付流程完成独立评审。本文说明仓库代码能够验证的范围。

## 受信任组件

| 边界 | 实施方式 | 剩余条件 |
| --- | --- | --- |
| 用户与机器 | OIDC 或高熵令牌、工作区角色、可选单 Agent 绑定、审批主体分离 | 身份发放方与工作区管理员负责确保主体独立，避免同一人控制两套凭据 |
| 模型与工具 | 固定目标、结构化意图、有限工具、模型提议严格比对 | 业务网关需要是唯一写入途径，禁止在模型侧另配同等写权限 |
| 数据库 | 复合外键、应用校验、Compose API 行策略、角色隔离、运行角色不能修改历史事件 | 部署管理员能修改数据库，API 能设置租户上下文，跨租户 worker 是受信任的基础设施 |
| 审批与执行 | 绑定请求、订单快照、提议、策略版本、操作 ID 与执行目标的摘要，写入前复核权限 | 已派发的操作可能在撤权后完成。外部系统需对版本和幂等 ID 进行原子校验 |
| 沙箱 | 复制历史输入与快照、本地规划器、纯函数余额模拟、禁止业务写入和回调 | 属于应用内逻辑隔离，不能用于执行不可信代码。远程模型评估另行授权且可能计费 |
| 审计链 | 每个工作区逐条串接 SHA-256，可重算序号、事件内容和链头 | 独立持久化外部锚点才能发现数据库管理员整体重写历史。日志和备份需要单独的加密与保留策略 |

## 上线前核对

1. 使用独立的 `BB_MODE=self-hosted` 部署。关闭匿名访问。禁止把自动登录的演示服务转发到公网。把反向代理、TLS、来源校验与限流纳入验收。
2. 将外部服务密钥与 OIDC 密钥分开保管。仅授权固定目标与必需操作，限制网络出口。自托管请使用受控凭据注入方案，限制 Docker 管理权限。定期轮换密钥并验证旧凭据失效。
3. 用两个工作区与独立提交人、审批人测试越权和撤销。在业务沙箱测试重复提交、过期审批、订单版本变更、请求超时、回执延迟和无法确认的派发结果。
4. 明确哪些数据可写入事件、共享给模型或发送至 Webhook。文本清洗只能覆盖部分格式，不能替代敏感数据分类和企业 DLP。不要提交真实支付卡号或认证秘密。
5. 验证备份恢复、[由独立审核人签署的审计摘要](docs/audit.md)和恢复后的业务对账。将可信公钥、撤销清单和最新已知摘要保存在独立权限域。监控 worker 心跳、队列延迟、死信与待核对任务。保留回滚方案与值班联系人。

## 报告问题

请通过已有的私有联络渠道联系仓库所有者。说明受影响版本、使用模式、复现所需的模拟数据和预期行为。请移除令牌、客户身份、外部系统凭据和真实工单。涉及敏感信息时不要在公开渠道讨论。仓库不会要求提供原始密钥或未脱敏的业务库。

[离线包](docs/deployment.md#离线交付)包含完整的已提交源文件和运行镜像。只向获准读取代码及镜像的接收方交付。运行校验器和加载 Docker 归档之前，先独立确认包的来源与外部摘要。不要将任意提交者提供的构建产物直接导入共享 Docker 守护进程。

相关材料见 [部署手册](docs/deployment.md)、[外部系统契约](docs/integrations.md) 和 [验收记录](docs/verification.md)。
