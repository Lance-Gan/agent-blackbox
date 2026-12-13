import { expect, test, type Page } from '@playwright/test'
import { scan } from './scan'

const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click()

async function checkWidths(page: Page) {
  for (const width of [1440, 1180, 1041, 1024, 901, 768, 576, 393, 340]) {
    await page.setViewportSize({ width, height: 900 })
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth), {
        message: 'No overflow at ' + width,
      })
      .toBeLessThanOrEqual(0)
  }
  await page.setViewportSize({ width: 1440, height: 960 })
}

test('session overview follows committed events and joins the correct historical branch', async ({
  page,
}) => {
  test.setTimeout(90000)
  const errors: string[] = []
  const calls: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => calls.push(new URL(r.url()).pathname))
  await page.goto('/#overview/sessions')
  await expect(page.locator('.live-numbers')).toBeVisible()
  await expect(page.getByRole('button', { name: '新建会话' })).toBeVisible()
  if (await page.locator('.live-intro').count()) await scan(page, 'initial-session-overview')
  await press(page, '新建会话')
  await page.getByLabel('运行身份').selectOption('fulfillment')
  await page.getByLabel('目标工具').selectOption('inventory.reserve')
  await page.getByLabel('申请件数').fill('2')
  await press(page, '开始执行')
  // The previous session on the monitor can already be waiting for review.
  await expect(page).toHaveURL(/#agents\/ses_[a-f0-9]{32}$/)
  await expect(page.locator('.rt-gate')).toContainText('等待独立审批')
  const sid = page.url().split('/').at(-1)!
  const pinned = '/#overview/sessions?focus=' + sid
  await page.goto(pinned)
  await expect(page.locator('.live-card')).toContainText('等待独立审批')
  await expect(page.locator('.live-rail a')).toHaveCount(4)
  const register = page.locator('.live-card .event-register')
  await register.getByRole('button', { name: '展开全部' }).click()
  const observed = register.locator('.reg-event').filter({ hasText: 'runtime.observed' }).first()
  await observed.focus()
  await expect(page.locator('.rt-node[data-history]')).toHaveCount(1)
  await register.getByRole('button', { name: '只看最近 4 条' }).click()
  await expect(page.locator('.live-rail a')).toHaveCount(4)
  await expect(page.locator('.live-list .live-entry[aria-current]')).toHaveAttribute(
    'href',
    '#overview/sessions?focus=' + sid,
  )
  await checkWidths(page)
  await scan(page, 'session-monitor')
  await page.getByRole('button', { name: /库存查询.*已完成/ }).click()
  await expect(page.locator('.live-aside')).toContainText('可用库存')
  await page.setViewportSize({ width: 375, height: 800 })
  await scan(page, 'session-monitor-node')
  await press(page, '跟随执行')
  await page.setViewportSize({ width: 1440, height: 960 })
  const last = page.locator('.live-rail a').last()
  const hash = await last.getAttribute('href')
  expect(hash).toMatch(/^#time\/session\/ses_.+\?at=\d+&hash=[0-9a-f]{64}$/)
  await last.click()
  await expect(page.locator('.event-detail')).toContainText('请求工具写入审批')
  expect(page.url().endsWith(hash!)).toBe(true)
  await page.goto(pinned)
  await page.locator('.live-fork').click()
  await expect(page.locator('.sl-editor')).toBeVisible()
  await page.goto(pinned)
  await press(page, '审核库存预留')
  await press(page, '拒绝预留')
  await expect(page.locator('.live-card .badge').first()).toHaveText('已拒绝')
  await expect(page.locator('.live-rail a').last()).toContainText('拒绝工具审批')
  await page.getByRole('link', { name: '完整会话' }).click()
  await expect(page.locator('.rt-review-record')).toContainText('拒绝')
  await page.goto('/#overview/sessions?focus=invalid')
  await expect(page.getByText(/会话标识无效/)).toBeVisible()
  expect(calls).not.toContain('/v1/demo/start')
  await page.locator('.overview-choose a[href="#overview"]').click()
  await expect(page.locator('.watch')).toBeVisible()
  await page.locator('.overview-choose a[href="#overview/sessions"]').click()
  await expect(page.locator('.live-rail')).toBeVisible()
  await page.locator('.live-numbers a').first().click()
  await expect(page.getByLabel('会话环境')).toHaveValue('false')
  await expect(page.locator('.period-filter')).toContainText('提交时间')
  expect(errors).toEqual([])
})

test('a newly arriving session cannot replace the selected SDK turn', async ({ page }) => {
  await page.goto('/#agents')
  await press(page, '运行 stock-reader')
  const model = page.getByRole('dialog').getByRole('combobox', { name: '规划方式', exact: true })
  await model.selectOption('sdk')
  await expect(model).toHaveValue('sdk')
  await press(page, '开始执行')
  await expect(page.locator('.rt-gate.sdk')).toBeVisible()
  const sid = page.url().split('/').at(-1)!
  await page.goto('/#overview/sessions?focus=' + sid)
  await expect(page.locator('.rt-gate.sdk')).toBeVisible()
  const another = await page.context().newPage()
  try {
    await another.goto('/#agents')
    await press(another, '运行 stock-reader')
    await press(another, '开始执行')
    await expect(another.locator('.rt-result')).toBeVisible()
    const second = another.url().split('/').at(-1)!
    await expect(page.locator('.live-entry').first()).toHaveAttribute(
      'href',
      '#overview/sessions?focus=' + second,
    )
    await expect(page.locator('.rt-gate.sdk')).toBeVisible()
    await page.locator('.live-entry').first().click()
    await expect(page.locator('.live-aside .rt-result')).toContainText('可用库存')
    await page.locator('.live-entry[href="#overview/sessions?focus=' + sid + '"]').click()
    await page.locator('.rt-gate.sdk button').first().click()
    await press(page, '提交提议')
    await expect(page.locator('.rt-gate.sdk')).toContainText('库存查询')
    await page.locator('.rt-gate.sdk button').first().click()
    await press(page, '提交提议')
    await expect(page.locator('.live-aside .rt-result')).toContainText('可用库存')
  } finally {
    await another.close()
  }
})
