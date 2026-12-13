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

test('a rolling restart preserves an unsent task and resumes the last complete cursor', async ({ page }) => {
  const cursors: number[] = []
  const writes: string[] = []
  let begin!: () => void
  const release = new Promise<void>((resolve) => {
    begin = resolve
  })
  let refreshed = false
  page.on('request', (r) => {
    const path = new URL(r.url()).pathname
    if (path === '/v1/runtime/sessions' && r.method() === 'POST') writes.push(path)
    if (path === '/v1/runtime/catalog' && cursors.length >= 3) refreshed = true
  })
  await page.route('**/v1/events/stream?*', async (route) => {
    const url = new URL(route.request().url())
    const after = Number(url.searchParams.get('after'))
    cursors.push(after)
    if (cursors.length === 1) {
      // A complete frame, a stale delivery and a tail interrupted by shutdown.
      await release
      return route.fulfill({
        contentType: 'text/event-stream; charset=utf-8',
        body: `id: ${after}\nevent: cursor\ndata: {}\n\nid: ${after - 1}\nevent: cursor\ndata: {}\n\nid: ${after + 1}\nevent: cursor`,
      })
    }
    // A reverse proxy's HTML fallback must not be interpreted as an SSE frame.
    if (cursors.length === 2) return route.fulfill({ contentType: 'text/html', body: 'id: 922337\n\n' })
    return route.continue()
  })
  await page.goto('/#agents')
  await page.getByRole('button', { name: '运行 fulfillment', exact: true }).click()
  const objective = page.getByLabel('任务目标')
  const text = '只核对库存，不自动提交。'
  await objective.fill(text)
  begin()
  await expect(page.locator('.live')).toHaveText('正在重连')
  await expect.poll(() => cursors.length).toBeGreaterThanOrEqual(3)
  await expect(page.locator('.live')).toHaveText('实时连接')
  await expect.poll(() => refreshed).toBe(true)
  expect(cursors[0]).toBeGreaterThan(0)
  expect(cursors.slice(0, 3)).toEqual(Array(3).fill(cursors[0]))
  await expect(objective).toHaveValue(text)
  await expect(objective).toBeFocused()
  expect(writes).toEqual([])
})
