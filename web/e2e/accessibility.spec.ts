import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

async function scan(page: Page, view: string) {
  await page.evaluate(async () => {
    await document.fonts.ready
    // Inspect the settled surface after dialog fades and short hover transitions.
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => Number(a.effect?.getComputedTiming().endTime) < 1000)
        .map((a) => a.finished),
    )
  })
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  const affected = violations.flatMap(({ id, nodes }) =>
    nodes.map(({ target, failureSummary }) => ({ rule: id, target: target.join(' '), failureSummary })),
  )
  if (affected.length)
    await test
      .info()
      .attach(view + '.json', { body: JSON.stringify(affected), contentType: 'application/json' })
  expect.soft(affected, view).toEqual([])
}

test('keyboard and accessibility checks for the execution, approval and replay flow', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '等待人工审批' })).toBeVisible()
  await scan(page, 'overview')
  await page.keyboard.press('Control+k')
  await expect(page.getByLabel('快速查找运行')).toBeFocused()
  await scan(page, 'search')
  await page.keyboard.press('Escape')
  const button = page.getByRole('button', { name: '审核操作' })
  await button.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('审批意见')).toBeVisible()
  await scan(page, 'approval')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(button).toBeFocused()
  await page.getByRole('button', { name: '时间回放' }).click()
  await expect(page.getByRole('slider')).toBeVisible()
  await scan(page, 'replay')
  await page.getByRole('slider').focus()
  await page.keyboard.press('End')
  await expect(page.locator('.event-detail')).toContainText('发起人工审批')
  await scan(page, 'replay-review')
})

test('workspace pages and create controls have accessible labels and contrast', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '等待人工审批' })).toBeVisible()
  await page.getByRole('button', { name: '新建任务' }).click()
  await expect(page.getByLabel('退款业务号')).toBeVisible()
  await scan(page, 'create')
  await page.keyboard.press('Escape')
  for (const path of ['approvals', 'operations', 'runs', 'policies', 'lab', 'audit', 'settings']) {
    await page.locator('nav a[href="#' + path + '"]').click()
    await expect(page.locator('nav a[aria-current=page]')).toHaveAttribute('href', '#' + path)
    await expect(page.locator('main .panel').first()).toBeVisible()
    if (path === 'lab') await expect(page.getByRole('button', { name: /配置测试集.*项/ })).toBeVisible()
    await scan(page, path)
  }
})

test('narrow screens isolate the menu, keep nested dialogs independent and return focus', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '等待人工审批' })).toBeVisible()
  await scan(page, 'mobile-overview')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: '跳至主要内容' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('main')).toBeFocused()
  const trigger = page.getByRole('button', { name: '打开导航' })
  await trigger.focus()
  await page.keyboard.press('Enter')
  const drawer = page.getByRole('dialog', { name: '工作区导航' })
  await expect(drawer).toBeVisible()
  await page.locator('main').evaluate((el) => el.focus())
  expect(await drawer.evaluate((el) => el.contains(document.activeElement))).toBe(true)
  await scan(page, 'navigation')
  const help = drawer.getByRole('button', { name: '使用帮助' })
  await help.focus()
  await page.keyboard.press('Enter')
  const subdialog = page.getByRole('dialog', { name: '开始使用 Blackbox' })
  await expect(subdialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(subdialog).toHaveCount(0)
  await expect(help).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await trigger.click()
  await drawer.getByRole('link', { name: '审批中心' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused()
  await expect(drawer).toHaveCount(0)
  await trigger.click()
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect(drawer).toHaveCount(0)
  await expect(page.locator('nav')).toBeVisible()
})
