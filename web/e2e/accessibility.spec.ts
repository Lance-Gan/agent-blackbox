import { expect, test } from '@playwright/test'
import { scan } from './scan'

test('a paused animation cannot stall the accessibility scan', async ({ page }) => {
  await page.setContent(
    '<!doctype html><html lang="en"><head><title>Blackbox</title></head>' +
      '<body><main><h1>Execution history</h1></main></body></html>',
  )
  const heading = page.getByRole('heading')
  await heading.evaluate(async (element) => {
    const paused = element.animate([{ transform: 'translateY(0)' }, { transform: 'translateY(1px)' }], 500)
    paused.pause()
    await paused.ready
  })
  await scan(page, 'paused-animation')
  expect(await heading.evaluate((element) => element.getAnimations()[0]?.playState)).toBe('paused')
})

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
  const nav = page.getByRole('navigation', { name: '主导航' })
  for (const path of [
    'approvals',
    'operations',
    'runs',
    'agents',
    'tools',
    'policies',
    'time',
    'simulation',
    'lab',
    'audit',
    'settings',
  ]) {
    await nav.locator('a[href="#' + path + '"]').click()
    await expect(nav.locator('a[aria-current=page]')).toHaveAttribute('href', '#' + path)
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
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible()
})
