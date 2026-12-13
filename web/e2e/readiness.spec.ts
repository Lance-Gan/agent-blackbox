import { expect, test } from '@playwright/test'
import { retryAfter } from '../src/design/retry'
import { scan } from './scan'

test('Retry-After accepts server seconds and GMT dates without trapping a user on invalid values', () => {
  const now = Date.UTC(2026, 2, 21, 12)
  expect(retryAfter(' 65 ', now)).toBe(now + 65000)
  expect(retryAfter(new Date(now + 31000).toUTCString(), now)).toBe(now + 31000)
  for (const invalid of [
    null,
    '0',
    '-2',
    '1.5',
    new Date(now - 2000).toUTCString(),
    '9'.repeat(300),
    'tomorrow',
  ]) {
    expect(retryAfter(invalid, now)).toBeUndefined()
  }
})

test('a rate-limited statistics refresh preserves the dated reading, backs off and clears it on revocation', async ({
  page,
}) => {
  await page.clock.install()
  let responses = 0
  let mode: 'live' | 'limited' | 'forbidden' = 'live'
  await page.route('**/v1/operations?window=24h', async (route) => {
    responses++
    if (mode === 'limited')
      return route.fulfill({
        status: 429,
        headers: { 'Retry-After': '50' },
        contentType: 'text/plain',
        body: 'Too Many Requests',
      })
    if (mode === 'forbidden') return route.fulfill({ status: 403, json: { code: 'forbidden' } })
    return route.continue()
  })
  await page.goto('/#operations')
  const chart = page.locator('.traffic-columns')
  const warning = page.locator('main .error-note')
  const retry = warning.getByRole('button', { name: '重试' })
  await expect(chart).toBeVisible()
  mode = 'limited'
  await page.clock.fastForward(31000)
  await expect(warning).toContainText('HTTP 429')
  await expect(warning).toContainText('保留自')
  await expect(retry).toBeDisabled()
  await expect(chart).toBeVisible()
  const limited = responses
  await page.clock.fastForward(32000)
  expect(responses).toBe(limited)
  await page.setViewportSize({ width: 320, height: 882 })
  await scan(page, 'limited-statistics')
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
    .toBeLessThanOrEqual(0)
  mode = 'live'
  await page.clock.fastForward(20100)
  // A polling boundary may resolve the read before the manual action.
  if ((await warning.isVisible()) && (await retry.isEnabled())) await retry.click()
  await expect(warning).toHaveCount(0)
  await expect(chart).toBeVisible()
  expect(responses).toBeGreaterThan(limited)
  mode = 'forbidden'
  await page.clock.fastForward(32000)
  await expect(warning).toContainText('无权')
  await expect(chart).toHaveCount(0)
  await expect(warning).not.toContainText('保留自')
})

test('an empty or interrupted first read has an explicit way back', async ({ page }) => {
  let fail = true
  await page.route('**/v1/approvals?state=pending*', async (route) => {
    if (fail) return route.fulfill({ status: 429, body: 'null', contentType: 'application/json' })
    return route.fulfill({ status: 200, json: [] })
  })
  await page.goto('/#approvals')
  await expect(page.locator('.approval-queue')).toContainText('HTTP 429')
  await expect(page.locator('.approval-evidence')).toHaveCount(0)
  fail = false
  await page.locator('.approval-queue').getByRole('button', { name: '重试' }).click()
  await expect(page.locator('.approval-queue')).toContainText('当前没有审批记录')
  await expect(page.locator('.approval-queue a[href="#overview"]')).toBeVisible()
})
