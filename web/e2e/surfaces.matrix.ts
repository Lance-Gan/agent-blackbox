import { expect, test, type Page } from '@playwright/test'
import { scan } from './scan'
import { baseURL } from './signIn'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

const desktop = 1440
const sizes = [desktop, 360, 320]

async function inspect(page: Page, label: string, ready: string) {
  await expect(page.locator(ready).first(), label).toBeVisible()
  for (const width of sizes) {
    const name = label + '-' + width
    await test.step(name, async () => {
      await page.setViewportSize({ width, height: 940 })
      await scan(page, name)
      await expect.soft
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth), { message: name })
        .toBeLessThanOrEqual(0)
    })
  }
  await page.setViewportSize({ width: desktop, height: 940 })
}

// Use the same task and evidence at all widths. Resolve live links instead of seeding IDs or
// relying on the order in which templates happen to be displayed in a shared workspace.
async function workspace(page: Page, english: boolean) {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const link = (name: string) => page.getByRole('link', { name, exact: true })
  await page.goto('/#overview')
  await inspect(page, 'overview', '.node.approval.waiting')
  await page.goto('/#simulation/drill')
  await inspect(page, 'start', '.drill-diagram')
  await button(english ? 'Start capture' : '开始采集').click()
  await expect(page.locator('.drill-point')).toContainText(english ? 'Step 4 blocked' : '第 4 步已拦截')
  await inspect(page, 'blocked', '.drill-point')
  await button(english ? 'Run 3 comparisons' : '运行 3 组对照').click()
  await expect(page.locator('.drill-stamp')).toHaveCount(3)
  await inspect(page, 'result', '.drill-stamp.recovered')
  const drill = page.url()
  await page.locator('.recovery-interval').click()
  await inspect(page, 'recovery-range', '.tm-range')
  await page.getByLabel(english ? 'End event' : '终点事件', { exact: true }).selectOption({ index: 5 })
  await page.locator('.tm-range-help summary').click()
  await inspect(page, 'extended-range', '.tm-range-help code')
  await page.goto(drill)
  await link(english ? 'Review 4 tool choices' : '复查 4 次工具选择').click()
  await button(english ? 'Preview 4 nodes' : '预览 4 个节点').click()
  await button(english ? 'Run local comparison' : '开始本地对照').click()
  await expect(page.locator('.dc-report.pass')).toBeVisible()
  await inspect(page, 'decision', '.outcome-map')
  await page.goto(drill)
  await page.locator('.drill-stamp.recovered').click()
  await expect(page.locator('.tm-detail h3')).toHaveText(
    english ? 'Agent session recovered' : '恢复 Agent 会话',
  )
  await inspect(page, 'seek', '.tm-detail')
  await page.goto(drill)
  await link(english ? 'Compare Stop on shortage' : '对比缺货提前停止').click()
  await inspect(page, 'compare', '.dv-top')
  await page.goto(drill)
  await link(english ? 'Evaluation report' : '评估报告').click()
  await inspect(page, 'session-report', '.outcome-map')

  const pages = [
    ['overview/sessions', '.live-card'],
    ['runs', '.runs-table tbody tr'],
    ['operations', '.traffic-columns'],
    ['operations/sessions', '.traffic-columns'],
    ['operations/sandbox', '.traffic-columns'],
    ['agents', '.rt-filters'],
    ['tools', '.catalog-layout'],
    ['tools/inventory.reserve', '.binding-map'],
    ['approvals', '.approval-summary'],
    ['policies', '.policy-limits'],
    ['audit', '.audit-table tbody tr'],
    ['time', '.tm-feature'],
    ['simulation', '.sl-log'],
    ['lab', '.outcome-map'],
    ['lab/sessions', '.experiment-guide'],
    ['lab/decisions', '.experiment-guide'],
    ['settings', '.api-address'],
  ]
  for (const [route, marker] of pages) {
    await page.goto('/#' + route)
    await inspect(page, route.replaceAll('/', '-'), marker)
  }
}

for (const language of ['en', 'zh-CN'] as const) {
  const english = language === 'en'
  for (const theme of ['light', 'dark']) {
    test.describe(language + ' / ' + theme, () => {
      test.use({ storageState: { cookies: [], origins: [] }, locale: english ? 'en-US' : 'zh-CN' })
      test.beforeEach(async ({ page }) => {
        await page.addInitScript(
          ({ lang, theme }) => {
            localStorage.setItem('bb:theme', theme)
            if (lang === 'zh-CN') localStorage.setItem('bb:locale', lang)
          },
          { lang: language, theme },
        )
      })
      test('workspace, drill and reports', async ({ page }) => {
        const errors: string[] = []
        page.on('pageerror', (e) => errors.push(e.message))
        await workspace(page, english)
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        await expect(page.locator('html')).toHaveAttribute('lang', language)
        expect(errors).toEqual([])
      })
      test.describe('self-hosted', () => {
        test.use({ baseURL, ignoreHTTPSErrors: true })
        test('sign in', async ({ page }) => {
          await page.goto('/')
          await expect(
            page.getByRole('link', { name: english ? 'Continue with SSO' : '使用单点登录' }),
          ).toBeVisible()
          await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
          await expect(page.locator('html')).toHaveAttribute('lang', language)
          await inspect(page, 'sign-in', '.login-entry')
        })
      })
    })
  }
}
