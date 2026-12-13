import { test, expect } from '@playwright/test'
import { capture } from './shoot'
test('look up one approval evidence record', async ({ page }) => {
  const btn = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('/#agents')
  await btn('运行 fulfillment').click()
  await btn('开始执行').click()
  await expect(btn('审核库存预留')).toBeVisible()
  await page.getByRole('link', { name: '时间回放', exact: true }).click()
  await page.getByRole('slider').press('End')
  await btn('证据').click()
  await page.getByRole('link', { name: '在审计日志核对' }).click()
  await btn('校验完整性').click()
  await expect(page.locator('.ei-card')).toContainText('审计链校验通过')
  await capture(page, 'audit-focus', 1440, 1030)
  await capture(page, 'audit-focus-mobile', 393, 904)
})
