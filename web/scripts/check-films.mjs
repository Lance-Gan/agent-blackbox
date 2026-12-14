// Play the real MP4s with an H.264-capable browser. No application server or accounts required.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import AxeBuilder from '@axe-core/playwright'
import { chromium, expect } from '@playwright/test'

const dir = process.argv[2] || 'dist/films'
const url = dir.startsWith('https://') ? dir : pathToFileURL(resolve(dir, 'index.html')).href
const browser = await chromium.launch({ channel: process.env.BB_BROWSER || 'chrome' })
const errors = []
try {
  const context = await browser.newContext({ locale: 'zh-CN', reducedMotion: 'reduce' })
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  const assets = [
    '.',
    'index.html',
    'player.css',
    'player.js',
    'trailer.webp',
    'demo.webp',
    'product-film.mp4',
    'walkthrough.mp4',
  ]
  const allowed = new Set(assets.map((name) => new URL(name, url).href))
  page.on('request', (request) => {
    const asset = new URL(request.url())
    asset.search = ''
    if (!allowed.has(asset.href)) errors.push('Unexpected request ' + asset.href)
  })
  // Keep the operator's actual clipboard untouched.
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.shared = text
        },
      },
    }),
  )
  const screen = page.locator('#screen')
  const pause = () => screen.evaluate((v) => v.pause())
  const waitForFrame = () =>
    page.waitForFunction(
      () => {
        const v = document.querySelector('video')
        return !v.seeking && v.readyState >= 2 && v.videoWidth > 0
      },
      null,
      { timeout: 20000 },
    )
  async function layout(width, height) {
    await page.setViewportSize({ width, height })
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'Overflow at ' + width,
    )
    const box = await screen.boundingBox()
    const ratio = await screen.evaluate((v) => v.videoWidth / v.videoHeight)
    assert.ok(Math.abs(box.width / box.height - ratio) < 0.01, 'Preserve the source aspect ratio')
  }
  async function scan() {
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze()
    assert.deepEqual(
      violations.flatMap((v) => v.nodes.map((n) => [v.id, n.target, n.failureSummary])),
      [],
    )
  }
  async function chapters(count, cues) {
    await expect(page.locator('#chapters button')).toHaveCount(count)
    await expect(page.locator('#transcript button')).toHaveCount(cues)
    for (const button of await page.locator('#chapters button').all()) {
      const second = parseFloat((await button.locator('time').getAttribute('datetime')).slice(2))
      await button.click()
      await waitForFrame()
      await pause()
      assert.ok(Math.abs((await screen.evaluate((v) => v.currentTime)) - second) < 1)
      await expect(button).toHaveAttribute('aria-current', 'true')
      await expect(page.locator('#transcript [aria-current] span')).toHaveText(
        await page.locator('#caption').innerText(),
      )
    }
  }

  await page.goto(url + '?film=unknown&t=-5')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page.locator('h1')).toHaveText('A ¥5,000 decision')
  await expect(page.locator('#save')).toHaveAttribute('href', 'product-film.mp4')
  await page.locator('#cover').press('Enter')
  await page.waitForFunction(() => document.querySelector('video').currentTime > 0.2)
  await pause()
  assert.equal(await screen.evaluate((v) => v.duration), 52)
  await layout(1440, 900)
  await scan()
  await layout(320, 640)
  await chapters(8, 15)
  await page.locator('#speed').selectOption('1.5')
  await page.locator('#next').click()
  await waitForFrame()
  await pause()
  assert.equal(await screen.evaluate((v) => v.playbackRate), 1.5)
  await page.locator('#speed').selectOption('1')
  await expect(page.locator('#save')).toHaveAttribute('href', 'walkthrough.mp4')
  await layout(1280, 800)
  await chapters(11, 20)
  await page.locator('summary').click()
  await page.locator('#transcript button').last().click()
  await waitForFrame()
  await pause()
  await expect(page.locator('#caption')).toContainText('#118')
  await page.locator('nav a[data-film="trailer"]').click()
  await page.locator('nav a[data-film="demo"]').click()
  await expect(page.locator('#cover')).toBeVisible()
  await page.locator('#cover').click()
  await waitForFrame()
  await pause()
  assert.deepEqual(
    await screen.evaluate((v) =>
      Array.from(v.textTracks, (track) => {
        track.mode = 'hidden'
        return track.cues.length
      }),
    ),
    [20, 20],
  )

  await page.goto(url + '?film=demo&t=40&ignore=1#private')
  await waitForFrame()
  await expect(screen).toHaveJSProperty('currentTime', 40)
  await expect(page.locator('#caption')).toContainText('#55')
  await page.locator('#language').click()
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await expect(page.locator('#caption')).toContainText('#62')
  await page.locator('#cc').click()
  await expect(page.locator('#caption')).toHaveText('回放失联与接管')
  await page.locator('#cc').click()
  await page.locator('#share').click()
  const shared = new URL(await page.evaluate(() => window.shared))
  assert.equal(shared.search, '?film=demo&t=40&lang=zh')
  assert.equal(shared.hash, '')
  assert.equal(shared.protocol, 'https:')
  await layout(390, 844)
  await page.locator('summary').click()
  await scan()
  await layout(320, 640)
  assert.deepEqual(errors, [])
  console.log(
    'Two MP4s, 19 chapters, 35 bilingual cues, keyboard playback, shared links, responsive layout and axe checks passed.',
  )
} finally {
  await browser.close()
}
