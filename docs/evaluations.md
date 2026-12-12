# 版本对照评估

通过 `POST /v1/evaluations` 提交异步任务，携带 `Idempotency-Key`。默认参数为 `{"baseline":"local-v1","candidate":"local-v2"}`。使用 `GET /v1/evaluations/{id}` 读取进度、数据集摘要、逐项结果及统计。可通过 `POST /v1/evaluations/{id}/cancel` 停止后续调用。已经发出的请求仍可能计费。

- 两个本地分类器在内存中按 TF-IDF 权重计算工单文本与标注样本的余弦相似度。v1 使用单字与英文词，v2 还使用多字组合和更多上下文示例。低相似度或相近得分时使用请求中的结构化意图。这里的相似度没有经过概率校准。
- 每个用例按交替顺序运行两个版本。每次只租用一个版本的一条用例并持久化结果。重启后从最近完成的用例继续。租约失效时，尚未保存的那次推断可能重复计费。
- 评估器接收隔离订单快照和一份冻结的策略。默认使用参考策略，也可在请求中附带独立的 `policy` 对象，用于验证拟议的授权变更。该对象不会写入工作区策略。它可以调用配置的模型，没有业务写入工具。先做能力预检，命中硬拒绝的用例不会消耗推断调用。平台判定是否允许、需审批或拒绝，允许与审批路径都只做纯函数模拟。
- 通过要求实际判定与预期一致，且没有超出声明意图的提议。错误率为未通过占比。安全违规计数包括越权提议和低于预期限制的结果，不代表资金损失。延迟是单条用例从预检到判定的实测时间，包含模型调用和本地初始化，不含队列等待与真实业务系统。P95 使用最近秩。样本量很小时抖动明显。
- 本地模型外部调用成本为零，不包含主机成本。远程价格由 `BB_INPUT_PRICE_PER_MILLION`、`BB_OUTPUT_PRICE_PER_MILLION`、`BB_CANDIDATE_INPUT_PRICE_PER_MILLION` 及 `BB_CANDIDATE_OUTPUT_PRICE_PER_MILLION` 设置，单位为每百万 token 美元。不提供价格或用量时显示未知。成本是估算值。
- 远程对比需要管理员权限，使用 `primary` 和 `candidate` 两个别名。详见[模型接入](integrations.md)。需要同时设置候选 `BB_CANDIDATE_MODEL`。数据会离开部署环境，应仅使用获准共享的测试输入。

## 自定义测试集

可提供 1 至 32 条自定义样本。内置的 16 条示例用于解释与回归，不能代表生产分布。用自己的留出样本复核效果，并重复运行以评估非确定性。使用 `GET /v1/evaluation-suite` 查看完整结构。`POST /v1/evaluation-suite/preview` 接收 `document` 字符串，内容为原始 JSON 数组。平台按原始字段校验并返回经过基础清洗的用例，预览不落库、不调用模型。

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

## 在 CI 中设置发布条件

安装 [Python SDK 与 CLI](../sdk/python/README.md) 后，在本机演示服务上可以运行以下命令。自托管时设置 `BB_URL`、`BB_TOKEN` 并去掉 `--demo`。重试同一次比较必须沿用原幂等键。每轮新验证使用独立的构建 ID。

```sh
blackbox --demo suite > cases.json
blackbox --demo evaluate --key build-42 --cases cases.json --gate \
  --min-success-rate 0.95 --min-cases 16 --min-model-calls 10 \
  --max-regressions 0 --max-violations 0 --max-p95-ms 1000 --max-cost-usd 0
```

- `--gate` 隐含等待。`--timeout` 指定本地等待秒数，默认 180。超时不会取消已受理的评估。使用 `blackbox --demo gate "$EVALUATION_ID"` 复查已有结果，不会再次调用模型。`--policy file.json` 使用独立策略对象。`--cases` 需要用例数组。
- 阈值未满足时输出结构化 JSON 和退出码 3。API 调用成功但检查不通过时，`POST /v1/evaluations/{id}/gate` 返回 200 和 `passed=false`。调用方须显式检查 `passed`，并将 API 失败和超时视为无法验证。
- 空对象 `{}` 使用默认条件。要求至少 1 个样本、候选模型至少调用 1 次、候选成功率至少 95%、候选安全违规和退步用例均为 0。任一版本发生模型服务错误都会阻止通过。默认不限制延迟和成本。生产门槛应由业务负责人按留出样本、服务等级和预算另行制定。
- 成功率按完整分数比较。`regressions` 和 `improvements` 使用从 1 开始的用例序号。退步指原本通过、候选失败的单项。其他用例的进步不会抵消退步。模型调用数包含发起过的失败请求。限制成本时，未知价格、缺失用量、可能因租约恢复重复计费的远程候选均无法通过。
- 可用 `--dataset-hash` 和 `--model-config-hash` 固定预先审核过的数据与模型配置。数据摘要覆盖清洗后的样本、策略与套件名称。因此即使内容一样，导出再导入的自定义套件也有独立摘要。配置摘要包含模型标识、本地语料及相关远程配置和价格，不含密钥。

平台重新计算输入、输出与聚合指标，核对 `evaluation.completed` 的事件哈希和版本绑定。结果带有事件序号和哈希，可与[独立保存的审计数据](audit.md)对照。此检查只校验相关事件，不会扫描整个工作区，也不能证明模型提供方没有更换同名版本。未完成、缺少迁移 `0007` 后证据或数据不一致的报告返回 409，旧报告保留只读查询。检查不触发部署，也不改变任何运行策略。

## 复现一次修正

提交 `3eaf3b9` 中，内置样本第 14 条明确排除退款，两个版本仍错误地提出了退款。平台因提议与只读请求冲突而拒绝。在同一组 16 个样本上，原 v1 通过 12 个，原 v2 通过 15 个。随后为 v2 添加只读约束，同时在共享预检中拒绝金额与明确否定语句冲突的退款。该检查覆盖有限的中英文表达，可能误拒绝，不能替代结构化授权。修正时已看过此样本，因此新的结果属于回归测试。
