import { expect, test, type Page } from '@playwright/test'
import { baseURL } from './signIn'
import { expectReviewFits } from './reviewLayout'

// A new browser must open in English, even when the OS and navigator prefer Chinese.
test.use({
  storageState: { cookies: [], origins: [] },
  locale: 'zh-CN',
  screenshot: 'off',
  video: 'off',
  trace: 'off',
})
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const language = (page: Page, code: string) => expect(page.locator('html')).toHaveAttribute('lang', code)
const noSubmissions = (page: Page) => {
  const writes: string[] = []
  page.on('request', (r) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(r.method())) writes.push(new URL(r.url()).pathname)
  })
  return writes
}

test('English first visit, two-tab language changes and an uninterrupted human approval', async ({
  page,
  context,
}) => {
  await page.goto('/#overview')
  await language(page, 'en')
  await expect(page.locator('.node.approval.waiting')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Awaiting approval', exact: true })).toBeVisible()
  const picker = page.getByLabel('Switch tracked run')
  const run = await picker.inputValue()
  const other = await context.newPage()
  await other.goto('/#simulation/drill')
  await expect(button(other, 'Start capture')).toBeVisible()
  const writes = noSubmissions(page)
  const action = button(page, 'Review action')
  await action.click()
  const review = page.getByRole('dialog')
  await expect(review).toContainText('¥3,500')
  await page.keyboard.press('Escape')
  await expect(action).toBeFocused()
  await expect(picker).toHaveValue(run)
  expect(writes).toEqual([])
  await page.keyboard.press('Enter')
  await expect(review).toContainText('¥3,500')
  const reason = 'The customer requested a refund to the original payment method.'
  await expect(review).toContainText(reason)
  const digest = await review.locator('.fingerprint').textContent()
  const note = 'Order verified · 人工审批 · {0}'
  await page.getByLabel('Reviewer note (optional)').fill(note)
  await expectReviewFits(page)
  await button(other, '中文 · Switch to Chinese').click()
  await language(page, 'zh-CN')
  await expect(review.getByRole('textbox')).toHaveValue(note)
  await expect(review).toContainText(reason)
  await expect(button(page, '批准并继续')).toBeEnabled()
  await expectReviewFits(page)
  await button(other, 'English · 切换为英文').click()
  await language(page, 'en')
  await expect(page.getByLabel('Reviewer note (optional)')).toHaveValue(note)
  await expect(review.locator('.fingerprint')).toHaveText(digest!)
  await other.close()
  await expect(picker).toHaveValue(run)
  expect(writes).toEqual([])
  await button(page, 'Approve & resume').click()
  await expect(page.getByRole('heading', { name: 'Execution verified', exact: true })).toBeVisible()
  await expect(page.locator('.inspector')).toContainText('¥5,000.00')
  await expect(picker).toHaveValue(run)
  expect(writes).toHaveLength(1)
})

test('the first Tab reaches the current investigation without changing the route or starting work', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 })
  const writes = noSubmissions(page)
  await page.goto('/#simulation/drill')
  await expect(button(page, 'Start capture')).toBeVisible()
  const link = page.url()
  await page.keyboard.press('Tab')
  const skip = button(page, 'Skip to main content')
  await expect(skip).toBeFocused()
  await expect(skip).toBeInViewport()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('main')).toBeFocused()
  await expect(page).toHaveURL(link)
  const menu = button(page, 'Open navigation')
  await menu.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toBeFocused()
  await expect(page).toHaveURL(link)
  await expect(button(page, 'Start capture')).toBeEnabled()
  expect(writes).toEqual([])
})

test('compact language selector persists the choice, and invalid preferences fall back to English', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto('/#simulation/drill')
  await button(page, 'Open navigation').click()
  await page.locator('.mobile-workspace').click()
  await page.locator('.language-choice').getByText('简体中文').click()
  await language(page, 'zh-CN')
  await page.reload()
  await expect(button(page, '开始采集')).toBeVisible()
  await page.evaluate(() => localStorage.setItem('bb:locale', 'unsupported'))
  await page.reload()
  await language(page, 'en')
  await expect(button(page, 'Start capture')).toBeVisible()
})

for (const sourceLanguage of ['en', 'zh-CN'] as const) {
  test(
    sourceLanguage + ' recovery capture keeps the same evidence and identity in either language',
    async ({ page }) => {
      test.setTimeout(85000)
      const english = sourceLanguage === 'en'
      await page.goto('/#simulation/drill')
      const change = () => page.locator('.language-button:visible').click()
      if (!english) await change()
      await button(page, english ? 'Start capture' : '开始采集').click()
      await expect(page).toHaveURL(/#simulation\/drill\/ses_[a-f0-9]+$/)
      const capture = page.url()
      const key = capture.split('/').at(-1)
      const getSource = async () => (await page.request.get('/v1/runtime/sessions/' + key)).json()
      await expect(page.locator('.drill-point')).toContainText(english ? 'Step 4 blocked' : '第 4 步已拦截')
      const source = await getSource()
      expect(source.request.objective.startsWith('Recovery drill')).toBe(english)
      const budget = page.locator('.drill-budget input')
      await budget.fill('24')
      const writes = noSubmissions(page)
      await change()
      await expect(budget).toHaveValue('24')
      expect(writes).toEqual([])
      await button(page, english ? '运行 3 组对照' : 'Run 3 comparisons').click()
      await expect(page.locator('.drill-verdict.pass')).toBeVisible({ timeout: 35000 })
      const report = page.url()
      const endpoint = '/v1/runtime/experiments/' + report.split('/').at(-1)
      const result = async () => (await page.request.get(endpoint)).json()
      const record = await result()
      expect(record.spec.max_candidate_units).toBe(24)
      expect(record.results).toHaveLength(3)
      const before = writes.length
      await change()
      await language(page, sourceLanguage)
      await expect(page.locator('.drill-verdict.pass')).toContainText(
        english ? 'Candidate passed drill criteria' : '候选达到演练门槛',
      )
      await page.reload()
      await expect(page.locator('.drill-stamp')).toHaveCount(3)
      expect(await result()).toEqual(record)
      expect(await getSource()).toEqual(source)
      expect(writes.length).toBe(before)
      await page.goto(capture)
      await budget.fill('24')
      await button(page, english ? 'Run 3 comparisons' : '运行 3 组对照').click()
      await expect(page).toHaveURL(report)
      await page.route('**' + endpoint, async (route) => {
        const response = await route.fetch()
        const json = await response.json()
        json.spec.cases[0].event.hash = '0'.repeat(64)
        await route.fulfill({ response, json })
      })
      await page.reload()
      await expect(page.locator('main .alert.warn a[href*="lab/sessions/"]')).toBeVisible()
      await change()
      await expect(page.locator('main .alert.warn a[href*="lab/sessions/"]')).toBeVisible()
      await expect(page.locator('.drill-verdict')).toHaveCount(0)
    },
  )
}

test.describe('self-hosted sign in', () => {
  test.skip(!!process.env.BB_E2E_URL, 'Requires the isolated SSO fixture')
  test.use({ baseURL, ignoreHTTPSErrors: true })
  test('language control never submits a token or persists the draft', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('link', { name: 'Continue with SSO' })).toBeVisible()
    const writes = noSubmissions(page)
    const entry = page.locator('.login-entry input')
    const sample = 'local-form-placeholder'
    await entry.fill(sample)
    await button(page, '中文 · Switch to Chinese').click()
    await expect(page.getByRole('link', { name: '使用单点登录' })).toBeVisible()
    await expect(entry).toHaveValue(sample)
    expect(
      await page.evaluate(
        (draft) => [localStorage, sessionStorage].some((storage) => JSON.stringify(storage).includes(draft)),
        sample,
      ),
    ).toBe(false)
    await page.reload()
    await expect(entry).toHaveValue('')
    await language(page, 'zh-CN')
    expect(writes).toEqual([])
  })
})
