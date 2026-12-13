import { expect, test, type TestInfo } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { scan } from './scan'

test.skip(!!process.env.BB_E2E_URL, 'The evidence viewer is built from the local checkout')

function build(info: TestInfo) {
  const target = info.outputPath('review.html')
  execFileSync(
    process.env.BB_TEST_PYTHON || resolve('..', '.venv', 'bin', 'python'),
    ['-I', 'scripts/build_review.py', '--output', target],
    { cwd: resolve('..') },
  )
  return target
}

test('three recordings and separate evidence chains are usable with the network disconnected', async ({
  page,
  context,
}, info) => {
  const requests: string[] = [],
    errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) requests.push(r.url())
  })
  await context.setOffline(true)
  await page.goto(pathToFileURL(build(info)).href)
  await expect(page.locator('#integrity')).toContainText('Verified · 329 events')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page.locator('#title')).toHaveText('From a refund hold to worker recovery')
  await expect(page.locator('#caption')).toContainText('A customer')
  await expect(page.locator('#walkthrough')).toHaveAttribute('aria-pressed', 'true')
  expect(
    await page
      .locator('video')
      .evaluate((v: HTMLVideoElement) => v.poster.startsWith('data:image/png;base64,')),
  ).toBe(true)
  await expect(page.locator('#chapters button')).toHaveCount(12)
  await expect(page.locator('#chapters time').last()).toHaveText('01:07')
  await expect(page.locator('#events button')).toHaveCount(118)
  await expect(page.locator('#summary')).toContainText('562 ms')
  await expect(page.locator('#control')).toBeHidden()
  await scan(page, 'offline-walkthrough')
  for (const width of [1060, 740, 510, 390, 320]) {
    await page.setViewportSize({ width, height: 845 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await page.setViewportSize({ width: 1366, height: 900 })
  await page.locator('#proof').click()
  await expect(page.locator('#selected')).toContainText('#62')
  await page.locator('#raw').click()
  const interval = JSON.parse(await page.locator('#content').innerText())
  expect(interval.events.map((e: { sequence: number }) => e.sequence)).toEqual([55, 62])
  expect(interval.elapsed_ms).toBe(562)
  await page.keyboard.press('Escape')
  await page.locator('#language').click()
  await expect(page.locator('#selected')).toContainText('#62')
  await expect(page.locator('#caption')).toContainText('客户')
  await page.locator('#language').click()
  await page.locator('#runtime').click()
  await expect(page.locator('video')).not.toHaveAttribute('poster', /.+/)
  await expect(page.locator('#title')).toHaveText('When a reservation is blocked')
  await expect(page.locator('#caption')).toContainText('Three steps')
  await expect(page.locator('video track')).toHaveCount(2)
  await expect(page.locator('video track[srclang=en]')).toHaveCount(1)
  await scan(page, 'offline-english')
  for (const width of [1060, 740, 510, 390, 320]) {
    await page.setViewportSize({ width, height: 845 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await page.setViewportSize({ width: 1366, height: 900 })
  await page.locator('#budget22').click()
  await page.locator('#search').fill('worker took over')
  await expect(page.locator('#selected')).toContainText('Worker took over')
  const original = await page.locator('#json').innerText()
  const movie = await page.locator('video').getAttribute('src')
  await page.locator('#language').click()
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await expect(page.locator('#budget22')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('video')).toHaveAttribute('src', movie!)
  expect(await page.locator('#json').innerText()).toEqual(original)
  await page.locator('#search').fill('')
  await page.locator('#budget23').click()
  await expect(page.locator('#integrity')).toContainText('已核验 · 329 条事件')
  await expect(page.locator('#assets a')).toHaveCount(23)
  await expect(page.locator('#chapters button')).toHaveCount(10)
  await scan(page, 'offline-review')
  const video = page.locator('video')
  if (await video.evaluate((v: HTMLVideoElement) => v.canPlayType('video/mp4; codecs="avc1.640032"'))) {
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1)
    await page.locator('#chapters button').nth(4).click()
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(18)
    await video.evaluate((v: HTMLVideoElement) => v.pause())
  } else {
    await expect(page.locator('#video-error')).toBeVisible()
    await page.locator('#chapters button').nth(4).click()
  }
  await page.locator('#locate').click()
  await expect(page.locator('#audit-title')).toBeFocused()
  const selected = page.locator('#selected')
  await expect(selected).toContainText('#51 · 执行器接管')
  const evidence = page.locator('#json')
  const row = JSON.parse(await evidence.innerText())
  expect(row.data.attempt).toBe(2)
  await page.locator('#related').click()
  await expect(page.locator('#search')).toHaveValue(row.data.session_id)
  await expect(selected).toContainText('#51 · 执行器接管')
  const active = page.locator('#events [aria-current=true]')
  await active.focus()
  await page.keyboard.press('End')
  await expect(active).toBeFocused()
  await expect(selected).toContainText('#92')
  await expect(page.locator('#next')).toBeDisabled()
  await page.keyboard.press('ArrowUp')
  await expect(active).toBeFocused()
  expect(JSON.parse(await evidence.innerText()).data.session_id).toBe(row.data.session_id)
  await page.keyboard.press('ArrowDown')
  await expect(selected).toContainText('#92')
  await page.locator('#related').click()
  await expect(page.locator('#events button')).toHaveCount(168)
  await page.locator('#search').fill('#56')
  await expect(selected).toContainText('#56')
  await expect(page.locator('#previous')).toBeDisabled()
  await page.locator('#scope').selectOption({ label: '预算 22 · 未通过' })
  await expect(selected).toContainText('没有匹配')
  await page.getByRole('button', { name: '清除筛选' }).click()
  await expect(page.locator('#search')).toBeFocused()
  await page.locator('#search').fill('runtime.recovered')
  await expect(page.locator('#events button')).toHaveCount(4)
  await expect(selected).toContainText('#49')
  await page.locator('#next').click()
  await expect(selected).toContainText('#51')
  await page.locator('#previous').click()
  await expect(selected).toContainText('#49')

  await expect(page.locator('#result')).toContainText('通过。')
  await expect(page.locator('#proof')).toContainText('#40')
  await page.locator('#budget22').click()
  await expect(page.locator('#budget22')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('#result')).toContainText('total_units')
  await expect(page.locator('#summary')).toContainText('23 / 22')
  await page.locator('#raw').click()
  const content = page.locator('#content')
  expect(JSON.parse(await content.innerText()).gate.passed).toBe(false)
  await page.keyboard.press('Escape')
  await expect(page.locator('#raw')).toBeFocused()
  await page.locator('#proof').click()
  await expect(selected).toContainText('#116')
  await page.getByRole('button', { name: /接管记录/ }).click()
  await expect(selected).toContainText('#129')
  await page.locator('#budget23').click()
  await expect(page.locator('#summary')).toContainText('23 / 23')
  await page.locator('#refund').click()
  await expect(page.locator('#chapters button')).toHaveCount(10)
  await expect(page.locator('#control')).toBeHidden()
  await expect(page.locator('#events button')).toHaveCount(43)
  await expect(page.locator('#summary')).toContainText('¥3,500')
  await page.locator('#proof').click()
  const receipt = JSON.parse(await evidence.innerText()).data.output.receipt
  await page.locator('#raw').click()
  expect(JSON.parse(await content.innerText()).ledger).toMatchObject([
    { operation_id: receipt.operation_id, amount_cents: 500000 },
  ])
  await page.locator('#close').click()
  await page.locator('#assets summary').last().click()
  const downloadPromise = page.waitForEvent('download')
  await page.locator('[download="ledger.json"]').click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('ledger.json')
  const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')
  expect(digest(await download.path())).toBe(digest('../docs/demo/ledger.json'))
  await page.locator('#recheck').click()
  await expect(page.locator('#recheck')).toBeEnabled()
  await expect(selected).toContainText('#35')
  await expect(page.locator('#verified')).toContainText('三个检查点均匹配')
  await page.locator('#language').click()
  await expect(page.locator('#title')).toContainText('¥5,000')
  await expect(selected).toContainText('#35')
  await expect(page.locator('#result')).toContainText('verified')
  await page.locator('#language').click()
  for (const width of [1280, 900, 393, 340]) {
    await page.setViewportSize({ width, height: 820 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await page.locator('#runtime').click()
  await expect(selected).toContainText('#27 · 创建会话')
  await expect(page.locator('#count')).toContainText('168 / 168')
  await expect(page.locator('#budget23')).toHaveAttribute('aria-pressed', 'true')
  expect(errors).toEqual([])
  expect(requests).toEqual([])
})

test('each English chapter reaches the matching event, including the minute rollover', async ({
  page,
  context,
}, info) => {
  await context.setOffline(true)
  await page.goto(pathToFileURL(build(info)).href)
  const video = page.locator('video')
  await expect(page.locator('#walkthrough')).toHaveAttribute('aria-pressed', 'true')
  const supported = await video.evaluate((v: HTMLVideoElement) =>
    v.canPlayType('video/mp4; codecs="avc1.640029"'),
  )
  if (supported)
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1)
  const anchors = [27, 30, 32, 35, 42, 49, 79, 62, 101, 67, 102, 118]
  const archive = readFileSync('../docs/demo/english/history.ndjson', 'utf8').trim().split('\n')
  for (const [i, sequence] of anchors.entries()) {
    const marker = page.locator('#chapters button').nth(i)
    await marker.click()
    await expect(marker).toHaveAttribute('aria-current', 'true')
    if (supported && i > 0) {
      const time = await marker.locator('time').innerText()
      const [minutes, seconds] = time.split(':').map(Number)
      await expect
        .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
        .toBeGreaterThan(minutes * 60 + seconds - 1)
    }
    await page.locator('#locate').click()
    await expect(page.locator('#audit-title')).toBeFocused()
    expect(JSON.parse(await page.locator('#json').innerText())).toEqual(JSON.parse(archive[sequence]))
  }
  await page.locator('#recheck').click()
  await expect(page.locator('#recheck')).toBeEnabled()
  await expect(page.locator('#selected')).toContainText('#118')
  await page.locator('#language').click()
  await expect(page.locator('#selected')).toContainText('#118')
  await expect(page.locator('#chapters button').last()).toHaveAttribute('aria-current', 'true')
})

test('a replaced demo file and matching replacement digest fail the pinned checks before display', async ({
  page,
  context,
}, info) => {
  const target = build(info)
  const pageText = readFileSync(target, 'utf8')
  const bytes = Buffer.from('{"ledger":[]}')
  const modified = pageText.replace(
    /"ledger\.json":\{"hash":"[a-f0-9]{64}","value":"[a-zA-Z0-9+/=]+"\}/,
    '"ledger.json":' +
      JSON.stringify({
        hash: createHash('sha256').update(bytes).digest('hex'),
        value: bytes.toString('base64'),
      }),
  )
  expect(modified === pageText).toBe(false)
  writeFileSync(target, modified)
  await context.setOffline(true)
  await page.goto(pathToFileURL(target).href)
  await expect(page.locator('#failure')).toContainText('ledger.json does not match the expected file digest')
  await expect(page.locator('#language')).toBeDisabled()
  await expect(page.locator('#review')).toBeHidden()
  await expect(page.locator('a[download]')).toHaveCount(0)
  await expect(page.locator('video')).not.toHaveAttribute('src', /.+/)
})
