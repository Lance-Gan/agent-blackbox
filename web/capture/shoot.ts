import { expect, type Page } from '@playwright/test'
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
