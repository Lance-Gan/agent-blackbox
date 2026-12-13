import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { scan } from './scan'

const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const base = '/v1/runtime/sessions'
const launch = async (page: Page) => {
  await page.goto('/#agents')
  await btn(page, '运行 fulfillment').click()
  await expect(page.getByRole('dialog').getByLabel('商品 SKU')).toHaveValue('SKU-1001')
}
async function plan(page: Page) {
  const response = page.waitForResponse((r) => r.url().endsWith(base + '/preview') && r.status() === 200)
  await btn(page, '预检与接入').click()
  const data = await (await response).json()
  await expect(page.getByRole('dialog', { name: '执行预检' })).toBeVisible()
  return data
}
test('reviewed JSON, SDK examples and browser submission share one checked plan', async ({ page }) => {
  await launch(page)
  const modal = page.getByRole('dialog')
  await modal.getByLabel('申请件数').fill('7')
  await modal.getByLabel('任务目标').fill("请核对 '原任务' customer@example.org token=PRIVATE_VALUE")
  const submitted: string[] = []
  page.on('request', (r) => {
    if (r.url().endsWith(base) && r.method() === 'POST') submitted.push(r.headers()['x-blackbox-preview'])
  })
  const data = await plan(page)
  expect(data.request.objective).toContain('[email] [redacted]')
  await expect(modal.locator('textarea').first()).toHaveValue(data.request.objective)
  await expect(modal.getByRole('listitem')).toHaveCount(4)
  await expect(modal.locator('.plan-banner h3')).toHaveCSS('color', 'rgb(22, 28, 29)')
  await expect(modal.locator('.plan-banner')).toHaveCSS('background-color', 'rgb(247, 248, 245)')
  await expect(modal).toContainText('4 步 · 10 单位')
  await expect(modal).not.toContainText('PRIVATE_VALUE')
  await scan(page, 'preflight-details')
  await btn(page, '请求与候选').click()
  await expect(modal.locator('pre').first()).toContainText('[redacted]')
  await expect(modal.locator('pre').nth(1)).toContainText('catalog.lookup')
  await btn(page, 'SDK 接入').click()
  const downloading = page.waitForEvent('download')
  await btn(page, '下载请求 JSON').click()
  const file = await downloading
  expect(file.suggestedFilename()).toBe('blackbox-session.json')
  expect(JSON.parse(await readFile(await file.path(), 'utf8'))).toEqual(data.request)
  let key = ''
  for (const lang of ['CLI', 'Python', 'TypeScript']) {
    await btn(page, lang).click()
    const code = await modal.locator('pre').innerText()
    expect(code).toContain(data.fingerprint)
    expect(code).not.toContain('原任务')
    expect(code).not.toContain('PRIVATE_VALUE')
    if (!key) key = code.match(/--key ([0-9a-f-]{36})/)![1]
    expect(code).toContain(key)
    expect(code).toContain('blackbox-session.json')
  }
  await scan(page, 'preflight-sdk')
  expect(submitted).toEqual([])
  const posting = page.waitForRequest((r) => r.url().endsWith(base) && r.method() === 'POST')
  await btn(page, '按预检启动').click()
  const request = await posting
  expect(request.headers()['idempotency-key']).toBe(key)
  expect(request.postDataJSON()).toEqual(data.request)
  await expect(btn(page, '审核库存预留')).toBeVisible()
  expect(submitted).toEqual([data.fingerprint])
  await btn(page, '取消会话').click()
  await btn(page, '确认取消').click()
  await expect(page.locator('.rt-objective')).toContainText('已取消')
})

test('a changed grant rejects the reviewed plan, preserving inputs on mobile for fresh review', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 790 })
  await launch(page)
  const modal = page.getByRole('dialog')
  await modal.getByLabel('申请件数').fill('51')
  const data = await plan(page)
  await expect(modal).toContainText('申请数量超出')
  for (const label of ['执行计划', '请求与候选', 'SDK 接入']) {
    await btn(page, label).click()
    for (const width of [340, 393, 681, 820]) {
      await page.setViewportSize({ width, height: 820 })
      await expect.poll(() => modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
      await expect(btn(page, '仍按预检启动')).toBeInViewport()
    }
  }
  const profile = data.binding.profile
  const result = await page.evaluate(
    async ({ grant, revision, agent }) =>
      (
        await fetch('/v1/runtime/agents/' + agent, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'X-Blackbox-Client': 'console' },
          body: JSON.stringify({ grant, revision }),
        })
      ).status,
    profile,
  )
  expect(result).toBe(200)
  await btn(page, '仍按预检启动').click()
  await expect(modal.getByRole('alert')).toContainText('已阻止启动')
  await expect(btn(page, '仍按预检启动')).toBeDisabled()
  await btn(page, '返回编辑').click()
  await expect(modal.getByLabel('申请件数')).toHaveValue('51')
  const retry = await plan(page)
  expect(retry.fingerprint).not.toEqual(data.fingerprint)
  await btn(page, '仍按预检启动').click()
  await expect(page.locator('main .alert').first()).toContainText('申请数量超过')
})
