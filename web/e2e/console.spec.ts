import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

async function open(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '等待人工审批' })).toBeVisible()
  await expect(page.locator('.live')).toHaveText('实时连接')
  return errors
}

test('live graph, independent review, reload, timeline and fault replay', async ({ page }) => {
  const errors = await open(page)
  const original = await page.locator('.run-picker select').inputValue()
  const order = await page.locator('.inspector .inspector-order').innerText()
  await page.reload()
  await expect(page.locator('.run-picker select')).toHaveValue(original)
  await page.getByRole('button', { name: /支付记录.*已完成/ }).click()
  await expect(page.getByRole('dialog')).toContainText('¥8,500.00')
  await expect(page.getByRole('dialog')).toContainText('paid_cents')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '审核操作' }).click()
  await expect(page.getByRole('dialog')).toContainText('¥3,500')
  await page.getByLabel('审批意见').fill('已核对订单和付款记录')
  await page.getByRole('button', { name: '批准并继续' }).click()
  await expect(page.getByRole('heading', { name: '执行已核验' })).toBeVisible()
  await expect(page.locator('.node.approval.done')).toContainText('审批通过')
  await expect(page.locator('.inspector')).toContainText('¥5,000.00')
  await page.getByRole('button', { name: '时间回放' }).click()
  await expect(page.getByRole('heading', { name: '接收任务' })).toBeVisible()
  await expect(page.locator('.replay>.panel-head')).toContainText('排队中')
  await expect(page.locator('.node.result')).toHaveClass(/off/)
  await page.getByRole('button', { name: '下一步' }).click()
  await expect(page.locator('.event-detail')).toContainText('读取订单与支付记录')
  await page.getByRole('slider').focus()
  await page.keyboard.press('End')
  await expect(page.locator('.event-detail')).toContainText('结果核验完成')
  await page.getByRole('button', { name: '沙箱复测' }).click()
  await page.getByLabel('故障注入').selectOption('timeout_once')
  await page.getByRole('button', { name: '开始复测' }).click()
  await expect(page.getByRole('heading', { name: '沙箱复测完成' })).toBeVisible()
  await expect(page.getByText('重试次数').locator('..').locator('dd')).toHaveText('1')
  const orders = await (await page.request.get('/v1/orders')).json()
  expect(orders.find((item: { order_id: string }) => item.order_id === order).refunded_cents).toBe(500000)
  expect(errors).toEqual([])
})

test('time travel pins a different order balance before and after a new review', async ({ page }) => {
  const errors = await open(page)
  const source = await page.locator('.run-picker select').inputValue()
  const run = async (id: string) => (await page.request.get('/v1/runs/' + id)).json()
  const first = await run(source)
  const headers = { 'X-Blackbox-Client': 'console' }
  // An independent, low-value payment changes the order before the first reviewer decides.
  const small = await page.request.post('/v1/runs', {
    headers: { ...headers, 'Idempotency-Key': 'history-' + source },
    data: { intent: { order_id: first.intent.order_id, amount_cents: 12345 } },
  })
  expect(small.ok()).toBe(true)
  const second = await small.json()
  await expect.poll(async () => (await run(second.id)).status).toBe('succeeded')
  const approval = await page.request.post('/v1/approvals/' + first.approval_id + '/decision', {
    headers,
    data: { decision: 'approve', fingerprint: first.decision.fingerprint },
  })
  expect(approval.ok()).toBe(true)
  await expect
    .poll(async () => await run(source))
    .toMatchObject({ status: 'awaiting_approval', snapshot: { version: 2, refunded_cents: 12345 } })
  const events = await (await page.request.get('/v1/events?run_id=' + source)).json()
  const earlier = events.find((event: { kind: string }) => event.kind === 'order.read')
  const changed = events.find((event: { kind: string }) => event.kind === 'evidence.changed')
  // Both applications belong to the same run. Each evidence view must end at its own request.
  const requests = events.filter((e: { kind: string }) => e.kind === 'approval.requested')
  expect(requests).toHaveLength(2)
  await page.goto('/#approvals')
  const queue = page.locator('.approval-queue')
  await queue.getByRole('button', { name: '全部', exact: true }).click()
  const applications = queue.locator('.approval-card').filter({ hasText: first.intent.order_id })
  await expect(applications).toHaveCount(2)
  for (const [status, point, amount] of [
    ['已失效', requests[0], '¥8,500'],
    ['待审批', requests[1], '¥8,376.55'],
  ] as const) {
    await applications.filter({ hasText: status }).locator('.approval-summary').click()
    await expect(queue.locator('.evidence-balance')).toContainText(amount)
    await expect(queue.locator('.reg-event').last()).toHaveAttribute(
      'href',
      '#time/order/' + source + '?at=' + point.sequence + '&hash=' + point.hash,
    )
  }
  const modal = page.getByRole('dialog')
  const replay = page.getByRole('button', { name: '沙箱复测' })
  const label = page.getByRole('button', { name: '制作用例' })
  await page.goto('/#runs/' + source + '/replay')
  await expect(replay).toBeDisabled()
  await expect(label).toBeDisabled()
  await page.locator('.timeline button').filter({ hasText: 'evidence.changed' }).click()
  await replay.click()
  await expect(modal).toContainText('v2 · 事件 #' + changed.sequence)
  await expect(modal).toContainText('¥8,376.55')
  await page.keyboard.press('Escape')
  await page.locator('.timeline button').filter({ hasText: 'order.read' }).click()
  await label.click()
  await expect(modal).toContainText('v1 · 事件 #' + earlier.sequence)
  await expect(modal).toContainText('¥8,500.00')
  await page.keyboard.press('Escape')
  await replay.click()
  await expect(modal).toContainText('v1 · 事件 #' + earlier.sequence)
  await expect(modal).toContainText('¥8,500.00')
  const response = page.waitForResponse((r) => r.url().endsWith('/v1/runs/' + source + '/replay'))
  await modal.getByRole('button', { name: '开始复测' }).click()
  const fork = await response
  expect(fork.request().postDataJSON()).toEqual({
    fault: 'none',
    snapshot_event: { sequence: earlier.sequence, hash: earlier.hash },
  })
  const forked = await fork.json()
  await expect
    .poll(async () => await run(forked.id))
    .toMatchObject({
      status: 'succeeded',
      sandbox: true,
      source_run: source,
      snapshot: { version: 1 },
      simulation: { before_cents: 850000 },
    })
  expect(await run(source)).toMatchObject({ status: 'awaiting_approval', snapshot: { version: 2 } })
  const orders = await (await page.request.get('/v1/orders')).json()
  expect(
    orders.find((row: { order_id: string }) => row.order_id === first.intent.order_id).refunded_cents,
  ).toBe(12345)
  expect(errors).toEqual([])
})

test('reject and block, search, verify event chain, export', async ({ page }) => {
  const errors = await open(page)
  await page.getByRole('button', { name: '审核操作' }).click()
  await page.getByRole('button', { name: '拒绝', exact: true }).click()
  await expect(page.locator('.inspector')).toContainText('审批人拒绝了操作')
  await expect(page.locator('.node.approval.blocked')).toContainText('审批已拒绝')
  await expect(page.locator('.node.result.off small')).toHaveText('未执行')
  await page.getByRole('button', { name: '时间回放' }).click()
  await page.getByRole('slider').press('End')
  await expect(page.locator('.node.approval.blocked')).toContainText('审批已拒绝')
  await page.getByRole('slider').press('ArrowLeft')
  await expect(page.locator('.node.approval.waiting')).toContainText('等待处理')
  await expect(page.locator('.node.result.off small')).toHaveText('等待执行')
  await page.goto('/#overview')
  await page.getByRole('button', { name: '新建任务' }).click()
  await page.getByLabel('调用工具').selectOption('records.delete')
  await page.getByRole('button', { name: '提交任务' }).click()
  await expect(page.locator('.inspector')).toContainText('工具不在许可范围内')
  await expect(page.locator('.node.approval.off')).toContainText('操作已拦截')
  await expect(page.locator('.node.result.off small')).toHaveText('未执行')
  await page.keyboard.press('Control+k')
  const search = page.waitForRequest(
    (request) => request.url().endsWith('/v1/runs/search') && request.postDataJSON()?.q === 'ORD-4190',
  )
  await page.getByPlaceholder('搜索任务、订单号、Agent 或运行 ID').fill('ORD-4190')
  await page.keyboard.press('Enter')
  expect((await search).method()).toBe('POST')
  await expect(page.locator('.section-toolbar')).toContainText('ORD-4190')
  await page.getByRole('link', { name: '审计日志' }).click()
  await page.getByRole('button', { name: '校验完整性' }).click()
  await expect(page.getByText('哈希链校验通过', { exact: false })).toBeVisible()
  const checkpoint = page.waitForEvent('download')
  await page.getByRole('button', { name: '保存校验摘要' }).click()
  const saved = JSON.parse(await readFile(await (await checkpoint).path(), 'utf-8'))
  const proof = await (await page.request.get('/v1/audit/verify')).json()
  expect(saved).toEqual({
    format: 'agent-blackbox-audit-v1',
    tenant: 'demo',
    sequence: proof.checked,
    hash: proof.hash,
  })
  const file = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出当前列表' }).click()
  expect((await file).suggestedFilename()).toBe('audit.json')
  expect(errors).toEqual([])
})

test('first visit waits for the browser sample and reload keeps it despite another pending run', async ({
  page,
}) => {
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/v1/demo/start', async (route) => {
    await held
    await route.continue()
  })
  const own = page.waitForResponse((r) => r.url().endsWith('/v1/demo/start'))
  await page.goto('/')
  await expect(page.getByText('正在准备本次演示订单')).toBeVisible()
  await expect(page.locator('.run-picker select')).toHaveCount(0)
  release()
  const current = await (await own).json()
  await expect(page.locator('.run-picker select')).toHaveValue(current.id)
  const another = await page.request.post('/v1/demo/start', {
    headers: { 'X-Blackbox-Client': 'console', 'Idempotency-Key': 'other-' + current.id },
  })
  const other = await another.json()
  expect(other.id).not.toBe(current.id)
  await expect
    .poll(async () => (await (await page.request.get('/v1/runs/' + other.id)).json()).status)
    .toBe('awaiting_approval')
  await page.reload()
  await expect(page.locator('.run-picker select')).toHaveValue(current.id)
  await expect(page.locator('.inspector')).toContainText(current.intent.order_id)
})

test('policy preview identifies a new automatic refund without publication', async ({ page }) => {
  const errors = await open(page)
  const source = await page.locator('.run-picker select').inputValue()
  await page.getByRole('link', { name: '安全策略' }).click()
  const before = await (await page.request.get('/v1/policy')).json()
  await page.getByLabel('自动退款上限').fill('5000')
  const pending = page.waitForResponse((r) => r.url().endsWith('/v1/policy/preview'))
  await page.getByRole('button', { name: '保存策略' }).click()
  const report = await (await pending).json()
  expect(report.newly_automatic).toBeGreaterThan(0)
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('策略影响预览')
  const row = dialog
    .locator('.impact-row.sample')
    .filter({ has: page.locator('a[href="#runs/' + source + '/replay"]') })
  await expect(row).toContainText('需审批')
  await expect(row).toContainText('允许')
  await expect(row).toContainText('放宽')
  await dialog.getByRole('button', { name: '显示全部' }).click()
  await expect(dialog.locator('.sample')).toHaveCount(report.examined)
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: '导出预览' }).click()
  const saved = JSON.parse(await readFile(await (await download).path(), 'utf8'))
  expect(saved).toEqual(report)
  expect(JSON.stringify(saved)).not.toContain('order_id')
  await page.setViewportSize({ width: 360, height: 780 })
  expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true)
  await dialog.getByRole('button', { name: '取消' }).click()
  expect(await (await page.request.get('/v1/policy')).json()).toEqual(before)
  expect((await (await page.request.get('/v1/runs/' + source)).json()).status).toBe('awaiting_approval')
  expect(errors).toEqual([])
})

test('policy changes, run evaluations and inspect evidence', async ({ page }) => {
  const errors = await open(page)
  await page.getByRole('link', { name: '安全策略' }).click()
  await page.getByLabel('自动退款上限').fill('800')
  const preview = page.waitForResponse((r) => r.url().endsWith('/v1/policy/preview'))
  await page.getByRole('button', { name: '保存策略' }).click()
  const proposed = await (await preview).json()
  const publication = page.waitForRequest((r) => r.url().endsWith('/v1/policy') && r.method() === 'PUT')
  await page.getByRole('button', { name: '确认生效' }).click()
  expect((await publication).postDataJSON().expected_hash).toBe(proposed.proposed_hash)
  await expect(page.locator('.panel-head h2')).toContainText('v2')
  await page.getByRole('button', { name: '暂停执行' }).click()
  await page.getByRole('button', { name: '确认生效' }).click()
  await expect(page.getByRole('button', { name: '新建任务' })).toBeDisabled()
  await page.getByRole('button', { name: '恢复执行' }).click()
  await page.getByRole('button', { name: '确认生效' }).click()
  await expect(page.getByRole('button', { name: '新建任务' })).toBeEnabled()
  await page.getByRole('link', { name: '评估实验室' }).click()
  await expect(page.locator('.compare-grid')).toContainText('75%')
  const before = await page.getByLabel('选择历史报告').inputValue()
  await page.getByRole('button', { name: '运行评估' }).click()
  await expect(page.getByLabel('选择历史报告')).not.toHaveValue(before)
  await expect(page.getByText('评估完成', { exact: true })).toBeVisible()
  await expect(page.locator('.compare-grid')).toContainText('100%')
  const matrix = page.getByRole('group', { name: '基线与候选判分矩阵' })
  await expect(matrix.getByRole('button')).toHaveCount(16)
  await page.getByRole('button', { name: '仅看未通过' }).click()
  await expect(matrix.getByRole('button')).toHaveCount(4)
  await matrix.getByRole('button', { name: /第 08 项，退款进度查询/ }).click()
  await expect(page.getByRole('dialog')).toContainText('plan.outside_intent')
  await page.keyboard.press('Escape')
  await expect(page.locator('tbody tr')).toHaveCount(4)
  await page.getByRole('table').getByText('退款进度查询', { exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('plan.outside_intent')
  expect(errors).toEqual([])
})

test('mobile navigation, visible approval, readable run status and no viewport overflow', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const errors = await open(page)
  await expect(page.locator('.inspector .btn')).toBeInViewport()
  await expect(page.locator('.runs-table .badge').first()).toBeVisible()
  expect(
    await page.locator('.runs-table').evaluate((el) => el.scrollWidth <= el.parentElement!.clientWidth),
  ).toBe(true)
  await page.getByRole('button', { name: '打开导航' }).click()
  await page.getByRole('link', { name: /审批中心/ }).click()
  await expect(page.getByRole('heading', { name: '审批队列' })).toBeVisible()
  await page.locator('.approval-card').first().getByRole('button', { name: '审核操作' }).click()
  await expect(page.getByRole('dialog')).toContainText('拟退款金额')
  await page.keyboard.press('Escape')
  for (const path of ['policies', 'lab', 'runs', 'settings', 'overview', 'audit']) {
    await page.goto('/#' + path)
    await expect(page.locator('main .panel').first()).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  }
  expect(errors).toEqual([])
})

test('per-agent grant editing, effective cap and read-only denial', async ({ page }) => {
  const errors = await open(page)
  await page.getByRole('link', { name: '安全策略' }).click()
  const roster = page.getByLabel('允许调用的 Agent')
  await roster.fill((await roster.inputValue()) + ', new-reader')
  await expect(page.getByLabel('new-reader 权限')).toHaveValue('read')
  await page.getByLabel('returns-desk 自动额度').fill('125')
  await page.getByLabel('returns-desk 硬上限').fill('100')
  await expect(page.getByRole('button', { name: '保存策略' })).toBeDisabled()
  await page.getByLabel('returns-desk 硬上限').fill('500')
  await page.getByRole('button', { name: '保存策略' }).click()
  await expect(page.getByRole('dialog')).toContainText('自动 ¥125 · 最高 ¥500')
  await page.getByRole('button', { name: '确认生效' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.reload()
  await expect(page.getByLabel('returns-desk 自动额度')).toHaveValue('125')
  await page.getByRole('button', { name: '新建任务' }).click()
  await page.getByLabel('执行 Agent').selectOption('returns-desk')
  await page.getByLabel('退款金额').fill('125.01')
  await expect(page.getByRole('dialog')).toContainText('预计触发人工审批')
  await page.getByRole('button', { name: '提交任务' }).click()
  await expect(page.locator('.inspector')).toContainText('累计退款超出自动额度 ¥125')
  await page.getByRole('button', { name: '新建任务' }).click()
  await page.getByLabel('执行 Agent').selectOption('new-reader')
  await expect(page.getByRole('dialog')).toContainText('此 Agent 仅可查询订单')
  const request = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/v1/runs'))
  await page.getByRole('button', { name: '提交任务' }).click()
  const current = (await (await request).json()).id
  await expect(page.locator('.inspector')).toContainText('此 Agent 仅可查询订单')
  await page.getByRole('button', { name: /订单查询.*未执行/ }).click()
  await expect(page.getByRole('dialog')).toContainText('未读取业务数据')
  await page.keyboard.press('Escape')
  const proof = await (await page.request.get('/v1/runs/' + current)).json()
  expect(proof.status).toBe('blocked')
  expect(proof.snapshot).toBe(null)
  expect(proof.receipt).toBe(null)
  expect(errors).toEqual([])
})

test('import and preview a private test suite, then check and export release evidence', async ({ page }) => {
  const errors = await open(page)
  await page.getByRole('link', { name: '评估实验室' }).click()
  const picker = page.getByRole('button', { name: '配置测试集' })
  const before = await page.getByLabel('选择历史报告').inputValue()
  await picker.click()
  const modal = page.getByRole('dialog')
  const file = page.getByLabel('测试集文件')
  const suite = [
    {
      title: '工单 A · 核对退款边界',
      intent: { order_id: 'LAB-A', reason: '请原路退款给 test@example.org', amount_cents: 100001 },
      snapshot: { order_id: 'LAB-A', version: 1, paid_cents: 300000, refunded_cents: 0 },
      expected: 'approval',
    },
  ]
  const choose = async (data: string) => {
    await file.setInputFiles({ name: 'cases.json', mimeType: 'application/json', buffer: Buffer.from(data) })
    await expect(modal.locator('textarea')).toHaveValue(data)
    await modal.getByRole('button', { name: '校验并预览' }).click()
  }
  await choose('[{"title":"A","title":"B"}]')
  await expect(modal.getByRole('alert')).toContainText('重复字段')
  await choose(JSON.stringify(suite))
  await expect(modal.locator('.suite-summary')).toContainText('1 个用例')
  await modal.getByText('工单 A · 核对退款边界', { exact: true }).click()
  await expect(modal).toContainText('[email]')
  await expect(modal).not.toContainText('test@example.org')
  await modal.getByLabel('实验策略').selectOption('workspace')
  await modal.getByRole('button', { name: '使用测试集' }).click()
  await expect(picker).toContainText('自定义测试集 · 1 项')
  await expect(page.getByLabel('选择历史报告')).toHaveValue(before)
  await page.getByRole('button', { name: '运行评估' }).click()
  await expect(page.getByLabel('选择历史报告')).not.toHaveValue(before)
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await expect(page.getByText('评估完成', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '发布检查' }).click()
  await modal.getByLabel('最少用例').fill('2')
  await modal.getByRole('button', { name: '执行检查' }).click()
  await expect(modal.getByRole('status')).toContainText('未通过发布检查')
  await expect(modal.locator('.failed')).toContainText('用例数')
  await modal.getByLabel('最少用例').fill('1')
  await expect(modal.getByRole('status')).toHaveCount(0)
  await modal.getByRole('button', { name: '执行检查' }).click()
  await expect(modal.getByRole('status')).toContainText('符合发布条件')
  const done = page.waitForEvent('download')
  await modal.getByRole('button', { name: '导出检查' }).click()
  const evidence = JSON.parse(await readFile(await (await done).path(), 'utf8'))
  expect(evidence.passed).toBe(true)
  expect(evidence.event_hash).toMatch(/^[a-f0-9]{64}$/)
  expect(evidence.evaluation_id).toBe(await page.getByLabel('选择历史报告').inputValue())
  await page.setViewportSize({ width: 360, height: 740 })
  expect(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '发布检查', exact: true })).toBeFocused()
  await picker.click()
  await expect(modal.locator('.suite-summary')).toContainText('1 个用例')
  expect(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  expect(errors).toEqual([])
})

test('audit search reaches older pages and does not treat event text as an SSE control frame', async ({
  page,
}) => {
  const errors = await open(page)
  const headers = { 'X-Blackbox-Client': 'console' }
  // Use real non-writing runs. Deliberately include the SSE control word in a business reason.
  for (let i = 0; i < 13; i++) {
    const result = await page.request.post('/v1/runs', {
      headers: { ...headers, 'Idempotency-Key': 'audit-page-' + i },
      data: {
        sandbox: true,
        intent: { order_id: 'ORD-7829', tool: 'orders.lookup', reason: 'event: revoked 查询订单' },
      },
    })
    expect(result.ok()).toBe(true)
  }
  await page.getByRole('link', { name: '审计日志' }).click()
  await expect(page.getByRole('button', { name: '下一页' })).toBeEnabled()
  await page.getByRole('button', { name: '下一页' }).click()
  await expect(page.getByText('第 2 页')).toBeVisible()
  const query = page.getByLabel('搜索全部审计事件')
  await query.fill('#1')
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await expect(page.locator('tbody tr')).toContainText('#1')
  await query.fill('接收任务')
  await expect(page.locator('tbody tr').first()).toContainText('run.queued')
  await expect(page.locator('.live')).toHaveText('实时连接')
  expect(errors).toEqual([])
})

test('rolling budget blocks the next order after an exact-cent refund and requires explicit removal', async ({
  page,
}) => {
  const errors = await open(page)
  const modal = page.getByRole('dialog')
  const policy = page.getByRole('link', { name: '安全策略' })
  const budgetButton = page.getByRole('button', { name: /退款预算/ })
  const agent = 'budget-test'
  await policy.click()
  const names = page.getByLabel('允许调用的 Agent')
  await names.fill((await names.inputValue()) + ', ' + agent)
  await page.getByLabel(agent + ' 权限').selectOption('inherit')
  await budgetButton.click()
  const workspaceCap = modal.getByLabel('工作区 24 小时上限')
  const limit = modal.getByLabel(agent + ' 24 小时上限')
  const apply = modal.getByRole('button', { name: '应用到草稿' })
  await workspaceCap.fill('100000')
  expect(
    await modal.locator('.budget-row').evaluateAll((rows) => {
      const first = rows[0].getBoundingClientRect()
      return rows.every((row) => Math.abs(row.getBoundingClientRect().x - first.x) < 1)
    }),
  ).toBe(true)
  await limit.fill('100.011')
  await expect(apply).toBeDisabled()
  await limit.fill('100.01')
  await page.setViewportSize({ width: 360, height: 740 })
  expect(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.setViewportSize({ width: 1366, height: 900 })
  await apply.click()
  const save = page.getByRole('button', { name: '保存策略' })
  await save.click()
  await expect(modal).toContainText('¥100.01')
  await modal.getByRole('button', { name: '确认生效' }).click()
  await expect(modal).toHaveCount(0)
  await page.reload()
  await budgetButton.click()
  await expect(limit).toHaveValue('100.01')
  await page.keyboard.press('Escape')
  const create = page.getByRole('button', { name: '新建任务' })
  async function submit(order: string, amount: string) {
    await create.click()
    await modal.getByLabel('执行 Agent').selectOption(agent)
    await modal.getByPlaceholder('输入订单编号').fill(order)
    await modal.getByLabel('退款金额').fill(amount)
  }
  await submit('ORD-7829', '100.01')
  await expect(modal).toContainText('当前 24 小时可用预算 ¥100.01')
  await modal.getByRole('button', { name: '提交任务' }).click()
  await expect(page.getByRole('heading', { name: '执行已核验' })).toBeVisible()
  await submit('ORD-9042', '0.01')
  await expect(modal).toContainText('预算不足')
  await modal.getByRole('button', { name: '提交任务' }).click()
  await expect(page.locator('.inspector')).toContainText('此 Agent 的滚动 24 小时退款预算不足')
  const usage = await (await page.request.get('/v1/refund-budget')).json()
  expect(usage.agents[agent]).toEqual({
    limit_cents: 10001,
    remaining_cents: 0,
    reserved_cents: 0,
    confirmed_cents: 10001,
  })
  await policy.click()
  await budgetButton.click()
  await workspaceCap.clear()
  await limit.clear()
  await apply.click()
  await save.click()
  await expect(modal).toContainText('关闭工作区和所有 Agent')
  await modal.getByRole('button', { name: '确认生效' }).click()
  await expect(modal).toHaveCount(0)
  const after = await (await page.request.get('/v1/refund-budget')).json()
  expect(after.agents[agent].limit_cents).toBeNull()
  expect(after.agents[agent].confirmed_cents).toBe(10001)
  expect(errors).toEqual([])
})

test('turn an approved-size operation into a labelled case, merge v2 and evaluate exactly v1', async ({
  page,
}) => {
  const errors = await open(page)
  const id = await page.locator('.run-picker select').inputValue()
  const businessOrder = await page.locator('.inspector .inspector-order').innerText()
  const modal = page.getByRole('dialog')
  const versions = page.getByRole('button', { name: '版本库', exact: true })
  const label = async (title: string) => {
    await page.goto('/#runs/' + id + '/replay')
    await page.locator('.timeline button').nth(1).click()
    await page.getByRole('button', { name: '制作用例' }).click()
    await expect(modal.getByLabel('预期判定')).toHaveValue('')
    await expect(modal.getByLabel('测试说明')).toHaveValue('')
    await expect(modal.getByRole('button', { name: '前往实验室预览' })).toBeDisabled()
    await modal.getByLabel('用例标题').fill(title)
    await modal.getByLabel('预期判定').selectOption('approval')
    await modal.getByLabel('测试说明').fill('请将退货金额原路退回 test@example.org')
    await modal.getByRole('button', { name: '前往实验室预览' }).click()
    await expect(modal).toContainText('CASE-')
    await expect(modal).toContainText('[email]')
    await expect(modal).not.toContainText('test@example.org')
    await expect(modal).not.toContainText(businessOrder)
    await expect(modal).not.toContainText(id)
  }
  await label('高额订单')
  await modal.getByRole('button', { name: '保存版本' }).click()
  await modal.getByLabel('测试集名称').fill('回归组 · 售后审批')
  const created = page.waitForResponse((r) => r.url().endsWith('/v1/suites') && r.status() === 201)
  await modal.getByRole('button', { name: '确认保存' }).click()
  const first = await (await created).json()
  await expect(modal.locator('.library-hash')).toContainText(first.ref.content_hash)
  await modal.getByRole('button', { name: '使用测试集' }).click()
  await label('退款原路退回')
  await versions.click()
  await modal.getByRole('button', { name: '合并' }).first().click()
  await expect(modal.locator('.suite-summary')).toContainText('2 个用例')
  await modal.getByRole('button', { name: '保存版本' }).click()
  await expect(modal.getByLabel('保存方式')).toHaveValue('revision')
  await modal.getByRole('button', { name: '确认保存' }).click()
  await expect(modal.locator('.suite-summary')).toContainText('v2')
  await page.setViewportSize({ width: 360, height: 740 })
  await versions.click()
  await expect(modal).toContainText('回归组 · 售后审批')
  await modal.getByRole('button', { name: '版本', exact: true }).first().click()
  await expect(modal.locator('.library-item')).toHaveCount(2)
  expect(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await modal.locator('.library-item').filter({ hasText: 'v1' }).getByRole('button', { name: '载入' }).click()
  await expect(modal.locator('.suite-summary')).toContainText('1 个用例')
  expect(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await modal.getByRole('button', { name: '使用测试集' }).click()
  await page.setViewportSize({ width: 1366, height: 900 })
  const submitted = page.waitForRequest((r) => r.url().endsWith('/v1/evaluations') && r.method() === 'POST')
  await page.getByRole('button', { name: '运行评估' }).click()
  const body = (await submitted).postDataJSON()
  expect(body.suite_ref).toEqual(first.ref)
  expect(body).not.toHaveProperty('cases')
  await expect(page.locator('.report-foot')).toContainText('v1 · 1 个用例')
  expect((await (await page.request.get('/v1/runs/' + id)).json()).status).toBe('awaiting_approval')
  expect(errors).toEqual([])
})

test('run history seeks across pages, clears cursors on filter changes and keeps orders out of URLs', async ({
  page,
}) => {
  const urls: string[] = []
  page.on('request', (req) => urls.push(req.url()))
  await page.goto('/#runs')
  const prefix = 'history-' + crypto.randomUUID().slice(0, 8)
  const submit = async (i: number) => {
    const response = await page.request.post('/v1/runs', {
      headers: { 'X-Blackbox-Client': 'console', 'Idempotency-Key': prefix + '-' + i },
      data: {
        sandbox: true,
        intent: { order_id: 'ORD-7829', tool: 'orders.lookup', reason: prefix + '-' + i },
      },
    })
    expect(response.ok()).toBe(true)
    return (await response.json()).id
  }
  const first = await submit(0)
  for (let i = 1; i < 26; i++) await submit(i)
  const search = page.getByLabel('搜索全部运行')
  await search.fill(prefix)
  const rows = page.locator('.runs-table tbody tr')
  await expect(rows).toHaveCount(25)
  await page.getByRole('button', { name: '下一页' }).click()
  await expect(rows).toHaveCount(1)
  await expect(page.getByText('第 2 页')).toBeVisible()
  await submit(26)
  await search.fill(first)
  await expect(page.getByText('第 2 页')).toHaveCount(0)
  await expect(rows).toHaveCount(1)
  await page.getByLabel('执行环境').selectOption('false')
  await expect(page.getByText('没有符合条件的运行记录')).toBeVisible()
  await page.getByLabel('执行环境').selectOption('true')
  await expect(rows).toHaveCount(1)
  await search.fill('ORD-7829')
  await expect(rows).toHaveCount(25)
  expect(urls.some((url) => url.includes('ORD-7829') || url.includes(prefix))).toBe(false)
  expect(urls.some((url) => url.includes('/events/stream?mode=cursor'))).toBe(true)
})

test('require a workspace reference, block a handover duplicate and resolve its original approval', async ({
  page,
}) => {
  const errors = await open(page)
  const ref = 'refund-' + (await page.locator('.run-picker select').inputValue())
  const urls: string[] = []
  page.on('request', (r) => urls.push(r.url()))
  await page.getByRole('link', { name: '安全策略' }).click()
  const control = page.getByLabel('退款业务号')
  await control.selectOption('required')
  await page.getByRole('button', { name: '保存策略' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('无业务号退款')
  await dialog.getByRole('button', { name: '确认生效' }).click()
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await expect(control).toHaveValue('required')
  await page.getByRole('link', { name: '运行总览' }).first().click()
  const create = page.getByRole('button', { name: '新建任务' })
  const submit = dialog.getByRole('button', { name: '提交任务' })
  const input = dialog.getByLabel('退款业务号')
  await create.click()
  await expect(submit).toBeDisabled()
  await input.fill('not valid')
  await expect(submit).toBeDisabled()
  await input.fill(ref)
  await expect(submit).toBeEnabled()
  await page.setViewportSize({ width: 360, height: 780 })
  expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true)
  await page.setViewportSize({ width: 1366, height: 900 })
  const post = page.waitForResponse((r) => r.url().endsWith('/v1/runs') && r.request().method() === 'POST')
  await submit.click()
  const original = await (await post).json()
  expect(original.refund_reference_hash).toMatch(/^[a-f0-9]{64}$/)
  await expect(page.locator('.run-picker select')).toHaveValue(original.id)
  await expect(page.getByRole('heading', { name: '等待人工审批' })).toBeVisible()
  await create.click()
  await input.fill(ref)
  await submit.click()
  await expect(dialog).toContainText('该业务号已受理')
  const resolved = page.waitForResponse((r) => r.url().endsWith('/v1/refunds/resolve'))
  await dialog.getByRole('button', { name: '查询原任务' }).click()
  expect((await (await resolved).json()).id).toBe(original.id)
  await page.getByRole('button', { name: '审核操作' }).click()
  await expect(dialog).toContainText(original.refund_reference_hash.slice(0, 12))
  await dialog.getByRole('button', { name: '拒绝', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(urls.every((url) => !url.includes(ref))).toBe(true)
  expect(errors).toEqual([])
})
