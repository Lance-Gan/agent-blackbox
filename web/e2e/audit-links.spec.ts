import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { scan } from './scan'
import { auditUrl, pinQuery, readPin } from '../src/eventPin'

test('a replay, audit event and return trip identify the identical session proposal', async ({ page }) => {
  const btn = (name: string) => page.getByRole('button', { name, exact: true })
  const link = (name: string) => page.getByRole('link', { name, exact: true })
  await page.goto('/#agents')
  await btn('运行 stock-reader').click()
  await btn('开始执行').click()
  await expect(page.locator('.rt-result')).toBeVisible()
  const id = page.url().split('/').at(-1)!
  const trace = await (await page.request.get('/v1/runtime/sessions/' + id + '/events')).json()
  const proposal = trace.find((r: { kind: string }) => r.kind === 'runtime.proposed')
  const selection = '#time/session/' + id + pinQuery(proposal)
  await page.goto('/' + selection)
  await btn('证据').click()
  await expect(link('在审计日志核对')).toHaveAttribute('href', auditUrl(proposal))
  await link('在审计日志核对').click()
  const card = page.locator('.ei-card')
  await expect(card).toContainText(proposal.hash)
  await expect(card).toContainText(proposal.previous_hash)
  await expect(card).toContainText('链接与事件摘要一致')
  await expect(link('在此刻回放')).toHaveAttribute('href', selection)
  await btn('校验完整性').click()
  await expect(card).toContainText('审计链校验通过')
  const download = page.waitForEvent('download')
  await btn('导出事件').click()
  expect(JSON.parse(await readFile(await (await download).path(), 'utf8'))).toEqual(proposal)
  await scan(page, 'event-inspector')
  for (const width of [1366, 1024, 885, 768, 640, 393, 340, 320]) {
    await page.setViewportSize({ width, height: 920 })
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth), {
        timeout: 1500,
        message: 'fits ' + width,
      })
      .toBeLessThanOrEqual(1)
  }
  await scan(page, 'event-inspector-phone')
  await page.setViewportSize({ width: 1366, height: 900 })
  await link('链上前一条').click()
  await expect(card).toContainText('事件 #' + (proposal.sequence - 1))
  await expect(card).toContainText(proposal.previous_hash)
  await page.goBack()
  await link('在此刻回放').click()
  await expect(page.locator('.timeline [aria-current]')).toContainText('runtime.proposed')
  await page.goto('/#audit')
  await page.getByLabel('搜索全部审计事件').fill(id)
  await expect(page.locator('tbody tr')).toHaveCount(trace.length)
  await page.locator('.table-title').filter({ hasText: 'runtime.proposed' }).first().click()
  const modal = page.getByRole('dialog')
  await expect(modal.getByRole('link', { name: '核对此事件' })).toBeVisible()
  await modal.getByRole('link', { name: '核对此事件' }).click()
  await expect(card).toBeVisible()
  await page.goto('/#audit?at=' + proposal.sequence + '&hash=' + 'e'.repeat(64))
  await expect(page.locator('main')).toContainText('无法在当前工作区核对')
  await expect(page.locator('.ei-card, .json, main table')).toHaveCount(0)
  const ambiguous = pinQuery(proposal) + '&at=1'
  await page.goto('/#audit' + ambiguous)
  await expect(page.locator('main')).toContainText('链接缺少有效')
  await page.goto('/#time/session/' + id + ambiguous)
  await expect(page.locator('main')).toContainText('与历史记录不匹配')
  await expect(btn('导出此时记录')).toHaveCount(0)
})
test('links allow only one complete canonical event pin', () => {
  const hash = 'a'.repeat(64)
  const valid = 'at=42&hash=' + hash
  expect(readPin(valid)).toEqual({ sequence: 42, hash })
  for (const q of [
    'at=3',
    'hash=' + hash,
    'at=0&hash=' + hash,
    valid + '&at=1',
    valid + '?at=1',
    valid + '&token=secret',
    valid + '&hash=' + hash,
    'at=9007199254740993&hash=' + hash,
    'at=1e2&hash=' + hash,
    'at=0042&hash=' + hash,
  ])
    expect(readPin(q)).toBeNull()
})
