# 跨提交人的退款去重

客服和财务交接一笔退货时，两个人可能在不同系统各提一次退款。请让工单系统为**每笔退款**签发唯一的 `refund_reference`，所有入口复用。工作区可以要求每一笔非沙箱退款都携带它。这样即使换了操作员、Agent 或请求键，数据库仍然只受理一个任务。不同工作区可独立使用相同编号。

![在控制台用原业务号查找已提交的退款](images/reference.png)

## 三个标识分别管什么

| 标识 | 作用范围 | 如何重试 |
| --- | --- | --- |
| `Idempotency-Key` | 工作区、提交人和请求键 | 传输失败时原身份带同一键和完整原请求重试 |
| `refund_reference` | 工作区内的一笔业务退款 | 换人处理也沿用同一编号，优先查询原任务 |
| `run.id` | 商户侧一次有条件写入及其回执 | 执行器用原任务 ID 查证结果，不自动发起第二笔退款 |

业务号区分大小写，长度 1–64 位，首位必须为英文字母或数字，后续还可用点、下划线和短横线。同一订单可有多笔独立的部分退款，每笔使用自己的业务号。不能把订单号、用户姓名、银行卡号或每次调用模型时新生成的字符串当作退款业务号。优先使用随机性足够的上游标识，由受信任的调用方传入。平台只能约束相同编号，无法从不同编号推断两笔业务是否相同或校验编号的签发来源。

## 本机复现

以下两条命令只在默认演示账本上运行。自托管时改用有效的 Bearer 凭据和可信的服务地址。新建任务后保留 `id`。

```sh
base=http://127.0.0.1:8787
curl -sS --fail-with-body "$base/v1/runs" \
  -H 'X-Blackbox-Client: console' -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: support:case-42' \
  -d '{"refund_reference":"RET-2026-008","intent":{"order_id":"ORD-7829","amount_cents":500000,"reason":"Customer request"}}'

curl -sS --fail-with-body "$base/v1/refunds/resolve" \
  -H 'X-Blackbox-Client: console' -H 'Content-Type: application/json' \
  -d '{"refund_reference":"RET-2026-008"}'
```

- 首次受理返回 201。原人原键重试相同请求返回 200 和原任务，即使此后策略有变。原键换业务号或换请求内容返回 `409 key_conflict`。
- 使用新键或另一位提交人的身份重复申请，返回 `409 refund_reference_taken`。冲突不包含原任务 ID、提交人和状态。
- 查询权限与运行详情一致。工作区内有读取权限的人员可查原任务。限定 Agent 的令牌只能查本人提交且 Agent 相符的任务。不可见和不存在均返回 `404 run_not_found`。冲突后查询不可见时，请交给有权限的审核人核实。
- 受理和查询均不能证明款项已退。确认真实目标、`succeeded` 状态与核验通过的商户回执。处于 `needs_reconciliation` 时，按[商户接入约定](integrations.md)核对原操作。即使拒绝、取消、过期、策略阻止或商户拒付，编号也不会自动释放。不要在超时或未知结果时换号重试。
- 对查单或沙箱申请附加此字段会被拒绝。历史回放不复用真实编号，也不会占用新编号。

控制台进入「新建任务」，选择非沙箱的订单退款，填入退款业务号后点击「查询原任务」。也可使用下列任一客户端，参数与上方请求对应。

```sh
blackbox --demo refund ORD-7829 --amount-cents 500000 --key support:case-42 --reference RET-2026-008 --wait
blackbox --demo resolve-refund RET-2026-008
```

```python
job = client.refund("ORD-7829", 500_000, key="support:case-42", refund_reference="RET-2026-008")
original = client.resolve_refund("RET-2026-008")
assert original["id"] == job["id"]
```

```ts
const job = await client.refund('ORD-7829', 500_000, {
  key: 'support:case-42', refundReference: 'RET-2026-008',
})
const original = await client.resolveRefund('RET-2026-008')
```

## 启用必填

管理员在「安全策略」将「退款业务号」从「选填 · 提供时去重」改为「必填 · 工作区内唯一」。在[策略影响预览](policy-preview.md)中查看 `without_reference`，1 表示可省略，0 表示必填。发布前逐笔处理仍未派发且缺少业务号的旧任务。通过 API 时在完整策略对象添加 `"require_refund_reference": true`，先预览，再携带原版本，并将预览返回的 `proposed_hash` 作为 `expected_hash` 发布。

1. 默认兼容旧客户端，配置为 false 时序列化结果可省略该字段。一旦设为 true，预览或更新策略时静默省略会得到 `409 reference_setting_required`。显式传 false 才能恢复选填。已占用的编号仍保留。
2. 启用后缺号的非沙箱退款会在入队前返回 `422 refund_reference_required`。未经派发的旧任务在下次检查时会因 `reference.required` 受阻。已派发任务仍会核对回执。内置独立演示订单可以由服务器生成自己的编号。
3. 查单、沙箱和评估仍可执行。评估的合成样本用于比较策略和模型，不覆盖业务号签发、占用或商户对账。

## 数据与迁移边界

迁移 `0012` 给 `runs` 增加可空列 `refund_reference_hash` 和按 `(tenant, refund_reference_hash)` 唯一的非空索引。受理在工作区锁内检查冲突，任务、占号和入队审计在同一事务提交。摘要为 `SHA-256`，输入是 `["refund-reference-v1",tenant,reference]` 的无多余空白 UTF-8 JSON。任务、入队事件和审批证据可携带该摘要。原始业务号不会通过该字段发送给规划器或商户。

摘要没有密钥，易猜编号可被枚举。网关不要记录请求体。请检查幂等键、备注和上游日志是否另存明文。例如 [MCP 入口](mcp.md)沿用 `mcp:refund:<case_id>` 作为请求键，该字段在数据库中保存明文。

升级时先停入口、排空或暂停旧 worker、备份并核对未完成任务，再统一迁移数据库和更新 API、执行器及客户端。旧记录的摘要保持为空，跨身份去重不会追溯生效。升级前的请求应使用原身份、原键和原载荷重试，或按原任务 ID 查询。旧版 MCP 已提交的退款不能直接用新版自动补号重提，否则会发生键冲突。存在已占用编号时迁移拒绝降级。

恢复备份只能恢复快照中的占号。重新接单前，必须将快照之后的提交与上游工单、商户操作和回执核对，避免丢失记录造成重复支付。单一工作区中的去重不能保证跨数据库或跨商户恰好一次执行。

可复现实验见[三执行器并发验收](deployment.md#多人并发申请与审批)、[并发与权限测试](../tests/test_refund_reference.py)、[进程崩溃实验](../scripts/dispatch_drill.py)和[备份恢复实验](../scripts/restore_check.py)。
