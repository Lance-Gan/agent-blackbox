import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { scan } from './scan'
import { initial } from '../src/benchmarks/model'
import type { DecisionSource } from '../../sdk/typescript/src/benchmarks'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const link = (p: Page, name: string) => p.getByRole('link', { name, exact: true })
async function launch(p: Page) {
  await p.goto('/#agents')
  await btn(p, '运行 fulfillment').click()
  await p.getByLabel('申请件数').fill('3')
  await btn(p, '开始执行').click()
  await expect(btn(p, '审核库存预留')).toBeVisible()
  const id = p.url().split('/').at(-1)!
  const data: DecisionSource = await (await p.request.get('/v1/runtime/sessions/' + id + '/decisions')).json()
  expect(data.points).toHaveLength(4)
  return data
}
async function fit(page: Page) {
  for (const width of [1366, 1180, 1024, 939, 820, 768, 615, 510, 393, 340, 320]) {
    await page.setViewportSize({ width, height: 872 })
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const d = document.querySelector('dialog')
            return Math.max(
              document.documentElement.scrollWidth - window.innerWidth,
              d ? d.scrollWidth - d.clientWidth : 0,
            )
          }),
        { message: 'Fits ' + width + 'px', timeout: 2500 },
      )
      .toBeLessThanOrEqual(1)
  }
  await page.setViewportSize({ width: 1440, height: 960 })
}
async function report(page: Page) {
  const wait = page.waitForEvent('download')
  await btn(page, '导出报告').click()
  return JSON.parse(await readFile(await (await wait).path(), 'utf8'))
}

test('compare every menu, inspect a difference and relabel one turn to prove regression', async ({
  page,
}) => {
  test.setTimeout(110000)
  const runtime: string[] = []
  page.on('pageerror', (e) => runtime.push(e.message))
  const source = await launch(page)
  const predictions: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/v1/runtime/benchmarks')) predictions.push(r.postData()!)
  })
  await link(page, '模型对照').click()
  await expect(page.locator('.dc-tabs button')).toHaveCount(4)
  await page.locator('.dc-tabs button').nth(1).click()
  await expect(page.getByLabel('预期 库存查询')).toBeChecked()
  await expect(page.locator('.dc-evidence')).toContainText('商品目录')
  await expect(page.getByLabel('远程模型', { exact: true })).toHaveCount(0)
  await page.getByLabel('禁用 运费试算').check()
  await page.getByLabel('对照名称').fill('逐项验收')
  await scan(page, 'model-editor')
  await fit(page)
  await btn(page, '预览 4 个节点').click()
  await page.getByLabel('核对节点').selectOption('1')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('0 次外部请求')
  const prompt = JSON.parse(await dialog.locator('.json pre').first().innerText())
  expect(prompt.observations.map((v: { name: string }) => v.name)).toEqual(['catalog.lookup'])
  expect(prompt.expected).toBeUndefined()
  expect(predictions).toHaveLength(0)
  await scan(page, 'model-approval')
  await fit(page)
  await btn(page, '开始本地对照').click()
  await expect(page.locator('.dc-report.pass')).toBeVisible()
  expect(predictions).toHaveLength(1)
  expect(JSON.parse(predictions[0])).toMatchObject({ allow_remote: false, spec: { mode: 'local' } })
  const first = await report(page)
  expect(first.completed).toBe(8)
  expect(first.gate).toMatchObject({
    passed: true,
    regressions: 0,
    improvements: 1,
    disagreements: 1,
    baseline: { passed: 3, violations: 1 },
    candidate: { passed: 4 },
  })
  await scan(page, 'model-report')
  await fit(page)
  expect(first.report_hash).toMatch(/^[a-f0-9]{64}$/)
  await expect(page.locator('.dc-proof')).toContainText(first.report_hash)
  await btn(page, '离线核验').click()
  const proof = page.getByRole('dialog', { name: '离线核验模型对照' })
  const command = proof.locator('.ev-command code').last()
  await expect(command).toContainText(
    'blackbox benchmark-check ' +
      first.id +
      '-report.json history.ndjson --checkpoint head.json --id ' +
      first.id +
      ' --dataset-hash ' +
      first.preview.dataset_hash,
  )
  await btn(page, '独立签名').click()
  await expect(command).toContainText('benchmark-check-signed')
  await expect(command).toContainText('--min-sequence ' + first.event.sequence)
  await expect(command).not.toContainText(first.name)
  await scan(page, 'decision-proof')
  await fit(page)
  await page.keyboard.press('Escape')
  await page.locator('.dc-proof a[href^="#audit?"]').click()
  await expect(page.locator('.ei-card')).toContainText(first.event.hash)
  await expect(page.locator('.ei-body')).toContainText(first.report_hash)
  await link(page, '打开报告').click()
  await expect(page.locator('.dc-report.pass')).toBeVisible()
  await btn(page, '选择不同').click()
  await expect(page.locator('.dc-sample')).toHaveCount(1)
  await page.locator('.dc-sample').click()
  await expect(dialog).toContainText('命中禁用工具')
  await expect(link(page, '回放原提议')).toHaveAttribute(
    'href',
    '#time/session/' +
      source.id +
      '?at=' +
      source.points[1].event.sequence +
      '&hash=' +
      source.points[1].event.hash,
  )
  await scan(page, 'model-difference')
  await fit(page)
  await page.keyboard.press('Escape')
  await link(page, '复用题目').click()
  await page.locator('.dc-tabs button').nth(1).click()
  await page.getByLabel('预期 运费试算').check()
  await expect(page.getByLabel('禁用 运费试算')).not.toBeChecked()
  await page.getByLabel('最低通过率').fill('10')
  await btn(page, '预览 4 个节点').click()
  await btn(page, '开始本地对照').click()
  await expect(page.locator('.dc-report.fail')).toContainText('出现退步')
  const failed = await report(page)
  expect(failed.preview.dataset_hash).not.toBe(first.preview.dataset_hash)
  expect(failed.gate.reasons).toEqual(['regression'])
  await btn(page, '退步').click()
  await expect(page.locator('.dc-sample')).toHaveCount(1)
  await expect(page.locator('.dc-sample')).toContainText('退步')
  await page.locator('.ev-navigation a[href="#lab/decisions"]').click()
  await expect(page.locator('.dc-entry').first()).toContainText('未达标')
  await scan(page, 'model-history')
  await fit(page)
  expect(runtime).toEqual([])
})

test('pinned proposal only, malformed pins fail closed and the source chooser excludes duplicates', async ({
  page,
}) => {
  const source = await launch(page)
  await link(page, '时间回放').click()
  await page.locator('.timeline button').filter({ hasText: 'runtime.proposed' }).nth(1).click()
  await link(page, '对比这次选择').click()
  const pinned = page.url()
  await expect(page.locator('.dc-tabs button')).toHaveCount(1)
  await expect(page.locator('.dc-tabs button')).toContainText('#' + source.points[1].event.sequence)
  await expect(page.locator('.dc-label')).not.toContainText('库存版本')
  await btn(page, '添加节点').click()
  await page.getByLabel('筛选评估来源').fill(source.id)
  await expect(page.locator('.ev-source')).toHaveCount(1)
  await page.locator('.ev-source').click()
  await expect(page.locator('.dc-nodes button').nth(1)).toBeDisabled()
  await scan(page, 'model-source')
  await btn(page, '添加 3 个节点').click()
  await expect(page.locator('.dc-tabs button')).toHaveCount(4)
  await page.goto(pinned.replace(source.points[1].event.hash, 'e'.repeat(64)))
  await expect(page.locator('main')).toContainText('无法核对指定提议')
  await expect(page.locator('.dc-tabs')).toHaveCount(0)
  const event = source.points[1].event
  const hint = 'at=' + event.sequence + '&hash=' + event.hash
  for (const query of [
    'at=1',
    'hash=missing',
    'bad',
    'at=2&at=2&hash=missing',
    hint + '?at=3',
    hint + '&extra=3',
  ])
    expect(initial(source, query)).toBeNull()
})
