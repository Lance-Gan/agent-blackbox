import { expect, test } from '@playwright/test'
import { resolve } from 'node:path'

test.use({ baseURL: 'https://localhost:18788', ignoreHTTPSErrors: true, trace: 'off', screenshot: 'off' })
test('capture access controls with isolated fixture identities only', async ({ page }) => {
  test.skip(
    Boolean(
      process.env.BB_CAPTURE_LAB_ONLY ||
      process.env.BB_CAPTURE_BUDGET_ONLY ||
      process.env.BB_CAPTURE_REGRESSION_ONLY ||
      (process.env.BB_CAPTURE_ONLY && !process.env.BB_CAPTURE_ONLY.split(',').includes('settings')),
    ),
  )
  await page.setViewportSize({ width: 1440, height: 1054 })
  await page.goto('/')
  await page.getByRole('link', { name: '使用单点登录' }).click()
  await page.getByRole('button', { name: 'admin', exact: true }).click()
  await page.getByRole('link', { name: '接入设置' }).click()
  await page.getByRole('button', { name: '登录会话' }).click()
  await page.getByLabel('投递状态').selectOption('dead')
  await expect(page.getByText('当前登录', { exact: true })).toBeVisible()
  await expect(page.getByText('http.503')).toBeVisible()
  await expect(page.locator('.live')).toHaveText('实时连接')
  await page.evaluate(() => document.fonts.ready)
  await page.mouse.move(0, 0)
  await page.evaluate(() => window.scrollTo(0, 0))
  await expect(page.locator('.secret')).toHaveCount(0)
  await page.screenshot({
    path: resolve('..', 'docs', 'images', 'settings.png'),
    animations: 'disabled',
    caret: 'hide',
    fullPage: false,
  })
})
