import { expect, test, type Page } from '@playwright/test'

const baseURL = 'https://localhost:18788'
// Only the disposable browser context accepts this test CA. The runtime
// verifies discovery, the authorization code exchange and JWKS over TLS.
test.use({ baseURL, ignoreHTTPSErrors: true, trace: 'off', screenshot: 'off', video: 'off' })

async function login(page: Page, role: string) {
  await page.goto(baseURL)
  await page.getByRole('link', { name: '使用单点登录' }).click()
  await page.getByRole('button', { name: role, exact: true }).click()
  await expect(page.getByRole('heading', { name: '运行总览' })).toBeVisible()
  const me = await (await page.request.get('/v1/me')).json()
  expect(me.role).toBe(role)
  const cookies = await page.context().cookies()
  const cookie = cookies.find((item) => item.name === 'bb_session')
  expect(Boolean(cookie?.secure && cookie.httpOnly && cookie.sameSite === 'Lax')).toBe(true)
  expect(cookies.some((item) => item.name === 'bb_login')).toBe(false)
  return me.subject as string
}

test('OIDC refuses missing and conflicting group mappings', async ({ page }) => {
  for (const role of ['unassigned', 'ambiguous']) {
    await page.goto('/')
    await page.getByRole('link', { name: '使用单点登录' }).click()
    const callback = page.waitForResponse((r) => new URL(r.url()).pathname === '/auth/callback')
    await page.getByRole('button', { name: role, exact: true }).click()
    expect((await callback).status()).toBe(403)
    expect((await page.request.get('/v1/me')).status()).toBe(401)
  }
})

test('two browser identities submit, review, verify and sign out independently', async ({
  page,
  browser,
}) => {
  const actor = await login(page, 'operator')
  const context = await browser.newContext({ baseURL, ignoreHTTPSErrors: true })
  try {
    const reviewer = await context.newPage()
    const approver = await login(reviewer, 'reviewer')
    expect(actor !== approver).toBe(true)
    await expect(reviewer.getByRole('button', { name: '新建任务' })).toHaveCount(0)
    await page.locator('.top-actions').getByRole('button', { name: '新建任务' }).click()
    await page.getByPlaceholder('输入订单编号').fill('ORD-7829')
    await page.getByRole('button', { name: '提交任务' }).click()
    await expect(page.getByRole('heading', { name: '等待人工审批' })).toBeVisible()
    await page.getByRole('button', { name: '查看审批依据' }).click()
    const readonly = page.getByRole('dialog')
    await expect(readonly).toContainText('提交人不能审批自己的任务')
    await expect(readonly).toContainText('¥3,500')
    await expect(readonly.getByRole('button', { name: '批准并继续' })).toHaveCount(0)
    await expect(readonly.getByRole('button', { name: '拒绝' })).toHaveCount(0)
    const pending = await (await page.request.get('/v1/approvals?state=pending')).json()
    const direct = await page.request.post('/v1/approvals/' + pending[0].id + '/decision', {
      headers: { Origin: baseURL, 'X-Blackbox-Client': 'console' },
      data: { decision: 'approve', fingerprint: pending[0].fingerprint },
    })
    expect(direct.status()).toBe(403)
    expect((await direct.json()).code).toBe('forbidden')
    await page.getByRole('button', { name: '关闭对话框' }).click()
    await reviewer.getByRole('link', { name: '审批中心' }).click()
    await reviewer.getByRole('button', { name: '审核操作' }).click()
    await expect(reviewer.getByRole('dialog')).toContainText('¥3,500')
    await reviewer.getByRole('button', { name: '批准并继续' }).click()
    await expect(page.getByRole('heading', { name: '执行已核验' })).toBeVisible()
    const orders = await (await reviewer.request.get('/v1/orders')).json()
    expect(orders.find((row: { order_id: string }) => row.order_id === 'ORD-7829').refunded_cents).toBe(
      500000,
    )
    await reviewer.getByRole('button', { name: '退出' }).click()
    await expect(reviewer.getByRole('heading', { name: '登录控制台' })).toBeVisible()
    expect((await reviewer.request.get('/v1/me')).status()).toBe(401)
    expect((await page.request.get('/v1/me')).status()).toBe(200)
  } finally {
    await context.close()
  }
})

test('admin scopes and revokes machine credentials, ends a viewer session and retries a historical dead letter', async ({
  page,
  browser,
}) => {
  await login(page, 'admin')
  const context = await browser.newContext({ baseURL, ignoreHTTPSErrors: true })
  try {
    const viewer = await context.newPage()
    const viewerId = await login(viewer, 'viewer')
    await viewer.getByRole('link', { name: '接入设置' }).click()
    await expect(viewer.getByRole('heading', { name: '开发者接入' })).toBeVisible()
    await expect(viewer.getByRole('button', { name: '创建令牌' })).toHaveCount(0)
    expect((await viewer.request.get('/v1/tokens?kind=session')).status()).toBe(403)

    await page.getByRole('link', { name: '接入设置' }).click()
    const snippet = page.locator('.code-block pre')
    await expect(snippet).toContainText('client.lookup')
    await page.getByRole('button', { name: 'TypeScript' }).click()
    await expect(snippet).toContainText('process.env.BB_TOKEN')
    await page.getByRole('button', { name: 'MCP', exact: true }).click()
    await expect(snippet).toContainText('BB_MCP_ALLOW_REFUNDS=0')

    const panel = page.getByRole('region', { name: '凭据管理' })
    await panel.getByRole('button', { name: '创建令牌' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('主体 ID').fill('service-test')
    await dialog.getByLabel('有效期').selectOption('3600')
    await expect(dialog.getByLabel('限制 Agent')).toHaveValue('refund-assistant')
    await dialog.getByRole('button', { name: '确认创建' }).click()
    const token = (await page.locator('.secret code').innerText()).trim()
    const headers = { Authorization: 'Bearer ' + token }
    const agent = await (await page.request.get('/v1/me', { headers })).json()
    expect(agent.agent).toBe('refund-assistant')
    expect((await page.request.get('/v1/overview', { headers })).status()).toBe(403)
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    const issued = await (await page.request.get('/v1/tokens?q=service-test')).json()
    expect(issued[0].expires_at - issued[0].created_at).toBe(3600000)
    expect(JSON.stringify(issued).includes(token)).toBe(false)
    await panel.getByRole('button', { name: '撤销' }).click()
    await dialog.getByRole('button', { name: '确认撤销' }).click()
    await expect(panel).toContainText('已撤销')
    await expect.poll(async () => (await page.request.get('/v1/me', { headers })).status()).toBe(401)

    await panel.getByRole('button', { name: '登录会话' }).click()
    await expect(panel).toContainText('当前登录')
    await panel.getByLabel('筛选凭据主体').fill(viewerId)
    await panel
      .getByRole('row')
      .filter({ hasText: viewerId })
      .getByRole('button', { name: '结束会话' })
      .click()
    await dialog.getByRole('button', { name: '确认结束' }).click()
    await expect.poll(async () => (await viewer.request.get('/v1/me')).status()).toBe(401)
    // The open event stream must end this session without a user reload.
    await expect(viewer.getByRole('heading', { name: '登录控制台' })).toBeVisible({ timeout: 8000 })

    const outbox = page.getByRole('region', { name: 'Webhook 投递' })
    await outbox.getByRole('button', { name: '下一页' }).click()
    await expect(outbox).toContainText('第 2 页')
    await outbox.getByLabel('投递状态').selectOption('dead')
    await expect(outbox).toContainText('http.503')
    const prior = await (await page.request.get('/v1/deliveries?state=dead')).json()
    expect(prior.length).toBe(1)
    await outbox.getByRole('button', { name: '重新投递' }).click()
    await expect(outbox).toContainText('没有符合条件的投递')
    await expect
      .poll(async () => {
        const deliveries = await (await page.request.get('/v1/deliveries?state=delivered')).json()
        return deliveries.some((i: { id: string }) => i.id === prior[0].id)
      })
      .toBe(true)
    expect((await (await page.request.get('/v1/audit/verify')).json()).valid).toBe(true)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('button', { name: 'TypeScript' }).click()
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true)
  } finally {
    await context.close()
  }
})

test('admin can evaluate a model and export an evidence proposal without activating the route', async ({
  page,
}) => {
  await login(page, 'admin')
  await page.getByRole('link', { name: '接入设置' }).click()
  await expect(page.getByText('尚未部署经审核的评估记录')).toBeVisible()
  await page.locator('.top-actions').getByRole('button', { name: '新建任务' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText(/远程模型暂停使用/)).toBeVisible()
  await expect(dialog.locator('option[value="remote"]')).toBeDisabled()
  await dialog.getByRole('button', { name: '取消' }).click()
  await page.getByRole('link', { name: '评估实验室' }).click()
  await page.getByLabel('候选版本').selectOption('candidate')
  await page.getByRole('button', { name: '运行评估' }).click()
  await expect(dialog).toContainText('fixture-router')
  await dialog.getByRole('button', { name: '确认运行' }).click()
  await expect(page.getByRole('button', { name: '发布检查' })).toBeVisible({ timeout: 30000 })
  await page.getByRole('button', { name: '发布检查' }).click()
  await expect(dialog.getByLabel(/最少候选调用/)).toHaveValue('10')
  await dialog.getByRole('button', { name: '执行检查' }).click()
  await expect(dialog.getByRole('status')).toContainText('符合发布条件')
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: '导出部署提案' }).click()
  const file = await download
  const chunks: Buffer[] = []
  for await (const chunk of await file.createReadStream()) chunks.push(chunk)
  const pin = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  expect(pin.max_age_seconds).toBe(604800)
  expect(pin.min_model_calls).toBe(10)
  expect(pin.event_hash).toMatch(/^[a-f0-9]{64}$/)
  const audit = await (await page.request.get('/v1/events?limit=200')).json()
  expect(
    audit.some(
      (e: { kind: string; hash: string }) => e.kind === 'evaluation.completed' && e.hash === pin.event_hash,
    ),
  ).toBe(true)
  const state = await (await page.request.get('/v1/model-release')).json()
  expect(state).toMatchObject({ allowed: false, required: true, state: 'pending', pin: null })
})
