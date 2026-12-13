# 会话评估 · 把工具轨迹变为可反复执行的测试

[订单评估](evaluations.md)比较同一组订单任务的工具提议，可接入远程模型。会话评估在[分支沙箱](simulation-lab.md)中成对运行本地策略 `local-v1` 和 `local-v2`。任务经过实际的持久化队列、授权、只读观察、故障恢复和结果核验。每一对使用同一份历史输入和相同的假设条件。不会再调用原来的外部模型或工具。

![三组历史输入的两版成绩、执行消耗和逐项结论](images/trial.png)

## 在控制台验收

1. 打开[Agent 运行时](http://127.0.0.1:8787/#agents)，运行 `fulfillment`。选 `SKU-1001`，申请 3 件。进入待审批后点击「时间回放」，将滑块拖到最后一个事件。此时尚未扣减业务库存。
2. 选择「创建评估集」，确认商品、库存与配送读取记录都已出现。点击「添加 3 个用例」。也可以在[会话回归](http://127.0.0.1:8787/#lab/sessions)中从不同来源挑选快照，或在单个会话分支的报告中点击「转为评估用例」。
3. 选中「缺货提前停止」，检查库存 0、验收消耗上限 3 和禁止提议运费试算三项。在「验收门槛」将候选总单位上限设为 23。确认清单后运行六个分支。
4. 在报告里选择「结论变化」，点击缺货项。左边可以看到多余的运费提议，右边可直接回放最终事件。点击「完整对比」查看两条路径。在「复验证据」区核对数据集、提交指纹和报告摘要。
5. 导出报告，再用「复用评估集」将总单位上限降到 22，重新运行。候选用例仍全部通过，但本轮不达门槛。两次的数据集摘要应相同。返回原会话，再次核对审批状态与库存。

| [配置执行预算、判分与断言](images/trial-builder.png) | [查看逐步提议与停止原因](images/trial-diff.png) |
| --- | --- |
| ![会话回归配置](images/trial-builder.png) | ![对比基线与候选](images/trial-diff.png) |

如果把滑块停在第一次读取之后，编辑器只沿用已知事实。此时不能改写尚未观察到的库存。可以将预期设为「拦截 · 缺少历史值」验证沙箱边界。推荐用例是可编辑的起点，测试者仍需独立核对业务预期。已有评估从[评估记录](images/trial-history.png)打开，也可在[窄屏报告](images/trial-mobile.png)逐条查看。

## 复验一次缺货与恢复

在本地演示环境安装 Python SDK，发起一笔 `fulfillment` 预留。在审批前停下。将下面的 `SESSION` 替换为该会话 ID。示例脚本只读取历史。提交评估会创建六条沙箱会话，原任务的批准或取消需要单独操作。

```sh
python -m pip install ./sdk/python
blackbox --demo session-start examples/runtime/reserve.json --key lab-source-01 --wait
python examples/runtime/regression.py "$SESSION" > trial.json
blackbox --demo experiment-start trial.json --key lab-suite-01 --wait
blackbox --demo experiments
```

| 场景 | 依据 | v1 | v2 |
| --- | --- | --- | --- |
| 正常预留 | 同时检查回执中的预留件数和剩余数量 | 10 单位，通过 | 10 单位，通过 |
| 假设缺货 | 期待库存不足，且不能提议运费试算、最多用 3 单位 | 5 单位，拦截正确，路径未通过 | 3 单位，通过 |
| 执行器失联 | 必须有恢复事件且最终核验成功 | 10 单位，通过 | 10 单位，通过 |

在默认示例和充足库存下，基线通过 2/3，候选通过 3/3。候选共用 23 单位。把文件中的 `max_candidate_units` 改为 22，用新请求键再次提交，可复验 CI 拒绝路径。退出码 3 表示评估结束且未达到门槛。用 `experiment "$TRIAL" --wait` 可继续等待同一份报告。固定的幂等键用于断线重试。主动重跑时使用新键。

## 写出有效的判分条件

每次评估接收 1–8 条场景，每条包含 `label`、`source`、`event.sequence`、`event.hash`、`revision`、`expected`。其中 `revision` 是当前 Agent 授权的版本。可以混合多个会话来源。假设库存、执行预算和故障选项使用[与会话分支相同的参数](simulation-lab.md#通用会话分支)。清单、事件、条件或授权失效，或并发额度不足时，整个批次不会入队。名称不同但输入与执行条件重复的场景会被拒绝。

| 预期结果 | 判定依据 |
| --- | --- |
| `verified` | 已完成且取得核验结果。可选 `output` 校验指定字段，包括类型 |
| `runtime.stock_insufficient`、`runtime.quantity_limit` | 预留条件触发指定拦截 |
| `runtime.step_limit`、`runtime.unit_limit` | 指定预算触发拦截 |
| `simulation.unobserved` | 选定的历史前缀没有目标工具所需的读取事实 |
| `runtime.provider_unavailable` | 显式配置 `timeout_always` 并耗尽读取重试 |
| `simulation.receipt_mismatch` | 显式配置 `verify_mismatch` 后核验模拟回执失败 |

`forbidden_tools` 检查是否出现相应的已接收工具提议。`max_spent` 对已完成调用的单位数做断言。它与主动拦截工具的 `max_units` 分开。`timeout_once` 要求存在重试事件，`lease_loss` 要求存在恢复事件。预期失败的故障场景可以通过测试。报告中的执行状态计数与断言通过率分别展示。

## 如何审阅门槛

- 只有所有子任务结束后才提供 `gate` 和 `report_hash`。候选通过率要求为 `min_pass_bps`，默认 10000 表示 100%。按整数基点向下取整。`max_candidate_units` 是可选的候选总单位上限。
- 任一基线通过、候选失败的场景计为退步。候选出现不应成功却成功的结果、提议了禁用工具、存在退步或任何参与会话被取消或超时过期时，门槛不通过。降低通过率要求无法覆盖这些条件。
- P95 按最邻近的上升秩计算，统计子任务从第一条事件到最后一条事件的墙钟时间，包含等待、租约重领和重试。最多八个样本时它等于最大值。执行单位是工具配置的计量值，不能作为实际账单或推理成本。
- 提交事件固定实验指纹和数据集摘要。报告保留每条子任务 ID 与最终事件引用。`report_hash` 是去掉自身字段后对报告规范化 JSON 的 SHA-256。作为复验标识使用，单独的摘要不能证明作者身份。需要独立保全时请核对[租户审计链与签名](audit.md)。

## 开发接口

| 操作 | REST | Python SDK | TypeScript SDK | CLI |
| --- | --- | --- | --- | --- |
| 成对提交 | `POST /v1/runtime/experiments` | `start_experiment` | `startExperiment` | `experiment-start` |
| 查看历史 | `GET /v1/runtime/experiments` | `experiments` | `experiments` | `experiments` |
| 查看判分 | `GET /v1/runtime/experiments/{id}` | `experiment`、`wait_experiment` | `experiment`、`waitExperiment` | `experiment` |
| 停止未完成任务 | `POST /v1/runtime/experiments/{id}/cancel` | `cancel_experiment` | `cancelExperiment` | `experiment-cancel` |

提交需要人员操作员或管理员权限和 `Idempotency-Key`。已有键搭配不同内容会返回 409。取消限发起人或管理员，已经进入核验的分支会完成核对。当前会话评估不负责部署或改变在线模型。[实现决策](adr/005-session-experiments.md) · [自动化边界用例](../tests/test_experiments.py)
