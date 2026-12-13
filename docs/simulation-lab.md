# Simulation Lab · 可复查的分支实验

把历史订单或 Agent 会话选作实验起点。每个分支都有独立 ID，永久记录父记录、根记录、深度、来源事件序号和哈希、输入摘要、实验配置以及配置指纹。只有人类操作员或管理员可以创建分支。观察员可做只读订单预演和打开结果，限定 Agent 的机器凭证不能操作实验室。

## 怎样理解一个结果

| 结果 | 说明 |
| --- | --- |
| 判定为需审批，模拟已核验 | 真实路径需要独立审批。沙箱假设会通过审批并验证合成回执。没有生成授权、付款或库存写入 |
| 已拦截 | 例如超过额度、库存不足、申请超过预算、当前身份无效、指定时刻缺少必要观察值 |
| 核验失败 | 合成回执与预期不一致，或读取重试已耗尽。可检查事件证据 |
| 只读预演 | 仅计算当前策略与候选规则的差异，不创建工作流、分支或审计业务事件。超时、失联和回执故障需要实际运行分支才会出现 |

同源比较应首先核对 `input_hash`。相同摘要表示共享订单输入与订单快照，或相同的 Agent 目标、输入、额外观察需求和已记录只读事实。配置、算法及故障是独立实验变量。不同输入的差异不应归因于模型。单个任务的总耗时包括调度和重试，不能代表模型推理延迟。

## 订单分支

以 `order.read`、含有效快照的 `evidence.changed` 或 `policy.blocked` 为证据。服务端校验事件归属、哈希、原始请求和业务号，再读取当时的快照。客户端不能提供订单余额。默认基线使用创建分支时的工作区策略和 `local-v2`。候选分支可指定 `local-v1`、工作区自动与硬上限、该 Agent 的额外限制或单一故障。金额为整数分，判定包含历史退款总额。已冻结的实验阈值与策略版本写入分支，实验不会发布策略。

工作区暂停、当前身份失效、Agent 被禁用、只读限制及真实前置拒绝仍然生效。订单预演衡量单笔和订单累计规则，保留当前策略的单笔预算前置检查。不会从当前账本借用历史时刻未知的跨订单滚动占用，也不会占用线上预算。不能据此断言交易现在一定会成功。

在全新演示工作区，使用已查验的真实 ID、事件序号和当前工作区策略版本替换示例变量。在第一次运行前可用 `blackbox --demo policy` 和 `blackbox --demo trace "$RUN"` 查询。

```sh
blackbox --demo preview-order "$RUN" examples/simulations/order.json --sequence "$SEQ"
blackbox --demo simulate-order "$RUN" examples/simulations/order.json --sequence "$SEQ" --key trial-01 --wait
blackbox --demo branches --root "$RUN"
```

## 通用会话分支

只使用选定事件及之前已完成的只读工具结果，按相同工具名、参数和字段契约精确匹配。不调用外部模型和外部读取端点，不查询在线业务库存。可选择本地调度策略，缩小或调整步数和执行单位预算，也可以显式覆盖已观察到的可用库存。所有预算受当前授权限制。库存预留在独立的事件中写入模拟值，随后通过独立核验步骤检查模拟回执。历史写入、真实审批结果和原始预留凭证都不会重用。

选择过早的时刻可能没有所需观察。没有任何读取结果时拒绝建分支。缺失后续读取结果时，分支会在对应步骤停止，显示 `simulation.unobserved`。外部接口契约改变后需要使用兼容的历史输入。外部模型历史调用不会被重复计费。默认演示中的两种会话算法是确定性规划策略，分别优先询价或检查库存。

```sh
blackbox --demo session-events "$SESSION"
blackbox --demo simulate-session "$SESSION" examples/simulations/stock.json --sequence "$SEQ" --key stock-01 --wait
blackbox --demo branch "$CHILD" --wait
```

内置演示授权的版本号为 0。示例把已记录的可用量设为 0，预期命令在拦截后输出 JSON 并返回退出码 3。把 `available` 去掉即可使用历史库存。自托管时使用已安装 SDK 对应的认证方式，并核对当前授权版本。`--sequence` 可替换为 JSON 文件中的 `event` 对象，二者同时提供会报错。

## 开发接口

| 用途 | HTTP 路径 | Python | TypeScript |
| --- | --- | --- | --- |
| 查询会话历史 | `POST /v1/runtime/sessions/search` | `search_sessions` | `searchSessions` |
| 订单预演 | `POST /v1/simulations/orders/{source}/preview` | `preview_order` | `previewOrder` |
| 订单分支 | `POST /v1/simulations/orders/{source}` | `fork_order` | `forkOrder` |
| 会话分支 | `POST /v1/simulations/sessions/{source}` | `fork_session` | `forkSession` |
| 追踪分支 | `GET /v1/simulations/{child}` | `branch` / `wait_branch` | `branch` / `waitBranch` |
| 查看同一来源或家族 | `GET /v1/simulations?root=...` | `branches` | `branches` |

两个创建接口都需要 `Idempotency-Key`。相同申请和键返回同一个执行 ID，再次提交不同配置返回 409。若版本过期，刷新后重新核对。`source` 是父 ID，`root` 是初始记录 ID。列表可用 `kind`、`source`、`root`、`limit`、`offset` 过滤。会话搜索使用 `before` 游标。`POST /v1/runs/{id}/replay` 继续作为原有快速复测接口，只有实验室创建的命名分支进入此处的分支列表。

## 故障与验证

| 参数 | 行为 |
| --- | --- |
| `none` | 正常执行 |
| `timeout_once` | 第一次读取超时，按工作区退避策略重试 |
| `timeout_always` | 所有读取尝试超时，最终失败 |
| `lease_loss` | 在沙箱中保留一个缩短到最多 500 毫秒的未释放租约，由真实队列重新领取并留下恢复事件。进程不被终止 |
| `verify_mismatch` | 合成回执核验不匹配，仅支持退款和库存预留 |
| `order_frozen` | 仅订单分支，基于原快照假设订单已冻结 |

在 `tests/test_simulations.py` 可找到数据库隔离、授权撤销、快照变更、分支继承、失联和跨租户验证。在 `scripts/compose_drill.py` 中，进程真实退出和沙箱租约演练分别执行。运行说明见[验收记录](verification.md)。
