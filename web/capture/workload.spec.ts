import { expect, test } from '@playwright/test'
import { capture } from './shoot'

test('session traffic, SDK waits and exact drill downs', async ({ page }) => {
  const btn = (name: string) => page.getByRole('button', { name, exact: true })
  for (const plan of ['local-v2', 'local-v1', 'sdk']) {
    await page.goto('/#agents')
    await btn('运行 stock-reader').click()
    await page.getByRole('dialog').getByLabel('规划方式').selectOption(plan)
    await btn('开始执行').click()
    if (plan === 'sdk') await expect(page.locator('.rt-gate.sdk')).toBeVisible()
    else await expect(page.locator('.rt-result')).toBeVisible()
  }
  for (const quantity of ['51', '5']) {
    await page.goto('/#agents')
    await btn('运行 fulfillment').click()
    await page.getByLabel('申请件数').fill(quantity)
    await btn('开始执行').click()
    if (quantity === '51') await expect(page.locator('main .alert').first()).toContainText('申请数量超过')
    else await expect(btn('审核库存预留')).toBeVisible()
  }
  await page.goto('/#operations/sessions')
  await expect(page.locator('.ops-waits')).toContainText('等待提议')
  await expect(page.locator('.ops-planner a')).toHaveCount(3)
  await capture(page, 'workload', 1440, 1260)
  await capture(page, 'workload-mobile', 393, 852)
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.getByRole('link', { name: '查看明细', exact: true }).click()
  await expect(page.locator('.rt-table-row').first()).toBeVisible()
  await capture(page, 'cohort')
})
