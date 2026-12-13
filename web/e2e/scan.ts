import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

export async function scan(page: Page, view: string) {
  // Re-read the active transitions. A removed or paused animation can leave a captured
  // finished promise pending forever. A surface that never settles still fails this check.
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const moving = document
            .getAnimations()
            .filter(
              (animation) =>
                animation.playState === 'running' &&
                animation.playbackRate !== 0 &&
                Number(animation.effect?.getComputedTiming().endTime) < 1000,
            )
          return { fonts: document.fonts.status, transitions: moving.length }
        }),
      {
        message: view + ' should settle before the accessibility scan',
        timeout: 5000,
        intervals: [40, 80, 120],
      },
    )
    .toEqual({ fonts: 'loaded', transitions: 0 })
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
