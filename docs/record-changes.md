# 外部工具变更与回执核对

适用于工单分派、状态迁移等带版本的单条记录更新。部署方提供可信的读取服务和受限写入服务。平台只能核实它们返回的协议数据。接入前需要业务方验证身份、资源范围、条件更新、持久化回执和异常时的处置流程。支付与退款继续走[专用业务接口](api.md)。

## 无账号验收

在已安装开发依赖的仓库中运行以下脚本。服务仅监听回环地址，使用临时 CA、独立业务库、真实 API、单独的执行器和 Python SDK。进程中断仅作用于脚本刚启动的子进程。

```sh
uv run --locked python scripts/action_drill.py
```

| 工单 | 发生的事情 | 必须通过的断言 |
| --- | --- | --- |
| TK-42 | 接收端已提交变更，尚未发送应答时原执行器退出。API 重启并启用两个新执行器 | 只派发一次，租约接管一次，查到结算队列和版本 4 |
| TK-43 | 读到版本 3，审核期间业务系统先更新为版本 4 | 原条件不再成立，接收端留下拒绝回执，队列保持原样 |
| TK-99 | 写入成功，前三次读取仅返回待处理 | 显示待核对，操作员发起只读复核后成功 |
| 同一组观测 | 正常回执、错误回执分别使用两个本地决策版本复测 | 四个模拟分支的结果与断言一致，业务服务收到零个新请求 |

合计三次读取、三次派发、六次回执查询。更多中断时点、同版本并发竞争、凭证撤销和篡改测试见[双数据库用例](../tests/test_runtime_actions.py)。[接收端代码](../scripts/ticket_fixture.py)仅供隔离演练使用，内部包括用于验证测试预期的断言和可控的回执延迟。

## 部署开关

默认关闭。演示模式不加载外部连接。先在独立的自托管租户部署下表配置，然后由管理员显式授权。两条通道使用不同凭证。路由由部署方固定，拒绝来自模型和 SDK 的地址、路径、请求头及任意参数。实际业务需把出站网络限制到受控服务。

| 变量 | 配置范围 | 示例或来源 |
| --- | --- | --- |
| `BB_INTEGRATION_TENANT` | API 和执行器 | 本次允许接入的自托管租户 |
| `BB_RUNTIME_TOOLS` | API 和执行器 | `jq -c '[.read]' examples/runtime/tickets.json` 的输出 |
| `BB_RUNTIME_TOOLS_URL` | API 和执行器 | 读取服务的完整 HTTPS 地址 |
| `BB_RUNTIME_TOOLS_KEY` | 仅执行器 | 只能读取记录 |
| `BB_RUNTIME_ACTIONS` | API 和执行器 | `jq -c '[.action]' examples/runtime/tickets.json` 的输出 |
| `BB_RUNTIME_ACTIONS_URL` | API 和执行器 | 变更服务的固定 HTTPS 根路径 |
| `BB_RUNTIME_ACTIONS_KEY` | 仅执行器 | 在允许的租户内变更工单和读取原操作回执 |

Compose 的受管 API 和 Kubernetes 的 API 均不需要业务密钥。Kubernetes 将写入密钥从 `blackbox-worker-auth` 中的 `runtime-actions-key` 注入执行器。单进程自托管时 API 与执行器共享进程和密钥，应限制在可信测试环境。需要进程级隔离时使用分离的受管部署。不得提交包含密钥的环境文件。

## 控制台操作

以下截图来自隔离的 OIDC 工作区。先用管理员身份在「工具中心 → Agent 授权」勾选变更工具、加入上游读取依赖，核对允许的字段和绑定指纹。切换到操作员，在「Agent 运行时」选择目标，确认预检结果后启动。审批人可通过「审批中心」进入同一会话，查看原始记录与拟写值。审批意见和决定会成为历史事件。

| [管理员授权核对](images/change-grant.png) | [操作员启动预检](images/change-plan.png) |
| --- | --- |
| [![独立审批](images/change-review.png)](images/change-review.png) | [![外部回执未确认](images/change-uncertain.png)](images/change-uncertain.png) |

[等待独立审批的完整会话](images/change-session.png) · [手机端审核](images/change-review-mobile.png) · [手机端待核对](images/change-uncertain-mobile.png) · [回执已核验](images/change-verified.png)

「运行洞察 → 业务会话」优先展示待核对变更。操作员可复制操作 ID 与请求摘要，也可在 Time Machine 从待核对事件进入 Simulation Lab，选择「模拟回执不一致」验证异常处置。新建会话评估会提供正常投影、回执不一致、失联接管三组预设场景。

## 登记与审批

1. [工具示例](../examples/runtime/tickets.json)中的 `tickets.read` 可由[HTTPS 或 MCP 只读桥](agent-runtime.md#在同一张图上混用-https-和-mcp)提供。`resource_id` 和整型 `version` 必须取自同一次读取。标识限定为 1 至 128 个字母、数字、点、横线和下划线，首字符为字母或数字。版本为 0 至 9007199254740990。
2. `tickets.assign` 的两个输入 `resource_id`、`expected_version` 显式绑定上述结果。其他变更值只接受封闭的字符串枚举、同时有上下限的整数或布尔值。输出精确包含 `resource_id`、`version` 和所有变更字段。只允许单个显式写目标。不能将写入设为可选观察或别的工具的上游。
3. 管理员读取 `GET /v1/runtime/catalog`，检查工具说明、读写清单和部署路由。`PUT /v1/runtime/agents/case-router` 的 `grant.tools` 同时授权两个工具。`grant.action_pins` 必须将 `tickets.assign` 映射到本次审核通过的 64 位指纹。首次 `revision` 为 0，后续使用当前授权版本。指纹包含租户、当前变更契约、路由和完整依赖闭包。改动其中一项必须重新审核授权，密钥轮换无需更改清单。不要自动批准刚刚拉取的未知指纹。
4. `jq '.request' examples/runtime/tickets.json` 可取得请求体。先做[启动预检](agent-runtime.md#启动前预检)，确认 `external_reads`、`external_writes` 和最低预算，再绑定指纹启动。业务提交身份与审批身份须分离。登录用户可在审批证据中检查读取历史、预期版本、拟变更字段和预期回执。
5. 平台再次核对授权版本、路由、工作区策略、双方凭证、操作参数和时限。派发前在单个事务中记录操作标识和请求摘要并将会话推进到 `verify`。外部服务必须在实际更新处再次核对版本和过期时间。提交后本地策略变化无法撤回已发请求。

## 接收端协议

所有调用使用固定 HTTPS 和 Bearer 认证。额外的 HTTP 头 `Idempotency-Key` 对应会话 ID，`If-Match` 是带双引号的十进制旧版本。示意请求为 `POST /dispatch`，路径相对配置的根路径。哈希字段用占位符说明。

```json
{
  "protocol": "record-change-v1",
  "tenant": "merchant",
  "operation_id": "ses_0123456789abcdef0123456789abcdef",
  "tool": "tickets.assign",
  "version": 1,
  "arguments": {"resource_id": "TK-42", "expected_version": 3, "queue": "billing"},
  "expires_at": 1797206400000,
  "review_hash": "<审批指纹>",
  "action_pin": "<授权指纹>",
  "request_hash": "<请求摘要>"
}
```

`version` 在请求顶层表示工具版本，`expected_version` 表示记录版本。`expires_at` 为 Unix 毫秒时间戳。`request_hash` 是删除该字段后按键排序、UTF-8、无多余空格且不转义非 ASCII 字符的 JSON 的 SHA-256 小写十六进制摘要。摘要用于关联，认证由 TLS、接收端校验与独立凭证承担。接收端在同一事务中处理原操作 ID 去重、租户和字段授权、时限检查、原版本条件更新和最终回执落库。重复操作 ID 如携带不同摘要应拒绝。回执应保留到所有争议都已完成核对。

HTTP 成功响应仅表示派发得到回应。平台总是通过 `GET /receipts/{operation_id}` 独立核验。仅认可关联原操作和摘要的精确对象，不能额外增加字段。

```json
{
  "operation_id": "ses_0123456789abcdef0123456789abcdef",
  "request_hash": "<原请求摘要>",
  "status": "applied",
  "result": {"resource_id": "TK-42", "queue": "billing", "version": 4}
}
```

- `applied` 的结果必须逐字段匹配获批值，版本刚好增加 1。布尔值和整数按不同类型比较。
- `declined` 只能在接收方可以确认不会再应用该操作时返回。仅包含 `operation_id`、`request_hash` 和 `status` 三个字段。对应终态为 `failed`，原因为 `runtime.action_declined`。
- `pending` 也仅返回这三个字段。它和 404、超时、限流等都会触发有上限的回执读取重试。达到上限、结果不符、地址漂移等会触发 `needs_reconciliation`。

## 异常处置

先按原会话 ID 和 `runtime.dispatch_reserved` 中的请求摘要查询业务系统。在确认原回执服务可用后，由人类操作员或管理员调用 `POST /v1/runtime/sessions/{id}/reconcile`。Python 使用 `reconcile_session(id)`，TypeScript 使用 `reconcileSession(id)`，命令行使用 `blackbox session-reconcile "$SESSION_ID"`。该操作只能重新排队查询原回执。它不能改写结果、指定其他地址、绕过审批或重发写请求。复核允许在原工作区暂停或原操作凭证失效后继续，复核人自己的当前权限仍需有效。

如果进程在持久化派发记录和向外发送之间退出，接收端可能没有任何回执。此时平台将保留异常。同租户、同上游工具、同记录和同旧版本的其他变更也会被拒绝。不要删除派发凭证或更改上游名称绕开限制。依据企业的对账和事件响应流程查证，在接收端完成可信处置后重新核对。更多取舍见[架构决策 006](adr/006-record-changes.md)。
