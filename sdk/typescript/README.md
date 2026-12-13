# @agent-blackbox/sdk

[Quick start](../../README.md) · [Node.js controller](../../examples/runtime/controller.mjs) · [API](../../docs/api.md)

Build the local package with `npm ci` and `npm pack` in this directory. Install the resulting tarball in your client project. Use a supported Node.js runtime or a Fetch client with Web Streams and `AbortSignal.timeout`. Pass credentials only from a trusted server.

For a tool session, call `previewSession(spec)`, review its graph and budget, then pass `previewHash: plan.fingerprint` and a stable `key` to `startSession`. Keep the same principal, request and key for a retry. Inspect `waitSession` before deciding whether to review or reconcile. For offline verification of a Time Machine interval use the [Python CLI](../../docs/replay-verification.md).

## 中文使用说明

[通用 Agent 会话](../../docs/agent-runtime.md)支持 `runtimeCatalog`、`startSession`、`waitSession`、`propose` 和 `reviewSession`。参见[逐轮控制示例](../../examples/runtime/controller.mjs)。

用 `const plan = await bb.previewSession(spec)` [预检](../../docs/agent-runtime.md#启动前预检)，确认工具、预算与数据外发范围后使用 `await bb.startSession(spec, { key: 'task-1', previewHash: plan.fingerprint })` 锁定执行计划。

[会话洞察](../../docs/monitoring.md#从会话图表进入单次运行)使用 `sessionOperations('1h', {sandbox: false})`，再用 `searchSessions({created_from: stats.start, created_before: stats.end, sandbox: false})` 查看同一批记录。可选 `agent`、`target`、`model`、`source`、`status` 与 `before` 游标过滤。

[外部变更](../../docs/record-changes.md)处于 `needs_reconciliation` 时，操作员可用 `await bb.reconcileSession(id)` 重新读取原回执，不会再次派发变更。

用 `await bb.verifyAudit({sequence, hash})` [核对事件和完整工作区链](../../docs/audit.md#从一个时间点核对原始记录)。检查 `valid`，并保留 `matched_event` 与链头。旧服务若未确认此事件，SDK 会报 `audit.event_unverified`。

[通用模型发布检查](../../docs/runtime-release.md)使用 `await bb.runtimeReleases()`。管理员可用 `await bb.benchmarkReleasePin(id, { minCases: 4, maxAgeSeconds: 86400 })` 生成待审核的发布配置。导出配置不会修改部署。

从 0.3.2 开始，单次固定输入对照允许 1–16 个不同的历史提议。`sessionDecisions` 的 `scope` 提供[工具覆盖提示](../../docs/model-benchmarks.md#提交前找出缺少的工具)，没有提议时为 `null`。先核对 `plan.model_requests`，管理员确认后才可能产生远程请求，最多 32 次。会话回归仍为 1–8 个场景。

[固定输入模型对照](../../docs/model-benchmarks.md)支持 `sessionDecisions` 和 `previewBenchmark`。核对输入后使用 `await bb.startBenchmark(spec, {key: 'compare-1', previewHash: plan.preview_hash})`，再用 `waitBenchmark` 等待结果。远程预测还要求管理员明确设置 `allowRemote: true`。

[会话回归评估](../../docs/session-experiments.md)使用 `startExperiment` 成对提交并通过 `waitExperiment` 获取最终判分。`RuntimeExperimentSpec` 和 `RuntimeExperimentReport` 包含场景、门槛和证据引用的完整类型。

Node.js 22+ 或支持 Fetch、AbortSignal.timeout 和 Web Streams 的浏览器。无运行时依赖。从当前源码构建本地 npm 包。

```sh
cd sdk/typescript
npm ci
npm pack
```

在使用方项目执行 `npm install /path/to/agent-blackbox-sdk-0.3.2.tgz`。

```ts
import { Blackbox } from '@agent-blackbox/sdk'

const client = new Blackbox({ baseUrl: 'http://127.0.0.1:8787', demo: true })
const job = await client.refund('ORD-7829', 500_000, { key: 'ticket-42:refund', refundReference: 'RET-42' })
const result = await client.wait(job.id)
console.log(result.status, result.approval_id)
```

自托管使用 `token` 替换 `demo`。令牌只从受信任的服务端环境注入。金额单位为分，重试相同业务请求时保留 `key` 和原请求。交接后用 `await client.resolveRefund('RET-42')` 按[工作区退款业务号](../../docs/refund-references.md)查询。收到待审批或待核对状态后等待独立处理。订阅事件时使用 `for await (const item of client.stream({after, signal}))`，断线后用最后收到的 sequence 恢复。

管理员可用 `const {policy, revision} = await client.policy()` 获取当前版本。修改草稿后，`const report = await client.previewPolicy(policy, revision, 50)` 可查看[策略影响](../../docs/policy-preview.md)。核对后通过 `await client.updatePolicy(policy, revision, report.proposed_hash)` 发布。

`client.replay` 和 `client.caseFromRun` 支持可选的 `snapshotEvent`。传入 `order.read`、`evidence.changed` 或带 `data.snapshot` 的 `policy.blocked` 事件。SDK 只发送事件序号与哈希。省略时使用最近一次观察。更改引用要更换幂等键。

```ts
for await (const event of client.history({ runId: job.id })) {
  if (event.kind !== 'order.read') continue
  const fork = await client.replay(job.id, { key: 'ticket-42:first', snapshotEvent: event })
  console.log((await client.wait(fork.id)).snapshot)
  break
}
```

可从带快照的历史任务建立[版本化回归集](../../docs/evaluations.md#从历史任务建立回归集)。以下流程分开创建本地平台的草稿、保存版本与提交评估。检查测试输入后再保存和使用。

```ts
const item = await client.caseFromRun(job.id, {
  title: '高额退款', reason: '申请原路退回款项', expected: 'approval',
})
const saved = await client.createSuite('退货审批', [item], { key: 'save-v1' })
const first = await client.savedSuite(saved.ref.id, 1)
const experiment = await client.evaluate({ key: 'compare-v1', suiteRef: first.ref })
console.log(experiment.dataset.suite_ref)
```

`client.reviseSuite(id, cases, { parent: 1, key: 'save-v2' })` 追加新版本。`client.suites()` 返回每个测试集的最新版本，`client.suites({ id })` 列出该测试集的历史。两种列表都可使用 `before` 传入上一页末条的 `sequence` 继续查询。

`await client.searchRuns({ q: 'ORD-7829', sandbox: false, limit: 10 })` 返回 `items` 和 `next_cursor`。保留查询条件并传入 `before: page.next_cursor` 读取下一页，遇到 `null` 时停止。搜索文本只进入 POST 正文。

绑定 Agent 的凭据读取[受限执行轨迹](../../docs/api.md#机器身份的执行轨迹)，返回的 `projection` 为 `agent`。哈希指向完整审计原件。`client.events({runId, after, through, search})` 读取一页。`for await (const item of client.history({runId}))` 按时间顺序读取截至开始时最后一个可见序号的完整历史。筛选后的序号不一定连续。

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
