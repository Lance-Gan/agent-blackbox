import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AuditEvent } from '../src/types'
import { readPin } from '../src/eventPin'
import {
  elapsed,
  rangeManifest,
  rangeUrl,
  replaySelection,
  resolveSelection,
  reviewWait,
} from '../src/time/range'
import { scan } from './scan'

test.use({ storageState: { cookies: [], origins: [] } })
test.skip(!!process.env.BB_E2E_URL, 'The CLI cross-check must use an isolated demo archive')

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const first: AuditEvent = {
  actor: 'test',
  previous_hash: '0'.repeat(64),
  sequence: 1,
  hash: 'a'.repeat(64),
  at: 100,
  run_id: 'run_1',
  tenant: 'alpha',
  kind: 'simulation.completed',
  data: { status: 'awaiting_approval' },
}
const middle = { ...first, sequence: 5, at: 110, hash: 'b'.repeat(64), kind: 'approval.requested' }
const end = {
  ...first,
  sequence: 9,
  at: 134,
  hash: 'c'.repeat(64),
  kind: 'approval.approved',
  data: { status: 'queued' },
}

test('a range is ordered, complete, scoped and never parsed as one branch or approval input', () => {
  const trace = [first, middle, end]
  const query = rangeUrl('order', 'run_1', first, end).split('?')[1]
  const selection = replaySelection(query, first)
  expect(readPin(query)).toBeNull()
  expect(resolveSelection(trace, selection, 'order', 'run_1')).toEqual({ start: 0, index: 2 })
  expect(resolveSelection(trace, selection, 'session', 'run_1')).toBeNull()
  expect(resolveSelection(trace, selection, 'order', 'run_2')).toBeNull()
  for (const invalid of [
    '',
    query + '&token=test',
    query + '&at=1',
    query.replace('from=1', 'from=12'),
    query.replace('from=1', 'from=09'),
    query.replace('from=1', 'from=9'),
    query.replace('from=1', 'from=0'),
    query.replace('from=1', 'from=9007199254740992'),
    query.replace('fromHash', 'hash'),
    query.slice(0, -3),
    query + '?',
    query.replace('at=9', 'at=1'),
  ]) {
    expect(replaySelection(invalid, first)).toBeNull()
  }
  for (const changed of [
    [middle, end],
    [first, middle],
    [middle, first, end],
    [first, { ...middle, tenant: 'beta' }, end],
    [first, first, end],
    [{ ...first, hash: 'd'.repeat(64) }, middle, end],
    [first, middle, { ...end, hash: 'e'.repeat(64) }],
  ]) {
    expect(resolveSelection(changed, selection, 'order', 'run_1')).toBeNull()
  }
  expect(elapsed(trace)).toBe(34)
  expect(reviewWait(trace, 0, 2)).toBe(24)
  expect(elapsed([first, { ...middle, at: 99 }, end])).toBeNull()
  expect(elapsed([first, { ...end, at: first.at }])).toBe(0)
  expect(rangeManifest('order', 'run_1', trace).events[0]).toEqual({
    sequence: 1,
    hash: first.hash,
    at: 100,
    kind: 'simulation.completed',
  })
})

async function exportIndex(page: Page) {
  const download = page.waitForEvent('download')
  await button(page, 'Export event index').click()
  const file = await download
  return {
    filename: file.suggestedFilename(),
    path: await file.path(),
    body: JSON.parse(await readFile(await file.path(), 'utf8')),
  }
}

async function verifyDownload(page: Page, id: string) {
  const { body, filename, path } = await exportIndex(page)
  const first = body.events[0]
  const end = body.events.at(-1)
  await page.locator('.tm-range-help summary').click()
  const args = [
    'replay-check',
    filename,
    'history.ndjson',
    '--checkpoint',
    'head.json',
    '--start-hash',
    first.hash,
    '--end-hash',
    end.hash,
  ]
  await expect(page.locator('.tm-range-help code')).toHaveText(['blackbox', ...args].join(' '))
  expect(body.source.id).toBe(id)
  expect(Object.keys(body).sort()).toEqual(['elapsed_ms', 'events', 'format', 'source'])
  for (const event of body.events)
    expect(Object.keys(event).sort()).toEqual(['at', 'hash', 'kind', 'sequence'])
  const temp = await mkdtemp(join(tmpdir(), 'bb-proof-'))
  const invoke = (...options: string[]) =>
    JSON.parse(
      execFileSync(
        process.env.BB_TEST_PYTHON || resolve('..', '.venv', 'bin', 'python'),
        ['-B', '-m', 'blackbox_sdk', ...options],
        {
          cwd: temp,
          encoding: 'utf8',
          timeout: 18000,
          env: {
            ...process.env,
            BB_TOKEN: '',
            BB_URL: 'invalid',
            PYTHONPATH: resolve('..', 'sdk', 'python', 'src'),
          },
        },
      ),
    )
  try {
    invoke(
      '--url',
      new URL(page.url()).origin,
      '--demo',
      'audit-export',
      'history.ndjson',
      '--checkpoint',
      'head.json',
    )
    args[1] = path
    const verified = invoke(...args)
    expect(verified).toMatchObject({
      valid: true,
      source: body.source,
      events_in_range: body.events.length,
      elapsed_ms: body.elapsed_ms,
    })
    expect(verified.independently_pinned_through).toBe(verified.checked)
    return { verified, body }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

test('disconnection to takeover links to a verifiable read-only range without a future receipt', async ({
  page,
}) => {
  test.setTimeout(96000)
  await page.goto('/#simulation/drill')
  await button(page, 'Start capture').click()
  await button(page, 'Run 3 comparisons').click()
  const open = page.getByRole('link', { name: 'Inspect recovery interval' })
  await expect(open).toBeVisible({ timeout: 35000 })
  const href = await open.getAttribute('href')
  expect(href).toMatch(
    /^#time\/session\/ses_[a-f0-9]{32}\?at=\d+&hash=[a-f0-9]{64}&from=\d+&fromHash=[a-f0-9]{64}$/,
  )
  const source = href!.split('?')[0].split('/').at(-1)!
  const writes: string[] = []
  page.on('request', (r) => {
    if (r.method() !== 'GET') writes.push(new URL(r.url()).pathname)
  })
  await open.click()
  await expect(page.locator('.tm-range')).toContainText('Worker disconnected in drill')
  await expect(page.locator('.tm-span')).toContainText('2 events')
  await expect(page.locator('.tm-diff')).toContainText('Lease recovery')
  await expect(page.locator('.tm-diff')).not.toContainText('Calls completed')
  await expect(button(page, 'Create branch')).toBeDisabled()
  const { verified, body } = await verifyDownload(page, source)
  expect(verified.recoveries).toBe(1)
  expect(body.events.map((e: AuditEvent) => e.kind)).toEqual(['runtime.lease_lost', 'runtime.recovered'])
  expect(verified.longest_gap?.ms ?? 0).toBe(body.elapsed_ms)
  await scan(page, 'replay-range-verify')
  await page.reload()
  await expect(page.locator('[data-endpoint=A]')).toContainText('runtime.lease_lost')
  await expect(page.locator('[data-endpoint=B]')).toContainText('runtime.recovered')
  await page.getByLabel('End event', { exact: true }).selectOption({ index: 5 })
  await page.getByLabel('Start event', { exact: true }).selectOption('0')
  await expect(page.locator('.tm-diff')).toContainText('Calls completed')
  await expect(button(page, 'Create branch')).toBeEnabled()
  const moved = (await exportIndex(page)).body
  expect(moved.events).toHaveLength(8)
  await expect(page).toHaveURL(new RegExp('fromHash=' + moved.events[0].hash + '$'))
  await page.reload()
  await expect(page.getByLabel('End event', { exact: true })).toHaveValue('7')
  await button(page, 'Events').click()
  await expect(page.locator('.tm-pair-json .json')).toHaveCount(2)
  await button(page, 'State changes').click()
  expect(moved.events.at(-1).kind).not.toBe('runtime.succeeded')
  await page.locator('.language-button:visible').click()
  await expect(page.getByLabel('起点事件')).toHaveValue('0')
  await page.locator('.language-button:visible').click()
  expect((await exportIndex(page)).body).toEqual(moved)
  await page.setViewportSize({ width: 320, height: 820 })
  await scan(page, 'replay-range-mobile')
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
    .toBeLessThanOrEqual(0)
  const slider = page.getByRole('slider')
  await slider.press('Home')
  await expect(page.locator('.tm-range')).toHaveCount(0)
  await expect(button(page, 'Create branch')).toBeDisabled()
  await expect(page.locator('.tm-detail h3')).toHaveText('Agent session created')
  for (const tampered of [
    href!.replace(body.events[0].hash, 'f'.repeat(64)),
    href!.replace(body.events[1].hash, 'e'.repeat(64)),
    href! + '&from=5',
  ]) {
    await page.goto('/' + tampered)
    await expect(page.locator('main')).toContainText('Sequence or hash in the link differs from history.')
    await expect(page.locator('.tm-stage,.tm-range,.tm-diff')).toHaveCount(0)
    await expect(button(page, 'Create branch')).toHaveCount(0)
  }
  expect(writes).toEqual([])
})

test('refund comparison uses the selected task and only the time spent waiting for a decision', async ({
  page,
}) => {
  await page.goto('/#overview')
  await expect(page.locator('.node.approval.waiting')).toBeVisible()
  const id = await page.locator('.run-picker select').inputValue()
  await button(page, 'Review action').click()
  await button(page, 'Approve & resume').click()
  await expect(page.getByRole('heading', { name: 'Execution verified', exact: true })).toBeVisible()
  await page.goto('/#time/order/' + id)
  await button(page, 'Compare events').click()
  await expect(page.locator('.tm-diff')).toContainText('Receipt amount')
  const { verified, body } = await verifyDownload(page, id)
  expect(body.source.kind).toBe('order')
  expect(verified.review_events).toBe(2)
  expect(verified.review_wait_ms).toBeGreaterThanOrEqual(0)
  const pos = body.events.findIndex((e: AuditEvent) => e.kind === 'approval.requested')
  await page.getByLabel('Start event', { exact: true }).selectOption('1')
  await page.getByLabel('End event', { exact: true }).selectOption(String(pos))
  await expect(page.locator('.tm-diff')).not.toContainText('Receipt amount')
  const partial = await exportIndex(page)
  expect(partial.body.events).toEqual(body.events.slice(1, pos + 1))
  await button(page, 'End comparison').click()
  await expect(page.locator('.tm-range')).toHaveCount(0)
  await expect(page.locator('.tm-detail h3')).toHaveText('Approval requested')
})
