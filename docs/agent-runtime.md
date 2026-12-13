# Agent Runtime · 从目标到可核验的工具结果

一次会话有一个明确的完成目标。举例来说，申请预留三件商品，需要知道发货仓、库存版本、可用数量和报价。平台从工具清单解析依赖，生成当前可调用的候选，让内置策略、远程模型或你自己的控制器逐轮选择，最后用持久化回执核对结果。

## 工作台实操

![库存预留的依赖图、绑定参数和待审批状态](images/runtime.png)

1. 打开「工具中心」，选择「库存预留」。输入字段会标注来自任务、商品目录、库存查询或运费试算。打开 JSON Schema 可检查约束或导出清单。当前目录只涵盖通用会话，退款另有专用网关。
2. 点击「使用此工具」。在演示环境选择 `fulfillment`、`SKU-1001`、申请件数和区域。选择本地策略，或使用 SDK 控制器手动提议每一步。自托管工作区默认没有授权，先在「Agent 授权」中注册并核对依赖。
3. 运行时点选图上的节点，核对输入来源、提议理由和已取得的结果。选择「跟随执行」可回到当前步骤。图上的连线表示数据依赖，先后次序以事件证据为准。
4. 从「审批中心」进入待处理会话。确认库存版本、可用数量、运费和预计余量。提交审批意见后打开「库存账本」核对结果。演示模式用两个预置身份区分提交与审核，正式环境需要独立身份。
5. 导出会话证据。文件含会话输入、绑定的授权版本、路由摘要、状态、历史工具调用、审批及对应事件。导出的会话事件是租户总审计链的子集，可用序号关联完整审计导出。请按工作区数据分类管理导出文件。

| 工具目录 | 创建会话 |
| --- | --- |
| ![依赖和字段约束](images/catalog.png) | ![目标、动态输入与执行预算](images/launch.png) |
| 独立审批 | 账本回执 |
| ![写入前确认影响](images/reservation.png) | ![预留结果核验](images/reservation-verified.png) |

[运行入口](images/agents.png) · [授权管理](images/profiles.png) · [移动端依赖图](images/runtime-mobile.png) · [移动端工具目录](images/catalog-mobile.png)

可在[时间机](simulation-lab.md)核对已知事实并分支，也可将多个会话保存为[成对回归评估](session-experiments.md)的测试清单。

## 总览中的业务会话

进入[总览 → Agent 会话](http://127.0.0.1:8787/#overview/sessions)。[空工作区](images/overview-empty.png)可以从可用工具发起任务。仅打开此链接不会创建订单或会话。业务统计以提交时间为准，不包含沙箱。点击指标可进入对应时间段的会话记录，待处理队列跨时间段保留。

- 首次进入优先显示待处理会话。点击最近记录或待办可锁定会话，复制地址可以分享给同一工作区内有权限的同事。其他人提交新任务时，当前检查器保持原会话。
- [工具节点](images/overview-node.png)展示输入、来源与观察结果。选择「跟随执行」回到实时状态，处理当前轮次的提议或审批。权限由服务器校验。待核对的外部变更只能查询回执。
- 点击图下方的事件即可回放到该序号，点击「从最新事件模拟」带入已观测数据。没有可复用的读取时不提供模拟入口。完整会话的证据导出在状态与事件序号一致后开放。

[桌面总览](images/overview-sessions.png) · [手机端](images/overview-phone.png) · [统计范围与明细查询](monitoring.md#从会话图表进入单次运行)

## 五分钟验证

先按[启动说明](../README.zh-CN.md#快速启动)运行本地演示，再安装 `python -m pip install ./sdk/python`。在仓库根目录运行以下命令。

```sh
blackbox --demo tools
blackbox --demo inventory
blackbox --demo session-start examples/runtime/reserve.json --key picking-42 --wait
```

检查 `history` 中的三次读取和 `pending.arguments` 中的仓库、件数、运费、可用量和版本。`review.fingerprint` 是这一次审批的依据。审批前再次查询库存，数量应未变。使用真实环境时，审批需要独立的审核人身份。

```sh
blackbox --demo session-review "$SESSION" approve --fingerprint "$REVIEWED_FINGERPRINT"
blackbox --demo session-wait "$SESSION"
blackbox --demo session-events "$SESSION"
blackbox --demo inventory
```

把 `SESSION` 和 `REVIEWED_FINGERPRINT` 换成已检查的值。示例库存初始为 120 时，首个申请成功后应为 117。重复提交同一请求和键只返回原会话。用 `SKU-1002` 请求 10 件可验证库存不足。`SKU-1003` 初始缺货。每次新实验使用独立幂等键。

## 启动前预检

在「工具中心」选择目标，或在「接入设置」点击「配置并预检」。填写请求后点「预检与接入」，核对首轮可选工具、可能发往外部的参数与预算。切换到「请求与候选」查看脱敏后的真实请求，返回编辑时保留这份脱敏目标。

| [执行预检](images/preflight-mobile.png) | 按预检生成 SDK 调用 |
| --- | --- |
| ![必需依赖、执行单位和审批条件](images/preflight.png) | ![按执行指纹和幂等键提交](images/connect.png) |

「SDK 接入」下载 `blackbox-session.json`，文件可能包含业务字段。将 `BB_URL` 设为当前工作区地址，自托管时另行注入 `BB_TOKEN`。安装对应版本 SDK 后，在下载目录运行示例。请只选一种方式启动。工作台和 SDK 仅在同一提交人、同一请求和幂等键下共享重试记录。

`POST /v1/runtime/sessions/preview` 与启动共用输入、身份、授权和依赖校验。你能看到脱敏后的目标、首轮候选及参数、必经工具、最低执行单位、预算上限、审批要求以及可能离开平台的读取和写入。静态预检不调用工具或模型、不读取库存、不创建任务或预留容量。它无法预测库存、后续模型选择、审批结果或最终耗时。可选观察可能额外花费单位。`warnings` 指出完成目标必然超出步数、单位或预留上限的情况，允许有意测试拦截。

```sh
blackbox --demo session-preview examples/runtime/reserve.json
# 核对计划，再将返回的 fingerprint 赋给 PLAN_HASH
blackbox --demo session-start examples/runtime/reserve.json --key picking-43 --preview-hash "$PLAN_HASH"
```

正式提交可带 `X-Blackbox-Preview`，按执行时的脱敏请求、租户、授权版本、工具契约、有效预算及路由摘要核对。指纹不是授权秘密，不能代替登录、当前权限或独立审批。授权仍有效但执行计划发生变化时返回 409 `runtime.preview_changed`，需重新核对。权限撤销会直接拒绝。轮换同一路由的密钥不会使指纹变化。不带此头时保留直接启动方式。

网络中断时用**完全相同的原始请求和幂等键**重试，已受理的任务会返回原记录。相同键加不同请求会冲突。`review.fingerprint` 绑定实际写入参数和当时观察，和静态预检指纹用途不同。

## 三种控制方式

| 请求中的 model | 谁选择下一步 | 适用场景 |
| --- | --- | --- |
| `local-v1` 和 `local-v2` | 确定性调度策略，v1 优先报价，v2 优先库存检查并在库存不足时提前停止 | 离线演练、成本对比、故障验证 |
| `sdk` | 业务侧 Agent 选择可执行工具。服务端校验回合、身份和绑定参数 | 自己的模型、框架或受控编排器 |
| `remote` | 获准的 Responses 兼容模型每轮选择一个工具或停止 | 已配置远程模型的自托管工作区 |

本地模式无需密钥，目标工具和原始输入决定任务范围。自由文本用于解释业务目的，不会追加执行权限。可以运行[两轮 Python 外部控制器](../examples/runtime/controller.py)，或在安装 SDK 的 Node 项目使用[对应 JS 示例](../examples/runtime/controller.mjs)。控制器只提交简短业务理由，不需要上传模型内部推理过程。

SDK 收到 `awaiting_input` 时读取 `turn` 和 `candidates`。提交单个候选的 `tool`、原样 `arguments`、`turn` 和简短 `rationale`。同一回合重复相同内容可安全重试。新内容使用过期回合会得到 409。越权选择或篡改业务参数会终止会话并留下拦截事件。

## 接口与权限

所有路径均在 `/v1/runtime` 下。除演示模式外需要有效访问令牌或浏览器会话。租户由认证决定。

| 请求 | 授权与语义 |
| --- | --- |
| `GET /releases` | 人员查看当前远程模型、审核范围、阻断原因和有效期 |
| `POST /benchmarks/{id}/release-pin` | 管理员从达标远程报告生成[部署提案](runtime-release.md)，不会切换配置 |
| `GET /catalog` | 列出工具、输入输出 JSON Schema、指纹及授权。绑定 Agent 的令牌仅见自己的范围 |
| `PUT /agents/{agent}` | 管理员提交 `revision` 与完整 `grant`。新授权从 0 开始，旧版本不能覆盖并发修改 |
| `GET /inventory` | 人员查看本地示例库存。默认最多 100 条 |
| `POST /sessions/preview` | 操作员或管理员查看待执行计划。与会话启动使用同一套授权和输入校验 |
| `POST /sessions` | 操作员或管理员提交目标，必需 `Idempotency-Key`，首次 201，重复 200 |
| `GET /sessions` | 支持 `status`、`agent`、`source`、`limit` 和 `offset`。机器令牌仅可见同一 Agent 且由其主体发起的会话 |
| `POST /sessions/search` | 按创建时间、环境、目标、上游会话、规划方式和正文筛选，使用游标翻页 |
| `GET /operations` | 人员查看[会话统计与待办](monitoring.md#从会话图表进入单次运行)，业务和沙箱分开 |
| `GET /sessions/{id}` | 绑定清单、预算、历史观察、待执行提议、审批、回合、输出与恢复次数 |
| `GET /sessions/{id}/events` | 人员查看此会话的有序审计事件。全局序号可能不连续 |
| `POST /sessions/{id}/proposals` | 限原始 SDK 控制器，包含回合标识和精确候选 |
| `POST /sessions/{id}/decision` | 审核人或管理员提交 `decision`、`fingerprint` 和可选 `comment`。提交人与审核人必须不同 |
| `POST /sessions/{id}/cancel` | 在写入或持久化派发前取消 |
| `POST /sessions/{id}/reconcile` | 人类操作员或管理员只读复核外部变更回执 |

演示环境预置 `fulfillment` 和 `stock-reader`。自托管租户默认不开放通用运行权限。使用管理员授权时可用 `blackbox agent-grant crm-agent examples/runtime/agent-grant.json --revision 0` 设置[示例授权](../examples/runtime/agent-grant.json)。`tools` 应包含目标的所有依赖。库存预留需要非零的 `max_reservation`。策略变更、暂停、凭证撤销、到期、路由或库存版本漂移均会阻止旧授权写入。

## 部署外部工具

1. 将[两个只读工具清单](../examples/runtime/tools.json)压缩为单行 JSON，作为 `BB_RUNTIME_TOOLS` 注入 API 和执行器。指定一致的 `BB_INTEGRATION_TENANT` 和 `BB_RUNTIME_TOOLS_URL`。只允许固定 HTTPS 目标，禁用重定向，工具地址不由客户端提交。
2. 仅对执行器配置 `BB_RUNTIME_TOOLS_KEY`。Kubernetes 使用 `blackbox-worker-auth` 的 `runtime-tools-key`，并按需开放到网关的出口。部署方必须保证该凭证和上游只允许声明的读取操作。平台无法证明上游内部是否偷偷写入。
3. 工具网关接收带 Bearer 认证的 POST，字段为 `session_id`、`tool`、`version`、`arguments`、`call_id`。最后一个字段也是 `Idempotency-Key`。返回精确的 `{"call_id":"原值","output":{"tier":"gold"}}`。平台检查调用绑定、类型、额外字段和范围，错误输出不会交给下一步。
4. 配置 `crm-agent` 授权后，启动 `{"agent":"crm-agent","objective":"查询会员折扣","target":"pricing.discount","inputs":{"customer":"customer-42"}}`。服务端自动把 `crm.lookup` 的 `tier` 绑定到 `pricing.discount` 的 `level`。客户端无权传入 `tier` 覆盖读取结果。

工具字段采用扁平标量结构，可声明取值范围或枚举。每个图最多 16 个工具，每个工具最多一次成功观察。任务可通过 `observations` 授权额外的只读上下文。写目标必须明确指定。退款使用[专用交易网关](api.md)及其预算、审批、业务号和待核对机制。单记录条件更新可使用[受控外部变更与回执核对](record-changes.md)。其他写操作需要实现独立的服务端处理器和验证逻辑。

### 在同一张图上混用 HTTPS 和 MCP

两个读取网关可以同时启用。每个网关各有一个固定 HTTPS 地址、一个只供执行器使用的凭证和独立清单。内置工具、普通 HTTPS、MCP 的工具名称不能冲突。已有声明式 HTTPS 部署可保持不变。以下示例将[清单](../examples/runtime/tools.json)拆分为会员查询和折扣查询两部分。

| 参数 | 配置 | 可见范围 |
| --- | --- | --- |
| `BB_RUNTIME_TOOLS` | 只保留 `crm.lookup` 的数组 | API 和执行器 |
| `BB_RUNTIME_TOOLS_URL` | 会员系统只读 HTTPS 桥 | API 和执行器 |
| `BB_RUNTIME_TOOLS_KEY` | 会员系统的只读令牌 | 执行器 |
| `BB_RUNTIME_MCP_TOOLS` | 只保留 `pricing.discount` 的数组 | API 和执行器 |
| `BB_RUNTIME_MCP_URL` | MCP Streamable HTTP 完整 HTTPS 地址，包含服务路径 | API 和执行器 |
| `BB_RUNTIME_MCP_KEY` | MCP 只读令牌，Kubernetes 可放入 `blackbox-worker-auth` 的 `runtime-mcp-key` | 执行器 |

1. 在两个服务中按[清单](../examples/runtime/tools.json)实现读取契约。为每个凭证单独限制可调用范围，不要复用有写权限的支付凭证。将 `BB_INTEGRATION_TENANT` 指向已开通自托管工作区。此路径与退款的 `BB_CONNECTOR=mcp` 互相独立。
2. 更新配置后重启 API 与执行器。在「工具中心」核对两条清单的驱动、上游字段、指纹和版本。通过管理身份配置授权，再由操作员运行 `blackbox session-start examples/runtime/discount.json --key discount-001 --wait`。工具的版本是本地配置的一部分，上游合同改变时需要管理员同步更新。
3. 执行器对第二个工具发送 `tools/call`。如果上游返回 `{"tier":"gold"}`，该调用的参数为 `{"level":"gold"}`。仅接受匹配请求 ID 和声明字段的 `structuredContent`，例如 `{"percent":15}`。文字说明不会作为下游数据。不存在动态工具发现、自动执行服务端提示或失败后换协议重试。外部服务必须保证读取可重试。
4. 每次 MCP 调用创建独立的[协议会话](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)，使用 [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) 和 [tools/call](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)。支持 JSON 和 SSE 返回，固定协议版本 `2025-11-25`。如果服务器分配会话 ID，完成后尝试关闭。令牌、端点及原始协议响应不保存在任务上下文中。配置好的工具输入、输出和业务目标会进入历史，必须遵循工作区的隐私与保留约定。

可在不连接外部网络服务的条件下执行 `uv run --locked python scripts/runtime_drill.py`。[验收脚本](../scripts/runtime_drill.py)使用临时证书、回环 HTTPS、Python MCP SDK 服务、独立 API 和执行器进程以及遵循 Responses 格式的本地选择器。它检查两轮提议、凭证隔离、未列入清单的服务端工具不可见、历史输入下四个分支不再调用上述服务。本地选择器仅用于验证接口。

## 远程选择器

设置 `BB_MODEL_URL`、`BB_MODEL_NAME`、仅执行器可见的 `BB_MODEL_KEY`、`BB_INTEGRATION_TENANT` 和 `BB_RUNTIME_MODEL_ENABLED=true`，再为特定 Agent 启用 `allow_remote`。会话必须显式选择 `remote`。此通道不会继承专用于退款的模型发布凭证。启用 `BB_MODEL_RELEASE_REQUIRED` 时，通用远程规划需要独立启用 `BB_RUNTIME_RELEASE_REQUIRED` 并部署通过审核的凭据。不要关闭已有发布检查。参见[按 Agent 和工具图约束远程规划](runtime-release.md)。

选择器调用 [Responses 函数工具](https://developers.openai.com/api/docs/guides/function-calling/)，使用严格结构、单个 `select_tool` 提议和 `store: false`。输入包含任务目标、本轮候选参数与已经完成的工具输出，最多 16 KiB。任何对外传送前都需确认该工作区的数据处理安排。平台仅做有限的常见敏感文本过滤。

需要确认模型在哪一步选错工具时，从已提交的提议创建[固定输入模型对照](model-benchmarks.md)。[预期工具覆盖](model-benchmarks.md#提交前找出缺少的工具)提示缺少哪些工具，单次对照支持 16 个节点。默认比较本地策略。两个远程版本需要额外配置、显式预览和管理员确认，预测结果不会送到业务网关。

## 恢复和计量

每轮的模型提议与工具结果分别持久化。超时重试只适用于规划与读取，次数受限。外部记录变更派发后只重试回执查询。外部调用有独立的调用标识。原生库存变更、预留回执、审计事件与核验待办同事务提交，崩溃恢复后不重复扣减。主机启动不会重置耗用的库存。

`spent` 是已经成功执行的工具单位。`model_calls` 是远程规划轮次预留，可能包含中断。已完成轮次有可用 token 统计且设置单价时才返回估算金额。不明费用不按零处理。可查看[架构决策](adr/003-tool-sessions.md)和[双数据库测试](../tests/test_agent_runtime.py)。
