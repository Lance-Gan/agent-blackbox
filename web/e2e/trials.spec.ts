import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { scan } from './scan'
const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true })
const api = async (page: Page, path: string) => await (await page.request.get('/v1/runtime/' + path)).json()
async function launch(page: Page) {
  await page.goto('/#agents')
  await btn(page, '运行 fulfillment').click()
  await page.getByLabel('申请件数').fill('3')
  await btn(page, '开始执行').click()
  await expect(btn(page, '审核库存预留')).toBeVisible()
  return page.url().split('/').at(-1)!
}
async function evidence(page: Page, name: string) {
  const pending = page.waitForEvent('download')
  await btn(page, name).click()
  return JSON.parse(await readFile(await (await pending).path(), 'utf8'))
}
async function fit(page: Page) {
  for (const width of [1366, 1024, 930, 768, 393, 340]) {
    await page.setViewportSize({ width, height: 842 })
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), {
        message: 'Overflow at ' + width + 'px',
      })
      .toBeLessThanOrEqual(0)
  }
  await page.setViewportSize({ width: 1366, height: 900 })
}

test('a pinned read becomes paired regression evidence, with independent assertion and release gates', async ({
  page,
}) => {
  test.setTimeout(110000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const id = await launch(page)
  const current = await api(page, 'sessions/' + id)
  const ledger = await api(page, 'inventory')
  await link(page, '时间回放').click()
  await expect(btn(page, '创建评估集')).toBeDisabled()
  await page.getByRole('slider').press('End')
  await expect(page.locator('.tm-stage .rt-node.done')).toHaveCount(3)
  await btn(page, '创建评估集').click()
  await expect(page.locator('.ev-source-facts')).toContainText('库存查询')
  await expect(page.locator('.ev-prepared')).toContainText('缺货提前停止')
  await scan(page, 'trial-recommendations')
  await btn(page, '添加 3 个用例').click()
  await expect(page.getByLabel('核对剩余库存')).toBeChecked()
  await page.getByLabel('评估名称').fill('预留与降级策略')
  await page.getByLabel('候选总单位上限').fill('23')
  await page.locator('.ev-samples button').filter({ hasText: '缺货提前停止' }).click()
  await expect(page.getByLabel('禁止提议运费试算')).toBeChecked()
  await expect(page.getByLabel('假设库存')).toHaveValue('0')
  await expect(page.getByLabel('验收消耗上限')).toHaveValue('3')
  await expect(page.getByLabel('预期结果')).toHaveValue('runtime.stock_insufficient')
  await fit(page)
  await scan(page, 'trial-editor')
  const suite = await evidence(page, '导出用例')
  expect(suite.cases[0].event.sequence).toBe(current.events.at(-1))
  await btn(page, '运行 6 个分支').click()
  await expect(page.locator('.ev-outcome')).toContainText('达到验收门槛', { timeout: 35000 })
  await expect(page.locator('.ev-tr')).toHaveCount(3)
  await expect(page.locator('.ev-stat.baseline')).toContainText('断言通过 2/3')
  await expect(page.locator('.ev-stat.candidate')).toContainText('100%')
  const report = await evidence(page, '导出报告')
  expect(report.spec).toMatchObject(suite)
  expect(report.gate.baseline).toMatchObject({ total_units: 25, forbidden_calls: 1, recoveries: 1 })
  expect(report.gate.candidate).toMatchObject({ total_units: 23, forbidden_calls: 0, recoveries: 1 })
  expect(report.report_hash).toMatch(/^[a-f0-9]{64}$/)
  await scan(page, 'trial-report')
  const archiveRequests: string[] = []
  page.on('request', (r) => {
    if (/\/v1\/(?:events|audit)(?:$|[?\/])/.test(r.url())) archiveRequests.push(r.url())
  })
  await btn(page, '离线核验').click()
  const verifier = page.getByRole('dialog', { name: '离线核验评估报告' })
  const command = verifier.locator('.ev-command code').last()
  await expect(verifier).toContainText('blackbox --demo audit-export history.ndjson --checkpoint head.json')
  await expect(command).toHaveText(
    'blackbox experiment-check ' +
      report.id +
      '-report.json history.ndjson --checkpoint head.json --id ' +
      report.id +
      ' --dataset-hash ' +
      report.dataset_hash,
  )
  expect(await evidence(page, '下载报告')).toEqual(report)
  await btn(page, '独立签名').click()
  await expect(command).toContainText('experiment-check-signed')
  await expect(command).toContainText(
    '--min-sequence ' +
      Math.max(
        ...report.results.flatMap((r: (typeof report.results)[number]) => [
          r.baseline.event.sequence,
          r.candidate.event.sequence,
        ]),
      ),
  )
  await expect(command).not.toContainText(report.name)
  await scan(page, 'trial-proof')
  await fit(page)
  await page.keyboard.press('Escape')
  expect(archiveRequests).toEqual([])
  await page.locator('.ev-audit a[href^="#audit?"]').click()
  await expect(page.locator('.ei-card')).toContainText(report.event.hash)
  await page.getByRole('link', { name: '打开报告' }).click()
  await expect(page.locator('.ev-audit')).toContainText(report.report_hash)
  await fit(page)
  await btn(page, '候选未通过').click()
  await expect(page.locator('.ev-tr')).toHaveCount(0)
  await btn(page, '结论变化').click()
  await expect(page.locator('.ev-tr')).toHaveCount(1)
  const point = page.locator('.ev-table .pair-scroll button')
  await expect(point).toHaveCount(1)
  await expect(point).toHaveAccessibleName(/第 02 项，缺货提前停止，基线未通过，候选通过/)
  await point.press('Enter')
  await expect(page.locator('.ev-score').first()).toContainText('运费试算 · 禁用提议')
  await page.keyboard.press('Escape')
  await page.locator('.ev-tr').click()
  await expect(page.locator('.ev-score').first()).toContainText('运费试算 · 禁用提议')
  await expect(page.locator('.ev-score').last()).not.toContainText('运费试算')
  await expect(page.locator('.ev-score').last().getByRole('link').first()).toHaveAttribute(
    'href',
    new RegExp(report.results[1].candidate.event.hash),
  )
  await scan(page, 'trial-difference')
  await page.keyboard.press('Escape')
  await link(page, '复用评估集').click()
  await expect(page.getByLabel('候选总单位上限')).toHaveValue('23')
  await page.getByLabel('候选总单位上限').fill('22')
  await btn(page, '运行 6 个分支').click()
  await expect(page.locator('.ev-outcome')).toContainText('未达验收门槛', { timeout: 35000 })
  await expect(page.locator('.ev-report')).toContainText('候选累计消耗超出上限')
  const fail = await evidence(page, '导出报告')
  expect(fail.gate.reasons).toEqual(['total_units'])
  expect(fail.dataset_hash).toEqual(report.dataset_hash)
  expect(fail.fingerprint).not.toEqual(report.fingerprint)
  expect(await api(page, 'inventory')).toEqual(ledger)
  expect(await api(page, 'sessions/' + id)).toEqual(current)
  await link(page, '会话评估').click()
  await expect(page.locator('.ev-archive > a').first()).toContainText('预留与降级策略')
  await scan(page, 'trial-history')
  await fit(page)
  await page.locator('.ev-archive > a').first().click()
  await page.locator('.ev-tr').nth(1).click()
  await page.locator('.ev-score').last().getByRole('link', { name: '分支报告' }).click()
  await link(page, '转为评估用例').click()
  await expect(page.getByLabel('假设库存')).toHaveValue('0')
  await expect(page.getByLabel('预期结果')).toHaveValue('runtime.stock_insufficient')
  expect(errors).toEqual([])
})

test('mobile source selection respects the event boundary, duplicate detection, and cancellation', async ({
  page,
}) => {
  const id = await launch(page)
  await page.setViewportSize({ width: 360, height: 812 })
  await page.goto('/#lab')
  await link(page, '会话回归').click()
  await link(page, '新建会话评估').click()
  await page.getByLabel('筛选评估来源').fill(id)
  await expect(page.locator('.ev-source')).toHaveCount(1)
  await page.locator('.ev-source').click()
  await page.getByLabel('来源时间点').selectOption({ index: 0 })
  await expect(page.locator('.ev-source-facts')).not.toContainText('库存查询')
  await btn(page, '只添加当前输入').click()
  await expect(page.locator('.ev-edit-main')).toContainText('此快照仅记录了')
  await expect(page.getByLabel('假设库存')).toHaveCount(0)
  await btn(page, '复制用例').click()
  await expect(page.locator('.ev-edit-alert')).toContainText('输入条件重复')
  await expect(btn(page, '运行 4 个分支')).toBeDisabled()
  await page.getByLabel('故障注入').selectOption('timeout_always')
  await expect(page.getByLabel('预期结果')).toHaveValue('runtime.provider_unavailable')
  await expect(btn(page, '运行 4 个分支')).toBeEnabled()
  await btn(page, '移除用例').click()
  await btn(page, '移除用例').click()
  await btn(page, '选择会话').click()
  await page.getByLabel('筛选评估来源').fill(id)
  await expect(page.locator('.ev-source')).toHaveCount(1)
  await page.locator('.ev-source').click()
  await btn(page, '添加 3 个用例').click()
  await btn(page, '运行 6 个分支').click()
  await btn(page, '取消评估').click()
  await btn(page, '确认取消评估').click()
  await expect(page.locator('.ev-outcome')).toContainText('未达验收门槛')
  await expect(page.locator('.ev-report')).toContainText('有任务被取消或已过期')
  expect((await evidence(page, '导出报告')).gate.reasons).toContain('interrupted')
})
