import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { scan } from './scan'

const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const metric = (page: Page, title: string) =>
  page
    .locator('.sl-compare tr')
    .filter({ has: page.getByRole('rowheader', { name: title, exact: true }) })
    .locator('td')
async function evidence(page: Page, button: string) {
  const download = page.waitForEvent('download')
  await btn(page, button).click()
  return JSON.parse(await readFile(await (await download).path(), 'utf8'))
}
async function inspectWidth(page: Page) {
  for (const width of [1280, 1024, 905, 768, 393, 340]) {
    await page.setViewportSize({ width, height: 842 })
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), {
        message: `Overflow at ${width}px`,
      })
      .toBeLessThanOrEqual(0)
  }
  await page.setViewportSize({ width: 1366, height: 900 })
}
async function launch(page: Page) {
  await page.goto('/#agents')
  await btn(page, '运行 fulfillment').click()
  await page.getByLabel('申请件数').fill('4')
  await btn(page, '开始执行').click()
  await expect(btn(page, '审核库存预留')).toBeVisible()
  const id = page.url().split('/').at(-1)!
  await page.getByRole('link', { name: '时间回放' }).click()
  await expect(page.locator('.event-detail')).toContainText('创建 Agent 会话')
  return id
}

test('point-in-time refund preview compares a policy and leased recovery without disturbing the pending order', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '等待人工审批' })).toBeVisible()
  const id = await page.locator('.run-picker select').inputValue()
  const original = async () => await (await page.request.get('/v1/runs/' + id)).json()
  const before = await original()
  await btn(page, '时间回放').click()
  await expect(btn(page, '创建模拟分支')).toBeDisabled()
  await page.locator('.timeline button').filter({ hasText: 'order.read' }).click()
  const { frame, events, through } = await evidence(page, '导出此时记录')
  expect(events.at(-1).hash).toBe(through.hash)
  expect(events.map((item: { kind: string }) => item.kind)).toEqual(['run.queued', 'order.read'])
  expect(frame).toMatchObject({
    status: 'running',
    decision: null,
    proposal: null,
    approval_id: null,
    receipt: null,
    output: null,
  })
  await btn(page, '证据').click()
  await expect(page.locator('.tm-proof')).toContainText(through.hash)
  await btn(page, '创建模拟分支').click()
  await expect(page).toHaveURL(new RegExp('at=' + through.sequence + '&hash=' + through.hash))
  await btn(page, '自动额度覆盖本单').click()
  await page.getByLabel('实验名称').fill('高额退款 · 失联接管')
  await page.getByLabel('故障注入').selectOption('lease_loss')
  await expect(page.locator('.sl-forecast .badge')).toHaveText(['需审批', '允许'])
  await scan(page, 'preview')
  await inspectWidth(page)
  await btn(page, '运行两个分支').click()
  await expect(metric(page, '结果核验')).toHaveText(['已核验', '已核验'])
  await expect(metric(page, '权限判定')).toHaveText(['需审批', '允许'])
  await expect(metric(page, '重试 / 恢复')).toHaveText(['0 / 0 次', '0 / 1 次'])
  await expect(metric(page, '权限判定').first().locator('..')).toHaveClass(/changed/)
  const results = await evidence(page, '导出报告')
  expect(results[0].input_hash).toBe(results[1].input_hash)
  expect(results[1]).toMatchObject({ source: id, event: through, depth: 1, recoveries: 1, model: 'local-v2' })
  await scan(page, 'compare')
  await inspectWidth(page)
  await page.locator('.sl-compare thead a').last().click()
  await expect(page.locator('.sl-ancestry')).toBeVisible()
  await expect(page.locator('.sl-scenario')).toContainText('分支深度 1')
  await scan(page, 'branch')
  await inspectWidth(page)
  await page.locator('.sl-scenario').getByRole('link', { name: '回放此分支' }).click()
  await page.locator('.tm-jump').click()
  await expect(page.locator('.tm-detail h3')).toHaveText('演练执行器失联')
  await page.locator('.tm-jump').click()
  await expect(page.locator('.tm-detail h3')).toHaveText('恢复中断任务')
  await page.getByRole('slider').press('End')
  await btn(page, '创建模拟分支').click()
  await page.getByRole('radio', { name: /单一分支/ }).check()
  await btn(page, '低于本单硬上限').click()
  await expect(page.locator('.sl-forecast .badge')).toHaveText(['需审批', '拒绝'])
  await btn(page, '运行模拟分支').click()
  await expect(page.locator('.sl-scenario')).toContainText('分支深度 2')
  await expect(metric(page, '权限判定')).toHaveText(['拒绝'])
  await expect(page.locator('.sl-log .sl-row')).toHaveCount(3)
  await page.getByRole('checkbox').nth(0).check()
  await page.getByRole('checkbox').nth(1).check()
  await page.getByRole('checkbox').nth(2).check()
  await page.getByRole('button', { name: '对比分支 · 3/3' }).click()
  await expect(metric(page, '权限判定')).toHaveText(['拒绝', '允许', '需审批'])
  expect(await original()).toEqual(before)
  expect(errors).toEqual([])
})

test('a session recording exposes no future results and replays a paired stock experiment from search', async ({
  page,
}) => {
  const id = await launch(page)
  const state = async () => await (await page.request.get('/v1/runtime/sessions/' + id)).json()
  const stock = async () => await (await page.request.get('/v1/runtime/inventory')).json()
  const initial = await state()
  const ledger = await stock()
  const opening = await evidence(page, '导出此时记录')
  expect(opening.events).toHaveLength(1)
  expect(opening.frame).toMatchObject({
    count: 0,
    history: [],
    spent: 0,
    review: null,
    pending: null,
    result: null,
    events: [opening.through.sequence],
  })
  await expect(page.locator('.rt-node.done')).toHaveCount(0)
  await expect(btn(page, '创建模拟分支')).toBeDisabled()
  await page.getByRole('slider').press('End')
  await expect(page.locator('.tm-stage .rt-node.waiting')).toHaveCount(1)
  await expect(page.locator('.tm-stage .rt-node.done')).toHaveCount(3)
  await page.setViewportSize({ width: 375, height: 812 })
  await expect(page.locator('.timeline [aria-current]')).toBeInViewport()
  await page.setViewportSize({ width: 1366, height: 900 })
  await scan(page, 'session-history')
  await inspectWidth(page)
  await btn(page, '创建模拟分支').click()
  await btn(page, '模拟缺货').click()
  await expect(page.locator('.sl-observations')).toContainText('设为 0 件')
  await page.getByLabel('最大步数').fill('1')
  await expect(page.locator('.sl-observations')).toContainText('当前限制会触发拦截')
  await page.getByLabel('最大步数').fill('4')
  await scan(page, 'session-builder')
  await btn(page, '运行两个分支').click()
  await expect(metric(page, '执行状态')).toHaveText(['已拦截', '已拦截'])
  await expect(metric(page, '执行消耗')).toHaveText(['5 单位', '3 单位'])
  await expect(metric(page, '调用顺序').first()).toContainText('运费试算')
  await expect(metric(page, '调用顺序').last()).not.toContainText('运费试算')
  await page.getByRole('button', { name: /只看差异/ }).click()
  await expect(metric(page, '输入摘要')).toHaveCount(0)
  await expect(metric(page, '执行消耗')).toHaveText(['5 单位', '3 单位'])
  await expect(page.locator('.sl-insight')).toContainText('2 个执行单位')
  expect(await stock()).toEqual(ledger)
  expect(await state()).toEqual(initial)
  await page.goto('/#time?kind=session')
  await page.getByLabel('记录环境').selectOption('live')
  await page.getByLabel('搜索历史记录').fill('SKU-1001')
  await expect(page.locator('a.tm-record[href="#time/session/' + id + '"]')).toBeVisible()
  await expect(page.locator('a.tm-record .badge.violet')).toHaveCount(0)
  await page.getByLabel('搜索历史记录').fill(id)
  await expect(page.locator('a.tm-record')).toHaveCount(1)
  await expect(page.locator('a.tm-record')).toHaveAttribute('href', '#time/session/' + id)
  await page.keyboard.press('Control+k')
  await page.getByLabel('快速查找运行').fill(id)
  await page.getByLabel('快速查找运行').press('Enter')
  await expect(page).toHaveURL(new RegExp('#agents/' + id + '$'))
  await expect(btn(page, '审核库存预留')).toBeVisible()
})

test('the builder never silently falls forward to another event when a pinned hash no longer matches', async ({
  page,
}) => {
  const id = await launch(page)
  await page.locator('.timeline button').filter({ hasText: 'runtime.observed' }).first().click()
  const { through } = await evidence(page, '导出此时记录')
  await btn(page, '创建模拟分支').click()
  await expect(btn(page, '模拟缺货')).toHaveCount(0)
  await expect(page.locator('.sl-observations')).toContainText('缺少必要读取结果')
  await page.getByRole('radio', { name: /单一分支/ }).check()
  await btn(page, '运行模拟分支').click()
  await expect(metric(page, '规则或原因')).toContainText('未访问线上工具')
  const broken = 'session/' + id + '?at=' + through.sequence + '&hash=' + '0'.repeat(64)
  await page.goto('/#time/' + broken)
  await expect(page.getByText(/序号或哈希与历史记录不匹配/)).toBeVisible()
  await page.goto('/#simulation/' + broken)
  await expect(page.getByText(/指定的事件或哈希不匹配/)).toBeVisible()
  await expect(page.locator('.sl-editor')).toHaveCount(0)
})

test('mobile history, keyboard scrubbing and replay speed keep the selected event in view', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '等待人工审批' })).toBeVisible()
  await page.goto('/#time')
  await expect(page.locator('a.tm-record').first()).toBeVisible()
  await inspectWidth(page)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.locator('a.tm-record').filter({ hasText: '待审批' }).first().click()
  const slider = page.getByRole('slider')
  await page.getByLabel('回放速度').selectOption('4')
  await btn(page, '播放回放').click()
  await expect(page.locator('.tm-detail')).toContainText('发起人工审批')
  await expect(btn(page, '播放回放')).toBeVisible()
  await expect(page.locator('.timeline [aria-current]')).toBeInViewport()
  await slider.press('Home')
  await expect(page.locator('.timeline [aria-current]')).toBeInViewport()
  await expect(page.locator('.tm-detail h3')).toHaveText('接收任务')
  await slider.press('ArrowRight')
  await expect(btn(page, '创建模拟分支')).toBeEnabled()
  await scan(page, 'mobile-recording')
  await btn(page, '创建模拟分支').click()
  await btn(page, '全部转审').click()
  await expect(page.locator('.sl-forecast')).toBeVisible()
  await scan(page, 'mobile-builder')
  await page.goto('/#simulation')
  await expect(page.locator('.tm-cover')).toContainText('同一份输入')
  await inspectWidth(page)
})
