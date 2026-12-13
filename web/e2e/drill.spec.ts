import { expect, test, type Page } from '@playwright/test'
import { scan } from './scan'

const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true })
async function widths(page: Page) {
  for (const width of [1440, 1180, 1024, 901, 766, 390, 340]) {
    await page.setViewportSize({ width, height: 898 })
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), {
        message: 'No overflow at ' + width,
      })
      .toBeLessThanOrEqual(0)
  }
  await page.setViewportSize({ width: 1366, height: 900 })
}

test('a fresh workspace can collect three facts and compare six isolated branches with a real lease loss', async ({
  page,
}) => {
  test.setTimeout(110000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/#simulation')
  await link(page, '恢复演练').click()
  const inventory = async () => (await page.request.get('/v1/runtime/inventory')).json()
  const approvals = async () =>
    (await page.request.get('/v1/runtime/sessions?status=awaiting_approval')).json()
  const before = await inventory()
  const reviews = await approvals()
  await expect(page.getByLabel('采集商品')).toHaveValue('SKU-1001')
  await scan(page, 'drill-start')
  await widths(page)
  await btn(page, '开始采集').click()
  await expect(page).toHaveURL(/#simulation\/drill\/ses_[a-f0-9]+$/)
  const base = page.url()
  const sourceId = base.split('/').at(-1)!
  const getSource = async () => (await page.request.get('/v1/runtime/sessions/' + sourceId)).json()
  await expect(page.locator('.drill-point')).toContainText('第 4 步已拦截')
  const source = await getSource()
  expect(source).toMatchObject({
    status: 'blocked',
    error: 'runtime.step_limit',
    spent: 5,
    count: 3,
    review: null,
  })
  await page.reload()
  await expect(page.getByLabel('候选总预算')).toHaveValue('23')
  await expect(link(page, '回看拦截点')).toHaveAttribute(
    'href',
    new RegExp(source.id + '\\?at=' + source.events.at(-1) + '&hash='),
  )
  await scan(page, 'drill-prepare')
  await widths(page)
  await btn(page, '运行 3 组对照').click()
  await expect(page).toHaveURL(/\/trial_[a-f0-9]+$/)
  const positive = page.url()
  const report = async (url: string) =>
    (await page.request.get('/v1/runtime/experiments/' + url.split('/').at(-1))).json()
  await expect(page.locator('.drill-verdict.pass')).toContainText('候选达到演练门槛', { timeout: 35000 })
  const first = await report(positive)
  expect(first.gate.baseline).toMatchObject({ total_units: 25, passed: 2, recoveries: 1 })
  expect(first.gate.candidate).toMatchObject({ total_units: 23, passed: 3, recoveries: 1 })
  await expect(page.locator('.drill-stamp')).toHaveCount(3)
  await scan(page, 'drill-result')
  await widths(page)
  await page.locator('.drill-stamp.recovered').click()
  await expect(page.locator('.tm-detail h3')).toHaveText('恢复 Agent 会话')
  await page.goto(positive)
  await link(page, '对比缺货提前停止').click()
  await expect(page.locator('.sl-compare')).toContainText('已拦截')
  await page.goto(base)
  await btn(page, '运行 3 组对照').click()
  await expect(page).toHaveURL(positive)
  await link(page, '调整预算').click()
  await page.getByLabel('候选总预算').fill('22')
  await btn(page, '运行 3 组对照').click()
  await expect(page.locator('.drill-verdict.fail')).toContainText('候选累计消耗超出上限', { timeout: 35000 })
  const next = await report(page.url())
  expect(next.dataset_hash).toEqual(first.dataset_hash)
  expect(next.gate).toMatchObject({ passed: false, reasons: ['total_units'] })
  expect(await inventory()).toEqual(before)
  expect(await getSource()).toEqual(source)
  expect(await approvals()).toEqual(reviews)
  expect(errors).toEqual([])
})

test('an unrelated archived run cannot act as a drill, and opening a URL never launches one', async ({
  page,
}) => {
  const writes: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/runtime\/(sessions|experiments)$/.test(r.url())) writes.push(r.url())
  })
  await page.goto('/#simulation/drill/invalid')
  await expect(page.locator('main')).toContainText('链接无效')
  await page.goto('/#simulation/drill')
  await expect(btn(page, '开始采集')).toBeVisible()
  await page.goto('/#simulation/drill/ses_' + '0'.repeat(32))
  await expect(page.locator('main')).toContainText('没有找到这个会话')
  expect(writes).toEqual([])
})
