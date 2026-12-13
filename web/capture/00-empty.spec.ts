import { expect, test } from '@playwright/test'
import { capture } from './shoot'

test('capture session onboarding before any tool has run', async ({ page }) => {
  await page.goto('/#overview/sessions')
  await expect(page.locator('.live-intro')).toBeVisible()
  await capture(page, 'overview-empty')
})
