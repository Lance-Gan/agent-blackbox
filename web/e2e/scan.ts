import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

export async function scan(page: Page, view: string) {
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
