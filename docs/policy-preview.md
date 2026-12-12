# 策略影响预览

工作区管理员可在发布前回答两个问题。第一，哪些权限会扩大或缩小。第二，把近期的业务输入重新作为新请求，哪些判定会改变。

## 在控制台试验

1. 在独立演示环境打开控制台，等待默认的 ¥5,000 退款进入审批。
2. 进入「安全策略」，将「自动退款上限」从 ¥1,000 改为 ¥5,000。点击「保存策略」打开只读预览。
3. 工作区和继承该额度的 Agent 会分别显示变化。「历史样本」中原本需要审批的示例变为允许。点击运行 ID 可在新标签页检查原始事件。点击「显示全部」可查看其余样本。
4. 选择「取消」，原策略、待审批任务和业务账本都保持原状。需要保存时，先核对完整策略及摘要，再点击「确认生效」。监控页会收到版本更新。暂停执行使用单独的路径，无需等待样本比较。

![控制台基于实际运行结果比较自动额度调整](images/impact.png)

## 如何判断结果

| 字段 | 含义 |
| --- | --- |
| `changes` | 执行开关、审批有效期、工作区默认额度、单个 Agent 生效额度、工具权限和滚动预算的逐项变化。延长审批有效期或去掉预算也属于放宽。每个范围独立计算，工作区默认值和继承值可以同时出现 |
| `examined`、`more` | 按创建时间和运行 ID 倒序抽取非沙箱任务，默认最近 50 项，可设置 1 至 200 项。若有更早的样本则 `more` 为真 |
| `rows` | 对每个任务的原始意图、最近一次记录的订单快照和工具提议分别应用当前及拟发布策略，仅返回任务引用、Agent、工具、金额、判定和原因。原始订单号、工单描述、主体和审批意见不会出现在报告中 |
| `relaxed`、`tightened`、`unchanged` | 判定按拒绝、需审批、允许排序，比较两版策略得出方向。判定相同但规则原因改变仍计入不变 |
| `unknown` | 任一侧有机会进入规划但没有订单快照或提议。若初始检查已足以拒绝，可直接得出拒绝判定 |
| `newly_automatic` | 原应拒绝或送审、按新策略可自动执行的退款数量，属于 `relaxed` 的子集 |
| `current_hash`、`proposed_hash`、`sample_hash` | 规范化策略和本次输入样本的 SHA-256。前两者可与发布时产生的 `policy.updated` 事件中的 `before_hash` 和 `after_hash` 对照 |

预览复用[执行策略](../src/blackbox/policy.py)，不会调用订单接口、模型、Webhook 或写入任务。它比较两版策略对**新请求**的静态判定，不承接真实审批、执行人身份、模型发布状态或历史执行结果。订单余额取记录中的快照。对[跨订单预算](refund-budgets.md)会检查单笔申请能否放入空额度，但不会重建各笔交易发生时的滚动用量。原任务一旦要求过审批，网关在策略变化后仍会要求复核。

报告仅根据有限的实际样本说明差异。没有观测到判定变化时，仍需检查新增 Agent、有效能力和阈值，并以独立[回归测试集](evaluations.md)补足未见场景。任务标识、Agent 和金额可能属于内部信息，请妥善保管导出文件。预览不生成业务审计事件，发布会记录当前操作者和实际新旧策略。

## 通过 API 和 CLI 复核

仅管理员用户身份可用 `POST /v1/policy/preview`。请求体包含 `GET /v1/policy` 返回的 `revision`、拟发布的完整 `policy`，以及可选 `limit`。预览与发布都检查当前策略版本和原有授权、预算字段的保留。清空预算应传 `refund_budget: null`，清空单独授权应显式传 `agent_grants: {}`。若已要求[退款业务号](refund-references.md)，必须保留 `require_refund_reference: true` 或明确传 false。`without_reference` 从 0 变为 1 表示放开无号申请。

以下命令针对本机演示，修改演示上限后只预览。若需在团队环境使用，请将 `--demo` 替换为提供受控的 `BB_TOKEN`、`BB_URL` 环境变量。

```sh
blackbox --demo policy > before.json
jq '.policy.auto_limit_cents = 500000' before.json > proposal.json
blackbox --demo policy-preview proposal.json --limit 50 > impact.json
jq '{changes, examined, newly_automatic, unknown, proposed_hash}' impact.json
blackbox --demo policy-preview proposal.json --no-relaxations
```

末条命令在任何一项有效授权或样本判定放宽时输出 `passed: false` 并退出 3。空样本仍检查授权变化。缺少证据的样本不自动计为放宽，CI 可另行要求 `unknown == 0` 或最小样本数。命令默认不会发布。

批准发布后，可以在 `PUT /v1/policy` 请求中附加 `expected_hash`。服务端在工作区写锁内校验 `revision` 和拟发布内容。版本变化返回 `409 revision_conflict`，内容不匹配返回 `409 policy_hash_mismatch`。摘要只锁定内容，不能证明审核人身份，也不会冻结持续变化的抽样任务。控制台普通保存默认携带此摘要。CLI 发布示例如下。

```sh
blackbox --demo policy-apply proposal.json --expected-hash "$(jq -er .proposed_hash impact.json)"
```

参阅[接口](api.md)、[实现](../src/blackbox/impact.py)和[专项测试](../tests/test_impact.py)。
