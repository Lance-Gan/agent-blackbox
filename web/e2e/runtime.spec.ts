import { expect, test, type Page } from '@playwright/test'
import { scan } from './scan'
import { checkRuntimeReview } from './reviewLayout'

const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const stock = async (page: Page) =>
  page.evaluate(async () => {
    const items = await (await fetch('/v1/runtime/inventory')).json()
    return items.find((v: { sku: string }) => v.sku === 'SKU-1001').available as number
  })
async function reserve(page: Page, quantity: number) {
  await page.goto('/#agents')
  await btn(page, '运行 fulfillment').click()
  await page.getByLabel('申请件数').fill(String(quantity))
  await btn(page, '开始执行').click()
  await expect(page).toHaveURL(/#agents\/ses_/)
}

test('a manifest drives launch, evidence, independent review, stock and a verified receipt', async ({
  page,
}) => {
  await page.goto('/#tools/inventory.reserve')
  const before = await stock(page)
  await expect(page.locator('.tool-detail')).toContainText('人工审批')
  await expect(page.locator('.port-list a')).toHaveCount(4)
  await btn(page, 'JSON Schema').click()
  await expect(page.locator('.tool-contract pre')).toContainText('stock_version')
  await btn(page, '使用此工具').click()
  await expect(page.getByRole('dialog').getByLabel('目标工具')).toHaveValue('inventory.reserve')
  await page.getByLabel('申请件数').fill('3')
  await scan(page, 'launch-runtime')
  await btn(page, '开始执行').click()
  await expect(btn(page, '审核库存预留')).toBeVisible()
  await expect(page.locator('.rt-node.done')).toHaveCount(3)
  await expect(page.locator('.rt-node.waiting')).toHaveCount(1)
  await expect(page.locator('.rt-world > svg > path')).toHaveCount(5)
  await page.getByRole('button', { name: /库存查询.*已完成/ }).click()
  await expect(page.locator('.rt-node-detail')).toContainText('可用库存')
  await expect(page.locator('.rt-node-detail')).toContainText(String(before))
  await btn(page, '跟随执行').click()
  await scan(page, 'runtime-awaiting')
  const url = page.url()
  await page.locator('nav a[href="#approvals"]').click()
  await page.locator('.session-inbox').filter({ hasText: 'fulfillment' }).first().click()
  await expect(page).toHaveURL(url)
  expect(await stock(page)).toEqual(before)
  await btn(page, '审核库存预留').click()
  await expect(page.locator('.reservation-review')).toContainText(String(before - 3))
  await page.getByLabel('审批意见').fill('已核实订单数量和配送成本。')
  await scan(page, 'runtime-review')
  await btn(page, '批准预留').click()
  await expect(page.locator('.rt-result')).toContainText('库存预留已核验')
  await expect(page.locator('.rt-review-record')).toContainText('已核实订单数量')
  expect(await stock(page)).toEqual(before - 3)
  await expect(page.locator('.rt-node.done')).toHaveCount(4)
  await page.reload()
  await expect(page.locator('.rt-result')).toContainText(String(before - 3))
  await expect(page.locator('.rt-events')).toContainText('库存预留已提交')
  const download = page.waitForEvent('download')
  await btn(page, '导出证据').click()
  expect((await download).suggestedFilename()).toMatch(/^ses_.*\.json$/)
  await page.getByRole('link', { name: '核对库存账本' }).click()
  await expect(page.locator('.stock-row').first()).toContainText(String(before - 3) + ' 件')
})

test('an SDK operator can submit exact proposals, while rejected, blocked and cancelled sessions preserve stock', async ({
  page,
}) => {
  await page.goto('/#agents')
  const before = await stock(page)
  await btn(page, '运行 stock-reader').click()
  await expect(page.getByRole('dialog').getByLabel('目标工具')).toHaveValue('inventory.check')
  await page.getByRole('dialog').getByLabel('规划方式').selectOption('sdk')
  await btn(page, '开始执行').click()
  await page.locator('.rt-gate.sdk button').filter({ hasText: '商品目录' }).click()
  await page.getByLabel('提议理由').fill('检查 SKU 对应的发货仓。')
  await btn(page, '提交提议').click()
  await expect(page.locator('.rt-node.done')).toHaveCount(1)
  await expect(page.locator('.rt-gate.sdk')).toContainText('库存查询')
  await btn(page, '取消会话').click()
  await btn(page, '确认取消').click()
  await expect(page.locator('.rt-objective')).toContainText('已取消')
  await reserve(page, 51)
  await expect(page.locator('main .alert').first()).toContainText('申请数量超过')
  await reserve(page, 3)
  await btn(page, '审核库存预留').click()
  await btn(page, '拒绝预留').click()
  await expect(page.locator('.rt-objective')).toContainText('已拒绝')
  expect(await stock(page)).toEqual(before)
})

test('an administrator explicitly adds dependency grants before registering a read-only agent', async ({
  page,
}) => {
  await page.goto('/#tools?tab=agents')
  await btn(page, '注册 Agent').click()
  const name = 'store-' + Date.now()
  await page.getByLabel('Agent ID').fill(name)
  await page.getByRole('checkbox', { name: /库存查询/ }).check()
  await expect(btn(page, '核对授权')).toBeDisabled()
  await btn(page, '加入所需读取权限').click()
  await btn(page, '核对授权').click()
  await expect(page.locator('.grant-review')).toContainText('catalog.lookup')
  await btn(page, '确认保存').click()
  await expect(page.locator('.grant-row').filter({ hasText: name })).toContainText('只读')
  await btn(page, '发起会话 ' + name).click()
  await page.getByRole('dialog').getByLabel('目标工具').selectOption('inventory.check')
  await btn(page, '开始执行').click()
  await expect(page.locator('.rt-result')).toContainText('可用库存')
  await expect(page.locator('.rt-objective')).toContainText(name)
})

test('phone graph and approval are fully reachable without horizontal page scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await reserve(page, 2)
  const available = await stock(page)
  await expect(btn(page, '审核库存预留')).toBeInViewport()
  await expect(page.locator('.rt-node')).toHaveCount(4)
  for (const width of [375, 340, 414, 760, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 960 })
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true)
    await expect
      .poll(() => page.locator('.rt-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      .toBe(true)
  }
  await page.setViewportSize({ width: 375, height: 812 })
  const review = btn(page, '审核库存预留')
  await review.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(review).toBeFocused()
  await page.keyboard.press('Enter')
  await checkRuntimeReview(page)
  await expect(page.locator('.reservation-review strong')).toHaveText([
    String(available),
    String(available - 2),
  ])
  await btn(page, '拒绝预留').click()
  await expect(page.locator('.rt-objective')).toContainText('已拒绝')
})
