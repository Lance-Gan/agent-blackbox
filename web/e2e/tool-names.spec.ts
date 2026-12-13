import { expect, test } from '@playwright/test'
import { scan } from './scan'

// Match the longest namespace, operation, field and agent allowed by the contracts.
// Change the response only in this browser. No catalog, permissions or tasks are saved.
test('a long external tool has one readable name that copies exactly, including on a narrow screen', async ({
  page,
}) => {
  const name = 'enterprise_warehouse_ops.check_warehouse_snapshot_version'
  const actor = 'customer_success.' + 'e'.repeat(47)
  const field = 'warehouse_reference_' + 'd'.repeat(20)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/v1/runtime/catalog', async (route) => {
    const source = await route.fetch()
    const raw = (await source.text())
      .replaceAll('inventory.check', name)
      .replaceAll('stock_version', field)
      .replaceAll('fulfillment', actor)
    const data = JSON.parse(raw)
    for (const item of data.tools) {
      if (item.manifest.name === name) {
        item.manifest.driver = 'https'
        item.manifest.description = '库存核对 · ' + 'multiple_regions'.repeat(14)
      }
    }
    await route.fulfill({ response: source, json: data })
  })
  await page.goto('/#tools/' + name)
  const identity = page.locator('.tool-identity')
  await expect(identity.locator('h2')).toHaveText(name)
  await expect(identity).toContainText(name)
  await expect(page.locator('.tool-row[aria-current]')).toHaveText(name)
  await expect(page.locator('.binding-map')).toContainText(field)
  await expect(page.locator('.tool-strip')).toContainText('HTTPS 网关')
  const copy = identity.getByRole('button', { name: '复制工具名称' })
  for (const width of [1440, 1024, 760, 390, 320]) {
    await page.setViewportSize({ width, height: 855 })
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0)
    expect(await identity.innerText().then((text) => text.split(name).length - 1)).toBe(1)
    expect(await identity.locator('.identifier').evaluate((el) => el.textContent)).toBe(name)
    await expect(copy).toBeVisible()
  }
  await scan(page, 'tool-names-narrow')
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          document.body.dataset.copied = value
        },
      },
    })
  })
  await copy.click()
  await expect(page.locator('body')).toHaveAttribute('data-copied', name)
  await expect(identity.getByRole('button', { name: '已复制' })).toBeVisible()
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }),
  )
  await identity.locator('button[title="已复制"]').click()
  await expect(page.locator('.toast')).toContainText('剪贴板不可用')
  await expect(identity.locator('.identifier')).toHaveText(name)
  await page.locator('.binding-links a[href="#tools/inventory.reserve"]').click()
  await expect(page.locator('.binding-self')).toContainText('库存预留')
  await expect(page.locator('.binding-links a .identifier')).toHaveText(name)
  expect(errors).toEqual([])
})
