import { test, expect } from '@playwright/test'
import { scan } from './scan'

// Exercise the actual production split points. Never inject a fault into an
// operator-provided deployment.
test.skip(Boolean(process.env.BB_E2E_URL), 'requires the isolated build')
test('a missing page chunk leaves navigation usable and never retries a mutation', async ({ page }) => {
  const writes: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/runtime\/(sessions|experiments|benchmarks)$/.test(r.url()))
      writes.push(r.url())
  })
  await page.goto('/#runs')
  await page.route('**/assets/Agents-*.js', (route) => route.abort('failed'), { times: 1 })
  await page.locator('nav a[href="#agents"]').click()
  await expect(page.getByRole('alert')).toContainText('此视图暂时无法显示')
  await expect(page.locator('nav a[aria-current=page]')).toHaveAttribute('href', '#agents')
  await scan(page, 'chunk-error')
  await page.getByRole('link', { name: '查看运行记录' }).click()
  await expect(page.locator('.runs-table')).toBeVisible()
  await page.locator('nav a[href="#agents"]').click()
  await page.getByRole('button', { name: '重新加载页面' }).click()
  await expect(page.getByRole('button', { name: '运行 fulfillment' })).toBeVisible()
  await page.route('**/assets/Launch-*.js', (route) => route.abort('failed'), { times: 1 })
  await page.getByRole('button', { name: '运行 fulfillment' }).click()
  await expect(page.getByRole('dialog')).toContainText('打开会话失败')
  await page.getByRole('button', { name: '返回工作台' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '运行 fulfillment' })).toBeVisible()
  expect(writes).toEqual([])
})
