import { expect, test, type Page } from '@playwright/test'
import type { BenchmarkReport } from '../../sdk/typescript/src/benchmarks'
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
  const normal = first.results[0].candidate.id
  await expect(link(page, '复查 4 次工具选择')).toHaveAttribute('href', '#lab/decisions/new/' + normal)
  await link(page, '复查 4 次工具选择').click()
  await expect(page.locator('.dc-tabs button')).toHaveCount(4)
  await expect(page.getByLabel('远程模型', { exact: true })).toHaveCount(0)
  await btn(page, '预览 4 个节点').click()
  await btn(page, '开始本地对照').click()
  await expect(page.locator('.dc-report.pass')).toBeVisible()
  const proof: BenchmarkReport = await (
    await page.request.get('/v1/runtime/benchmarks/' + page.url().split('/').at(-1))
  ).json()
  expect(proof.gate).toMatchObject({
    passed: true,
    baseline: { passed: 3 },
    candidate: { passed: 4 },
    disagreements: 1,
  })
  expect(proof.preview.spec.cases.map((c) => c.source)).toEqual(Array(4).fill(normal))
  await page.goto(positive)
  await page.locator('.drill-stamp.recovered').click()
  await expect(page.locator('.tm-detail h3')).toHaveText('恢复 Agent 会话')
  await page.goto(positive)
  await link(page, '对比缺货提前停止').click()
  await expect(page.locator('.sl-compare')).toContainText('已拦截')
  await expect(page.locator('.dv-top')).toContainText('第 2 轮 · 首次选择不同')
  await expect(page.locator('.dv-note')).toContainText('本轮模型输入一致')
  await expect(page.locator('.dv-pick b')).toHaveText(['运费试算', '库存查询'])
  await widths(page)
  await scan(page, 'drill-split')
  await btn(page, '第 1 轮 · 选择相同').click()
  await expect(page.locator('.dv-pick b')).toHaveText(['商品目录', '商品目录'])
  await btn(page, '第 3 轮 · 提议数量不同').click()
  await expect(page.locator('.dv-note')).toContainText('部分分支已结束')
  await expect(page.locator('.dv-pick b')).toHaveText(['库存查询', '本轮无提议'])
  await expect(link(page, '评估本轮选择 · 分支 B')).toHaveCount(0)
  await btn(page, '第 2 轮 · 首次选择不同').click()
  const selected = first.results[1].candidate.id
  const evidence = await (await page.request.get('/v1/runtime/sessions/' + selected + '/decisions')).json()
  const step = evidence.points[1].event
  const pinned = selected + '?at=' + step.sequence + '&hash=' + step.hash
  await expect(link(page, '评估本轮选择 · 分支 B')).toHaveAttribute('href', '#lab/decisions/new/' + pinned)
  await link(page, '回放 B 提议 #' + step.sequence).click()
  await expect(page.locator('.tm-detail h3')).toContainText('库存查询')
  await page.goBack()
  await link(page, '评估本轮选择 · 分支 B').click()
  await expect(page.locator('.dc-tabs button')).toHaveCount(1)
  await expect(page.getByLabel('预期 库存查询')).toBeChecked()
  const normalPair = first.results[0]
  await page.goto(
    '/#simulation/compare/' + [normalPair.baseline.id, normal, first.results[2].candidate.id].join('/'),
  )
  await expect(page.locator('.dv-pick b')).toHaveText(['运费试算', '库存查询', '库存查询'])
  await btn(page, '第 4 轮 · 选择相同，输入不同').click()
  await expect(page.locator('.dv-pick b')).toHaveText(['库存预留', '库存预留', '库存预留'])
  await expect(page.locator('.dv-note')).toContainText('本轮模型输入不同')
  await scan(page, 'drill-three')
  await widths(page)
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
