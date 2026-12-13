# Simulation Lab · 可复查的分支实验

把历史订单或 Agent 会话选作实验起点。每个分支都有独立 ID，永久记录父记录、根记录、深度、来源事件序号和哈希、输入摘要、实验配置以及配置指纹。只有人类操作员或管理员可以创建分支。观察员可做只读订单预演和打开结果，限定 Agent 的机器凭证不能操作实验室。

## 从空工作区开始演练

在本机演示工作区打开[恢复演练](http://127.0.0.1:8787/#simulation/drill)。自托管环境通过下文的历史选择器复测自己的记录，不会自动生成业务任务。

1. 点击「开始采集」。应用对 `fulfillment` 做[执行预检](agent-runtime.md#启动前预检)，确认只使用本地内置工具，再按指纹发起会话。平台读取商品、运费和库存，用完 3 步、5 单位的预算，第四步预留被拦截，终态是 `runtime.step_limit`。会话与审计事件都会持久化，不发起审批或扣减库存。
2. 点击「回看拦截点」核对第三次读取结果、事件序号与哈希。回到演练，选择「运行 3 组对照」。两种本地调度策略分别在沙箱中使用同一份历史事实，每个独立分支最多使用 4 步、10 个单位。每对分支核对相同输入摘要。关闭页面后工作流仍会执行，重新访问原链接可查看进度。
3. 缺货用例将可用库存设为零，要求避免报价。v1 先报价，再查询库存，消耗 5 个单位并触发禁止提议断言。v2 在 3 个单位内读完目录与库存就停止。两者都没有写库存。正常预留与失联接管用例使用沙箱回执。点击恢复证据中的任一节点会跳到对应的时间点。
4. 在默认授权下，v1 通过 2 项，消耗 25 个单位。v2 通过 3 项，消耗 23 个单位。选择「调整预算」，将上限从 23 改为 22，再运行。数据集摘要相同，第二次只有 `total_units` 未通过。重复提交相同来源、授权版本和预算会取回原报告。

| [采集前](images/drill-start.png) | [对照结果](images/drill.png) |
| --- | --- |
| ![读取完成后固定证据](images/drill-ready.png) | ![跳到恢复会话的事件](images/drill-recovery.png) |

[手机端验收结果](images/drill-mobile.png) · [自动浏览器验收](../web/e2e/drill.spec.ts) · [评估断言与评分](session-experiments.md)

这里的失联演练让执行器交还一个未完成的步骤，保留已领取的租约，等待过期后重新领取。它与 [Docker 进程中断实验](../scripts/compose_drill.py)分开验证。演练对比的是本地工具调度策略，不调用在线模型。工具执行单位与云端服务账单分别统计。

## 在控制台复查一次决策

![从策略判定事件查看订单快照和变化字段](images/time.png)

1. 打开 [Time Machine](http://127.0.0.1:8787/#time)。按订单、会话、SKU、目标或 ID 检索，区分业务执行与沙箱。也可在任意页面按 Ctrl-K 或 ⌘-K 搜索任务和会话。
2. 选择一笔订单或一次会话。拖动时间轴，或用方向键、Home、End 定位。播放按事件顺序等间隔推进，左侧时间差是实际记录的偏移。故障跳转按钮也会定位到租约恢复或审批依据改变的事件。
3. 在右侧检查图上的节点。下方可查看变化字段、原始事件或哈希。事件编号属于租户全局审计链，同一执行的编号可能不连续。导出只包含所选时点和之前的记录。完整链验证见[审计说明](audit.md)。
4. 使用「时间点链接」复制带序号与哈希的地址。接收者需要登录同一工作区。链接定位不会授予权限。若序号或已附带的哈希与记录不符，界面会停止加载该时间点。
5. 选择「创建模拟分支」。订单会定位到当时最近的读取事件，会话则固定到所选的事件前缀。选择更早的记录会重置编辑器参数。订单还可以直接「制作用例」进入[版本化评估](evaluations.md)。

[历史库](images/history.png) · [移动端回放](images/time-mobile.png) · [会话回放](images/time-runtime.png) · [失联接管](images/recovery.png)

## 两个可以复验的实验

| 对照工作区退款规则 | 比较两个工具选择策略 |
| --- | --- |
| [![对照实验配置与策略预演](images/sim-lab.png)](images/sim-lab.png) | [![重用历史观察并假设缺货](images/sim-stock.png)](images/sim-stock.png) |
| 在默认演示环境打开 ¥5,000 退款的审批前快照，选择「对照实验」「自动额度覆盖本单」和「执行器丢失租约」。运行两个分支。 | 从「Agent 运行时」发起 `fulfillment` 预留。等待审批后进入时间回放，移到最后，选「版本对比」「模拟缺货」。 |
| 基线判定需审批。候选允许自动处理，租约到期后恢复一次。原始审批与本地账本不变。两个实验变量分别对应权限差异和恢复次数。 | 两个分支都因缺货拦截。v1 先试算运费，用 5 单位。v2 提前停止，用 3 单位。单位由工具清单定义，不代表价格、Token 或延迟。 |
| [![基线与候选的权限及恢复差异](images/compare.png)](images/compare.png) | [![对比缺货时的调用顺序及消耗](images/compare-stock.png)](images/compare-stock.png) |

[Simulation Lab](http://127.0.0.1:8787/#simulation) 支持同时勾选 2 到 3 个分支，按相同输入核对结果，并切换到「只看差异」。点击列名可打开[单个报告](images/branch.png)，查看固定配置、导出 CLI 场景、定位原始记录和继续分支。最多向下延伸 32 层。详情中的 `has_snapshot` 表示该分支是否已独立记录读取结果。持续超时且未成功读取时，从父快照重试。

一次双分支操作包含两次独立的幂等提交。第二次失败时，第一次的记录仍然存在。在同一页面以相同参数重试会重用请求键。离开页面后可在[实验记录](images/simulations.png)中检索已有分支，避免误建重复实验。[手机端](images/simulations-mobile.png)的对比表可横向浏览。

要把同一历史输入的多种故障与库存条件组成固定测试，请使用[会话回归评估](session-experiments.md)。该接口支持成对原子提交、判分和 CLI 门槛。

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

只使用选定事件及之前已完成的只读工具结果，按相同工具名、参数和字段契约精确匹配。不调用外部模型和外部读取端点，不查询在线业务库存。可选择本地调度策略，缩小或调整步数和执行单位预算，也可以显式覆盖已观察到的可用库存。所有预算受当前授权限制。库存预留和[已授权的外部记录变更](record-changes.md)在独立事件中写入模拟值，随后通过核验步骤检查模拟回执。不发出外部变更或查询真实回执。历史写入、真实审批结果和原始预留凭证都不会重用。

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
| `verify_mismatch` | 合成回执核验不匹配，可用于退款、库存预留和外部版本变更 |
| `order_frozen` | 仅订单分支，基于原快照假设订单已冻结 |

在 `tests/test_simulations.py` 可找到数据库隔离、授权撤销、快照变更、分支继承、失联和跨租户验证。在 `scripts/compose_drill.py` 中，进程真实退出和沙箱租约演练分别执行。运行说明见[验收记录](verification.md)。
