import { expect, type Page } from '@playwright/test'

export async function expectReviewFits(page: Page) {
  const original = page.viewportSize()
  const dialog = page.getByRole('dialog')
  await expect(dialog.locator('.modal-head > button')).toBeVisible()
  await expect(dialog.locator('.modal-actions .btn.destructive')).toBeVisible()
  await expect(dialog.locator('.modal-actions .btn.primary')).toBeVisible()
  try {
    for (const width of [320, 340, 375, 393, 540, 541, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 })
      // Right-aligned buttons can overflow to the left without increasing scrollWidth.
      await expect
        .poll(
          () =>
            dialog.evaluate((el) => {
              const left = el.getBoundingClientRect().left + el.clientLeft
              const right = left + el.clientWidth
              const controls = el.querySelectorAll(
                '.modal-head > button, .modal-actions .btn, .review-amount, .balance, .runtime-proof[open], .reservation-review > div',
              )
              const numbers = el.querySelectorAll(
                '.reservation-review strong, .review-amount strong, .balance b',
              )
              return Math.max(
                el.scrollWidth - el.clientWidth,
                ...Array.from(numbers, (n) => n.clientHeight - parseFloat(getComputedStyle(n).lineHeight)),
                ...Array.from(controls, (control) => {
                  const box = control.getBoundingClientRect()
                  return Math.max(
                    left - box.left,
                    box.right - right,
                    control.scrollWidth - control.clientWidth,
                  )
                }),
              )
            }),
          { message: `The approval dialog and every action fit at ${width}px` },
        )
        .toBeLessThanOrEqual(1)
    }
  } finally {
    if (original) await page.setViewportSize(original)
  }
}

// Change language in a sibling tab so the reviewer never has to leave their open decision.
export async function checkRuntimeReview(page: Page) {
  const dialog = page.getByRole('dialog')
  const note = await dialog.getByRole('textbox').inputValue()
  const proof = dialog.locator('.runtime-proof > code').first()
  await dialog.locator('.runtime-proof > summary').click()
  await expect(proof).toBeVisible()
  const fingerprint = await proof.innerText()
  const settings = await page.context().newPage()
  try {
    await settings.goto('/#approvals')
    for (const lang of ['en', 'zh-CN']) {
      const name = lang === 'en' ? 'English · 切换为英文' : '中文 · Switch to Chinese'
      await settings.getByRole('button', { name, exact: true }).click()
      await expect(page.locator('html')).toHaveAttribute('lang', lang)
      await expectReviewFits(page)
      await expect(dialog.getByRole('textbox')).toHaveValue(note)
      await expect(proof).toHaveText(fingerprint)
    }
  } finally {
    await settings.close()
  }
}
