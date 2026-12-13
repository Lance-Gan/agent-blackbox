import { expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { login } from './signIn'
import { scan } from './scan'

export const decisionOrigin = 'https://localhost:18789'
export async function decisionFlow(page: Page, capture?: (name: string) => Promise<void>) {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const submissions: { allow_remote: boolean; preview_hash: string }[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/v1/runtime/benchmarks'))
      submissions.push(r.postDataJSON())
  })
  await login(page, 'admin', decisionOrigin)
  await page.locator('nav a[href="#agents"]').click()
  await expect(page).toHaveURL(decisionOrigin + '/#agents')
  await expect(button('运行 fulfillment')).toBeVisible()
  await button('运行 fulfillment').click()
  await page.getByLabel('申请件数').fill('3')
  await button('开始执行').click()
  await expect(page.locator('.rt-gate')).toContainText('提交人不能审批自己的申请')
  const sessionId = page.url().split('/').at(-1)
  await page.getByRole('link', { name: '模型对照', exact: true }).click()
  await page.getByLabel('远程模型', { exact: true }).check()
  await page.getByLabel('总 Token 上限').fill('560')
  await page.getByLabel('费用上限 · 微美元').fill('1279')
  await page.getByLabel('对照名称').fill('库存预留 · 模型费用核算')
  await button('预览 4 个节点').click()
  const agree = page.getByLabel('我已核对全部题面')
  const send = button('确认远程预测')
  await expect(send).toBeDisabled()
  await agree.check()
  await expect(send).toBeEnabled()
  await button('返回编辑').click()
  await button('预览 4 个节点').click()
  await expect(agree).not.toBeChecked()
  await expect(send).toBeDisabled()
  await expect(page.getByRole('dialog')).toContainText('最多 8 次请求')
  await expect(page.getByRole('dialog')).toContainText('预期工具覆盖 4 / 4')
  await page.getByLabel('核对节点').selectOption('1')
  await capture?.('decisions-remote')
  if (!capture) await scan(page, 'remote-review')
  const sha = await page.locator('.dc-hash code').innerText()
  expect(submissions).toHaveLength(0)
  await agree.check()
  await send.click()
  await expect(page.locator('.dc-report.fail')).toContainText('估算费用超过门槛')
  await expect(page.locator('.dc-perf.candidate')).toContainText('560')
  await expect(page.locator('.dc-perf.candidate')).toContainText('$0.00128')
  await expect(page.locator('.dc-perf.base')).toContainText('$0.00072')
  expect(submissions).toHaveLength(1)
  expect(submissions[0]).toMatchObject({ allow_remote: true, preview_hash: sha })
  const id = page.url().split('/').at(-1)
  const report = await (await page.request.get('/v1/runtime/benchmarks/' + id)).json()
  expect(report).toMatchObject({
    completed: 8,
    gate: { reasons: ['cost_limit'], baseline: { passed: 3 }, candidate: { passed: 4, total_tokens: 560 } },
  })
  const after = await (await page.request.get('/v1/runtime/sessions/' + sessionId)).json()
  expect(after.status).toEqual('awaiting_approval')
  await expect(button('发布检查')).toHaveCount(0)
  await capture?.('decisions-prices')
  if (!capture) await scan(page, 'remote-prices')
  await page.getByRole('link', { name: '复用题目' }).click()
  await expect(page.getByLabel('本地策略', { exact: true })).toBeChecked()
  await expect(page.getByLabel('远程模型', { exact: true })).not.toBeChecked()
  expect(submissions).toHaveLength(1)
  await page.getByLabel('远程模型', { exact: true }).check()
  await page.getByLabel('费用上限 · 微美元').fill('1280')
  await button('预览 4 个节点').click()
  await agree.check()
  await send.click()
  await expect(page.locator('.dc-report.pass')).toBeVisible()
  const passed = page.url().split('/').at(-1)
  await button('发布检查').click()
  const modal = page.getByRole('dialog', { name: '远程模型发布检查' })
  await expect(modal).toContainText('fixture-router')
  const count = page.getByLabel('至少验证的不同输入数')
  await expect(count).toHaveValue('4')
  await page.getByLabel('报告有效期').selectOption('1')
  await capture?.('release-review')
  await count.fill('17')
  await expect(button('核对并生成配置')).toBeDisabled()
  await count.fill('16')
  await expect(button('核对并生成配置')).toBeEnabled()
  await count.fill('5')
  await button('核对并生成配置').click()
  await expect(modal.getByRole('alert')).toContainText('未满足发布条件')
  await expect(button('下载发布配置')).toHaveCount(0)
  await count.fill('4')
  await button('核对并生成配置').click()
  await expect(modal).toContainText('候选版本尚未切换')
  await expect(modal).toContainText('BB_RUNTIME_RELEASES')
  await capture?.('release-proposal')
  if (!capture) {
    await scan(page, 'release-download')
    for (const width of [1150, 850, 420, 340, 320]) {
      await page.setViewportSize({ width, height: 780 })
      await expect.poll(() => modal.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
        .toBeLessThanOrEqual(1)
    }
    await page.setViewportSize({ width: 1280, height: 880 })
  }
  const downloading = page.waitForEvent('download')
  await button('下载发布配置').click()
  const pins = JSON.parse(await readFile(await (await downloading).path(), 'utf8'))
  expect(pins).toHaveLength(1)
  expect(pins[0]).toMatchObject({
    benchmark_id: passed,
    agent: 'fulfillment',
    target: 'inventory.reserve',
    observations: [],
    max_age_seconds: 86400,
    min_cases: 4,
  })
  expect(pins[0].scope_hash).toMatch(/^[a-f0-9]{64}$/)
  await page.keyboard.press('Escape')
  await expect(button('发布检查')).toBeFocused()
  if (!capture) {
    await expect(button('发布检查')).toHaveAttribute('aria-haspopup', 'dialog')
    await page.keyboard.press('Enter')
    await expect(modal).toBeVisible()
    await expect(button('下载发布配置')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(button('发布检查')).toBeFocused()
  }
  await page
    .getByRole('group', { name: '评估类型' })
    .getByRole('link', { name: '模型对照', exact: true })
    .click()
  await expect(page.locator('.pr-overview')).toContainText('等待部署凭据')
  await expect(page.locator('.pr-overview')).toContainText('prior-router')
  await button('重新核对').click()
  if (!capture) await scan(page, 'release-status')
  expect(submissions).toHaveLength(2)
  expect(await (await page.request.get('/v1/runtime/sessions/' + sessionId)).json()).toEqual(after)
}
