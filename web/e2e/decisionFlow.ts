import { expect, type Page } from '@playwright/test'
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
  await page.goto('/#agents')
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
  await capture?.('decisions-prices')
  if (!capture) await scan(page, 'remote-prices')
  await page.getByRole('link', { name: '复用题目' }).click()
  await expect(page.getByLabel('本地策略', { exact: true })).toBeChecked()
  await expect(page.getByLabel('远程模型', { exact: true })).not.toBeChecked()
  expect(submissions).toHaveLength(1)
}
