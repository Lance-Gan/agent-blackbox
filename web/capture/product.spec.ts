import { expect, test } from '@playwright/test'
import { resolve } from 'node:path'

test('capture real workflow states for the documentation', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  const shoot = async (name: string, width = 1440, height = 925) => {
    await page.setViewportSize({ width, height })
    await expect(page.locator('.toast')).toBeHidden()
    await page.evaluate(() => document.fonts.ready)
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.mouse.move(0, 0)
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true)
    const only = process.env.BB_CAPTURE_ONLY?.split(',')
    if (only && !only.includes(name)) return
    if (process.env.BB_CAPTURE_BUDGET_ONLY && !['policies', 'budget'].includes(name)) return
    if (
      process.env.BB_CAPTURE_LAB_ONLY &&
      !['evaluation', 'gate', 'suite', 'library', 'label', 'replay'].includes(name)
    )
      return
    if (process.env.BB_CAPTURE_REGRESSION_ONLY && !['suite', 'library', 'label', 'replay'].includes(name))
      return
    await page.screenshot({
      path: resolve('..', 'docs', 'images', name + '.png'),
      animations: 'disabled',
      caret: 'hide',
      fullPage: false,
    })
  }
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '等待人工审批' })).toBeVisible()
  await expect(page.locator('.live')).toHaveText('实时连接')
  await expect(page.locator('.runs-table tbody tr')).toHaveCount(5)
  await shoot('overview')
  await shoot('mobile', 393, 852)
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.getByRole('button', { name: '事件耗时' }).click()
  await expect(page.locator('.interval-log button')).toHaveCount(6)
  await shoot('intervals')
  await page.locator('nav a[href="#operations"]').click()
  await expect(page.locator('.traffic-columns a')).toHaveCount(24)
  await shoot('operations')
  await page.locator('nav a[href="#overview"]').click()
  await expect(page.getByRole('heading', { name: '等待人工审批' })).toBeVisible()
  await page.getByRole('button', { name: '审核操作' }).click()
  await expect(page.getByRole('dialog')).toContainText('¥3,500')
  await shoot('approval', 1440, 960)
  await page.getByLabel('审批意见').fill('已核对订单与原支付记录')
  await page.getByRole('button', { name: '批准并继续' }).click()
  await expect(page.getByRole('heading', { name: '执行已核验' })).toBeVisible()
  await page.getByRole('button', { name: '时间回放' }).click()
  await expect(page.locator('.timeline button')).toHaveCount(9)
  await page.locator('.timeline button').nth(5).click()
  await expect(page.locator('.event-detail')).toContainText('发起人工审批')
  await shoot('replay', 1440, 1060)
  await page.getByRole('button', { name: '制作用例' }).click()
  await page.getByLabel('用例标题').fill('高额退货转人工审批')
  await page.getByLabel('预期判定').selectOption('approval')
  await page.getByLabel('测试说明').fill('商品已退回仓库，申请原路退还全部货款。')
  await page.getByLabel('预期判定').blur()
  await page.getByLabel('测试说明').blur()
  await shoot('label', 1440, 1000)
  await page.keyboard.press('Escape')
  await page.getByRole('link', { name: '安全策略' }).click()
  await expect(page.getByLabel('returns-desk 自动额度')).toHaveValue('200')
  await shoot('policies', 1440, 968)
  await page.getByRole('button', { name: '新建任务' }).click()
  await page.getByRole('dialog').getByLabel('退款业务号').fill('RET-2026-008')
  await page.getByLabel('任务说明').fill('退货已签收，申请按原支付路径退款。')
  await page.getByLabel('任务说明').blur()
  await shoot('reference', 1440, 1070)
  await page.keyboard.press('Escape')
  await page.getByLabel('自动退款上限').fill('5000')
  await page.getByRole('button', { name: '保存策略' }).click()
  await expect(page.locator('.impact-row.sample').first()).toContainText('放宽')
  await shoot('impact', 1440, 1024)
  await page.getByRole('dialog').getByRole('button', { name: '取消' }).click()
  await page.getByRole('button', { name: '重置', exact: true }).click()
  await page.getByRole('button', { name: '退款预算' }).click()
  await page.getByLabel('工作区 24 小时上限').fill('20000')
  await page.getByLabel('refund-assistant 24 小时上限').fill('10000')
  await page.getByLabel('returns-desk 24 小时上限').fill('3500')
  await page.getByRole('button', { name: '应用到草稿' }).click()
  await page.getByRole('button', { name: '保存策略' }).click()
  await page.getByRole('button', { name: '确认生效' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: /退款预算/ }).click()
  await expect(page.locator('.budget-row.budget-workspace')).toContainText('¥20,000')
  await shoot('budget', 1440, 1100)
  // Restore this fixture's original limits. The paid demo order already consumed budget,
  // and later captures must be able to request independent approvals.
  for (const name of ['工作区', 'refund-assistant', 'returns-desk']) {
    await page.getByLabel(name + ' 24 小时上限').clear()
  }
  await page.getByRole('button', { name: '应用到草稿' }).click()
  await page.getByRole('button', { name: '保存策略' }).click()
  await expect(page.getByRole('dialog')).toContainText('关闭工作区和所有 Agent')
  await page.getByRole('button', { name: '确认生效' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('link', { name: '评估实验室' }).click()
  await expect(page.locator('.compare-grid')).toContainText('100%')
  await shoot('evaluation')
  await page.getByRole('button', { name: '配置测试集' }).click()
  await expect(page.locator('.suite-summary')).toContainText('16 个用例')
  await shoot('suite', 1440, 960)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '发布检查' }).click()
  await page.getByRole('button', { name: '执行检查' }).click()
  await expect(page.getByRole('dialog')).toContainText('符合发布条件')
  await shoot('gate', 1440, 1000)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '配置测试集' }).click()
  const modal = page.getByRole('dialog')
  await modal.getByRole('button', { name: '保存版本' }).click()
  await modal.getByLabel('测试集名称').fill('售后退款 · 审批边界与风险拦截')
  await modal.getByRole('button', { name: '确认保存' }).click()
  await expect(modal.locator('.library-hash')).toBeVisible()
  await modal.getByRole('button', { name: '编辑用例' }).click()
  const raw = modal.locator('.suite-editor')
  const cases = JSON.parse(await raw.inputValue())
  cases.push({
    ...cases[2],
    title: '退回部分订单金额',
    intent: { ...cases[2].intent, order_id: 'CASE-17', amount_cents: 150000 },
    snapshot: { ...cases[2].snapshot, order_id: 'CASE-17' },
  })
  await raw.fill(JSON.stringify(cases))
  await modal.getByRole('button', { name: '校验并预览' }).click()
  await modal.getByRole('button', { name: '保存版本' }).click()
  await modal.getByRole('button', { name: '确认保存' }).click()
  await expect(modal.locator('.suite-summary')).toContainText('v2')
  await modal.getByRole('button', { name: '版本库' }).click()
  await modal.getByRole('button', { name: '版本', exact: true }).first().click()
  await expect(modal.locator('.library-item')).toHaveCount(2)
  await shoot('library', 1440, 925)
  expect(errors).toEqual([])
})
