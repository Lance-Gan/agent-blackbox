import { expect, test } from '@playwright/test'
import { capture } from './shoot'

test('capture the business session monitor and its pinned inspector', async ({ page }) => {
  await page.goto('/#overview/sessions')
  await expect(page.locator('.live-numbers')).toBeVisible()
  if (await page.locator('.live-intro').count()) await capture(page, 'overview-empty')
  for (const kind of ['read', 'block', 'approval']) {
    await page.goto('/#agents')
    await page
      .getByRole('button', { name: '运行 ' + (kind === 'read' ? 'stock-reader' : 'fulfillment') })
      .click()
    if (kind !== 'read') await page.getByLabel('申请件数').fill(kind === 'block' ? '65' : '6')
    await page.getByRole('button', { name: '开始执行' }).click()
    if (kind === 'approval') await expect(page.locator('.rt-gate')).toBeVisible()
    else if (kind === 'read') await expect(page.locator('.rt-result')).toBeVisible()
    else await expect(page.locator('.rt-objective')).toContainText('已拦截')
  }
  const sid = page.url().split('/').at(-1)
  await page.goto('/#overview/sessions?focus=' + sid)
  await expect(page.locator('.live-rail a')).toHaveCount(4)
  await expect(page.locator('.live-aside .rt-gate')).toBeVisible()
  await capture(page, 'overview-sessions')
  await capture(page, 'overview-phone', 393, 852)
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.getByRole('button', { name: /库存查询.*已完成/ }).click()
  await expect(page.locator('.live-aside')).toContainText('可用库存')
  await capture(page, 'overview-node')
})
