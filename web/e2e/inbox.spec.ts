import { expect, test } from '@playwright/test'
import { scan } from './scan'

// The overview total and the first page come from different endpoints. Simulate
// ten nearly identical labels without creating ten actual stock reservations.
test('a mixed queue distinguishes tool sessions while keeping the refund gate in reach', async ({ page }) => {
  const now = Date.now()
  const sessions = Array.from({ length: 10 }, (_, n) => ({
    id: 'ses_' + (n + 1).toString(16).padStart(8, '0') + '7'.repeat(24),
    target: 'inventory.reserve',
    status: 'awaiting_approval',
    agent: n === 2 ? 'a'.repeat(64) : 'fulfillment',
    objective: '核对库存与配送成本，确认后为客户预留商品。',
    created_at: now - n * 90000,
  }))
  await page.route('**/v1/overview', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), session_pending: 14 } })
  })
  await page.route('**/v1/runtime/sessions?status=awaiting_approval&limit=10', async (route) =>
    route.fulfill({ json: sessions }),
  )
  await page.goto('/#overview')
  await expect(page.locator('.node.approval.waiting')).toBeVisible()
  await page.goto('/#approvals')
  const inbox = page.locator('.tool-inbox')
  const rows = inbox.locator('.session-inbox')
  await expect(inbox.locator('.queue-total')).toHaveText('14')
  await expect(rows).toHaveCount(3)
  await expect(inbox.locator('.inbox-id code')).toHaveText(['ses_00000001', 'ses_00000002', 'ses_00000003'])
  await expect(inbox.getByRole('link', { name: '查看全部' })).toHaveAttribute(
    'href',
    '#agents?status=awaiting_approval',
  )
  const expand = inbox.getByRole('button', { name: '展开本页 10 项' })
  await expect(page.getByRole('heading', { name: '退款审批队列' })).toBeVisible()
  const gate = page.locator('.approval-evidence .threshold')
  await expect(gate).toBeInViewport()
  await expect(gate).toContainText('¥4,000')
  await scan(page, 'both-queues')
  await expand.press('Enter')
  await expect(rows).toHaveCount(10)
  await expect(rows.last()).toHaveAttribute('href', '#agents/' + sessions.at(-1)!.id)
  await inbox.getByRole('button', { name: '收起' }).press('Enter')
  await expect(expand).toBeFocused()
  await expect(rows).toHaveCount(3)
  await page.getByRole('button', { name: '切换深色外观' }).click()
  for (const w of [1100, 800, 530, 390, 320]) {
    await page.setViewportSize({ width: w, height: 840 })
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0)
    await expect(page.locator('.approval-summary').first()).toBeInViewport()
  }
  await scan(page, 'mixed-queue-320-dark')
})
