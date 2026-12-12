# @agent-blackbox/sdk

Node.js 22+ 或支持 Fetch、AbortSignal.timeout 和 Web Streams 的浏览器。无运行时依赖。仓库私有期间使用本地 npm 包。

```sh
cd sdk/typescript
npm ci
npm pack
```

在使用方项目执行 `npm install /path/to/agent-blackbox-sdk-0.1.0.tgz`。

```ts
import { Blackbox } from '@agent-blackbox/sdk'

const client = new Blackbox({ baseUrl: 'http://127.0.0.1:8787', demo: true })
const job = await client.refund('ORD-7829', 500_000, { key: 'ticket-42:refund' })
const result = await client.wait(job.id)
console.log(result.status, result.approval_id)
```

自托管使用 `token` 替换 `demo`。令牌只从受信任的服务端环境注入。金额单位为分，重试相同业务请求时保留 `key`。收到待审批或待核对状态后等待独立处理。订阅事件时使用 `for await (const item of client.stream({after, signal}))`，断线后用最后收到的 sequence 恢复。

`await client.searchRuns({ q: 'ORD-7829', sandbox: false, limit: 10 })` 返回 `items` 和 `next_cursor`。保留查询条件并传入 `before: page.next_cursor` 读取下一页，遇到 `null` 时停止。搜索文本只进入 POST 正文。

`client.events({runId, after, through, search})` 读取一页。`for await (const item of client.history({runId}))` 按时间顺序读取截至开始时最后一个可见序号的完整历史。筛选后的序号不一定连续。

## 评估与发布检查

使用 `await client.refundBudget()` 查询[跨订单用量与未决预占](../../docs/refund-budgets.md)。类型 `BudgetReport` 的 `workspace` 和 `agents` 按人民币分报告金额。已启用预算时，请在 `updatePolicy` 中保留 `refund_budget`。

[在线模型验证](../../docs/evaluations.md#让评估结果约束远程模型)使用 `await client.modelRelease()` 查看当前工作区的强制检查状态。管理员可用 `await client.releasePin(evaluationId, { max_age_seconds: 86400 })` 导出待审核的配置提案。激活需要另行更改部署配置。

可使用 `evaluationSuite()` 读取用例，`evaluate({ key, cases, policy })` 提交隔离评估，`evaluation(id)` 轮询，`cancelEvaluation(id)` 停止后续调用。对已完成的报告执行[发布检查](../../docs/evaluations.md#在-ci-中设置发布条件)。

```ts
const gate = await client.gate(evaluationId, { min_success_rate: 0.95, max_regressions: 0 })
if (!gate.passed) {
  console.error(gate.checks.filter(check => !check.passed))
  process.exitCode = 3
}
```

## Webhook

在受信任的服务端调用 `await verifyWebhook({ headers, body, secret, tenant })`，传入原始 Uint8Array 和来自可信配置的预期租户。验签成功后按 `deliveryId` 持久化去重。请勿把共享密钥发送到浏览器。管理员可使用 `await client.deliveries({ state: 'dead', limit: 50 })` 与 `await client.retryDelivery(deliveryId)`。详见[接收与重试](../../docs/integrations.md#webhook)。
