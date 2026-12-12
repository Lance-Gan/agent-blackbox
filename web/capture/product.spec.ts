import { expect, test } from '@playwright/test'
import { resolve } from 'node:path'

test('capture real workflow states for the documentation', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  const shoot = async (name: string, width = 1440, height = 925) => {
    await page.setViewportSize({ width, height })
    await expect(page.locator('.toast')).toBeHidden()
    await page.evaluate(() => document.fonts.ready)
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.mouse.move(0, 0)
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true)
    await page.screenshot({
      path: resolve('..', 'docs', 'images', name + '.png'),
      animations: 'disabled',
      caret: 'hide',
      fullPage: false,
    })
  }
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '等待人工审批' })).toBeVisible()
  await expect(page.locator('.live')).toHaveText('实时连接')
  await expect(page.locator('.runs-table tbody tr')).toHaveCount(5)
  await shoot('overview')
  await shoot('mobile', 393, 852)
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.getByRole('button', { name: '审核操作' }).click()
  await expect(page.getByRole('dialog')).toContainText('¥3,500')
  await shoot('approval', 1440, 960)
  await page.getByLabel('审批意见').fill('已核对订单与原支付记录')
  await page.getByRole('button', { name: '批准并继续' }).click()
  await expect(page.getByRole('heading', { name: '执行已核验' })).toBeVisible()
  await page.getByRole('button', { name: '时间回放' }).click()
  await expect(page.locator('.timeline button')).toHaveCount(9)
  await page.locator('.timeline button').nth(5).click()
  await expect(page.locator('.event-detail')).toContainText('发起人工审批')
  await shoot('replay', 1440, 1060)
  await page.getByRole('link', { name: '安全策略' }).click()
  await expect(page.getByLabel('returns-desk 自动额度')).toHaveValue('200')
  await shoot('policies', 1440, 968)
  await page.getByRole('link', { name: '评估实验室' }).click()
  await expect(page.locator('.compare-grid')).toContainText('100%')
  await shoot('evaluation')
  expect(errors).toEqual([])
})
