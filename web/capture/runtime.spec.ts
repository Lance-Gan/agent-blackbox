import { expect, test, type Page } from '@playwright/test'
import { resolve } from 'node:path'

export async function capture(page: Page, name: string, width = 1440, height = 960) {
  const only = process.env.BB_CAPTURE_ONLY?.split(',')
  if (only && !only.includes(name)) return
  await page.setViewportSize({ width, height })
  await expect(page.locator('.toast')).toBeHidden()
  await page.evaluate(async () => {
    await document.fonts.ready
    window.scrollTo(0, 0)
  })
  await page.mouse.move(0, 0)
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    .toBe(true)
  await page.screenshot({
    path: resolve('..', 'docs', 'images', name + '.png'),
    animations: 'disabled',
    caret: 'hide',
  })
}

test('capture the native catalog and a live independent review', async ({ page }) => {
  await page.goto('/#tools/inventory.reserve')
  await expect(page.locator('.tool-identity')).toContainText('库存预留')
  await capture(page, 'catalog')
  await capture(page, 'catalog-mobile', 393, 852)
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.getByRole('button', { name: '使用此工具' }).click()
  await expect(page.getByLabel('商品 SKU')).toBeVisible()
  await page.getByLabel('申请件数').fill('12')
  await capture(page, 'launch')
  await page.getByRole('button', { name: '开始执行' }).click()
  await expect(page.getByRole('button', { name: '审核库存预留' })).toBeVisible()
  await capture(page, 'runtime')
  await capture(page, 'runtime-mobile', 393, 852)
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.getByRole('button', { name: '审核库存预留' }).click()
  await capture(page, 'reservation')
  await page.getByRole('button', { name: '批准预留' }).click()
  await expect(page.locator('.rt-result')).toContainText('库存预留已核验')
  await capture(page, 'reservation-verified')
  await page.locator('nav a[href="#agents"]').click()
  await expect(page.locator('.rt-table-row').first()).toBeVisible()
  await capture(page, 'agents')
  await page.locator('nav a[href="#tools"]').click()
  await page.locator('a[href="#tools?tab=agents"]').first().click()
  await expect(page.locator('.grant-row').first()).toBeVisible()
  await capture(page, 'profiles')
})
