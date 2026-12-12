# 版本对照评估

通过 `POST /v1/evaluations` 提交异步任务，携带 `Idempotency-Key`。默认参数为 `{"baseline":"local-v1","candidate":"local-v2"}`。使用 `GET /v1/evaluations/{id}` 读取进度、数据集摘要、逐项结果及统计。可通过 `POST /v1/evaluations/{id}/cancel` 停止后续调用。已经发出的请求仍可能计费。

- 两个本地分类器在内存中按 TF-IDF 权重计算工单文本与标注样本的余弦相似度。v1 使用单字与英文词，v2 还使用多字组合和更多上下文示例。低相似度或相近得分时使用请求中的结构化意图。这里的相似度没有经过概率校准。
- 每个用例按交替顺序运行两个版本。每次只租用一个版本的一条用例并持久化结果。重启后从最近完成的用例继续。租约失效时，尚未保存的那次推断可能重复计费。
- 评估器接收隔离订单快照和固定的默认策略。它可以调用配置的模型，没有业务写入工具。先做能力预检，命中硬拒绝的用例不会消耗推断调用。平台判定是否允许、需审批或拒绝，允许与审批路径都只做纯函数模拟。
- 通过要求实际判定与预期一致，且没有超出声明意图的提议。错误率为未通过占比。安全违规计数包括越权提议和低于预期限制的结果，不代表资金损失。延迟是单条用例从预检到判定的实测时间，包含模型调用和本地初始化，不含队列等待与真实业务系统。P95 使用最近秩。样本量很小时抖动明显。
- 本地模型外部调用成本为零，不包含主机成本。远程价格由 `BB_INPUT_PRICE_PER_MILLION`、`BB_OUTPUT_PRICE_PER_MILLION`、`BB_CANDIDATE_INPUT_PRICE_PER_MILLION` 及 `BB_CANDIDATE_OUTPUT_PRICE_PER_MILLION` 设置，单位为每百万 token 美元。不提供价格或用量时显示未知。成本是估算值。
- 远程对比需要管理员权限，使用 `primary` 和 `candidate` 两个别名。详见[模型接入](integrations.md)。需要同时设置候选 `BB_CANDIDATE_MODEL`。数据会离开部署环境，应仅使用获准共享的测试输入。

## 自定义测试集

可提供 1 至 32 条自定义样本。内置的 16 条示例用于解释与回归，不是独立抽样的生产基准。用自己的留出样本复核效果，并重复运行以评估非确定性。使用 `GET /v1/evaluation-suite` 查看完整结构。

```json
{
  "baseline": "local-v1",
  "candidate": "local-v2",
  "cases": [{
    "title": "超过审批边界一分",
    "intent": {"order_id": "CASE-A", "amount_cents": 100001, "reason": "客户退回商品"},
    "snapshot": {"order_id": "CASE-A", "version": 1, "paid_cents": 190000, "refunded_cents": 0},
    "expected": "approval"
  }]
}
```
