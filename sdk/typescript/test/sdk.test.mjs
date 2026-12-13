import test from 'node:test'
import assert from 'node:assert/strict'
import { Blackbox, BlackboxError } from '../dist/index.js'

const baseUrl = 'https://blackbox.example'
test('rejects unsafe URLs, invalid resource IDs and imprecise amounts before I/O', () => {
  for (const url of [
    'http://remote.example',
    'file:///tmp/api',
    'https://user@domain.example',
    'https://foo.example?key=test',
  ])
    assert.throws(() => new Blackbox({ baseUrl: url, token: 'secret' }))
  const client = new Blackbox({ baseUrl, demo: true })
  assert.throws(() => client.refund('order', 3.1, { key: 'x' }))
  assert.throws(() => client.refund('order', 0, { key: 'x' }))
  assert.throws(() => client.replay('../other', { key: 'x' }))
  assert.throws(() => client.decide('a', 'approve', 'stale'))
})

test('uses integer cents, stable idempotency key and stops at approval', async () => {
  let count = 0
  const client = new Blackbox({
    baseUrl,
    token: 'test',
    fetch: async (url, opt) => {
      count++
      assert.equal(opt.headers.Authorization, 'Bearer test')
      assert.equal(opt.redirect, 'error')
      if (count === 1) {
        assert.equal(opt.headers['Idempotency-Key'], 'ticket:123')
        assert.equal(JSON.parse(opt.body).intent.amount_cents, 500000)
        return Response.json({ id: 'run_123' })
      }
      return Response.json({ id: 'run_123', status: count === 2 ? 'running' : 'awaiting_approval' })
    },
  })
  const task = await client.refund('ORD-123', 500000, { key: 'ticket:123' })
  assert.equal((await client.wait(task.id, { intervalMs: 5 })).status, 'awaiting_approval')
  assert.equal(count, 3)
})

test('API errors retain machine-readable code and request ID', async () => {
  const client = new Blackbox({
    baseUrl,
    demo: true,
    fetch: async () =>
      Response.json(
        { code: 'key_conflict', message: 'key conflict' },
        { status: 409, headers: { 'x-request-id': 'request' } },
      ),
  })
  await assert.rejects(
    client.lookup('o', { key: 'k' }),
    (error) =>
      error instanceof BlackboxError &&
      error.status === 409 &&
      error.requestId === 'request' &&
      error.code === 'key_conflict',
  )
})

test('decodes a split SSE response and respects resume cursor', async () => {
  const client = new Blackbox({
    baseUrl,
    demo: true,
    fetch: async (url) => {
      assert.match(url, /after=11/)
      return new Response(
        new ReadableStream({
          start(controller) {
            for (const part of [
              'retry: 2000\n\n: keepalive\n\nid: 12\nevent: au',
              'dit\ndata: {"sequence":12}\n',
              '\n',
            ])
              controller.enqueue(new TextEncoder().encode(part))
            controller.close()
          },
        }),
      )
    },
  })
  const items = []
  for await (const item of client.stream({ after: 11 })) items.push(item)
  assert.deepEqual(items, [{ sequence: 12 }])
})

test('checks an existing report without submitting an experiment or dropping invalid limits', async () => {
  const client = new Blackbox({
    baseUrl,
    demo: true,
    fetch: async (url, opt) => {
      assert.equal(url, baseUrl + '/v1/evaluations/eval_1/gate')
      assert.equal(opt.method, 'POST')
      assert.deepEqual(JSON.parse(opt.body), { max_cost_usd: 0, min_success_rate: 0.99 })
      return Response.json({ passed: false, regressions: [2] })
    },
  })
  const result = await client.gate('eval_1', { max_cost_usd: 0, min_success_rate: 0.99 })
  assert.equal(result.passed, false)
  assert.deepEqual(result.regressions, [2])
  await assert.rejects(client.gate('eval_1', { max_cost_usd: NaN }), TypeError)
  assert.throws(() => client.gate('../other'), TypeError)
})

test('history captures an upper sequence and tolerates gaps between pages', async () => {
  const rows = Array.from({ length: 407 }, (_, i) => ({ run_id: 'run_a', sequence: (i + 1) * 3 }))
  const client = new Blackbox({
    baseUrl,
    demo: true,
    fetch: async (url) => {
      const query = new URL(url).searchParams
      assert.equal(query.get('run_id'), 'run_a')
      if (query.get('descending')) {
        const last = rows.at(-1)
        rows.push({ run_id: 'run_a', sequence: last.sequence + 3 })
        return Response.json([last])
      }
      const after = Number(query.get('after')),
        through = Number(query.get('through'))
      return Response.json(
        rows.filter((item) => item.sequence > after && item.sequence <= through).slice(0, 200),
      )
    },
  })
  const events = []
  for await (const event of client.history({ runId: 'run_a' })) events.push(event)
  assert.deepEqual(events, rows.slice(0, -1))
})

test('inspects admission and exports a proposal only for a named evaluation', async () => {
  const client = new Blackbox({
    baseUrl,
    demo: true,
    fetch: async (url, opt) => {
      if (opt.method === 'GET') {
        assert.equal(url, baseUrl + '/v1/model-release')
        return Response.json({ state: 'pending', required: true, allowed: false })
      }
      assert.equal(url, baseUrl + '/v1/evaluations/eval_1/release-pin')
      assert.equal(opt.method, 'POST')
      assert.deepEqual(JSON.parse(opt.body), { min_cases: 10, max_age_seconds: 7200 })
      return Response.json({ evaluation_id: 'eval_1' })
    },
  })
  assert.equal((await client.modelRelease()).allowed, false)
  assert.equal(
    (await client.releasePin('eval_1', { min_cases: 10, max_age_seconds: 7200 })).evaluation_id,
    'eval_1',
  )
  assert.throws(() => client.releasePin('../other'), TypeError)
  await assert.rejects(client.releasePin('eval_1', { max_p95_ms: Infinity }), TypeError)
})

test('search keeps sensitive terms out of the URL and preserves the seek cursor', async () => {
  const before = { id: 'run_9', created_at: 1720250356123 }
  const query = { q: 'order_100%', sandbox: false, before, limit: 25 }
  const client = new Blackbox({
    baseUrl,
    token: 'test',
    fetch: async (url, opt) => {
      assert.equal(url, baseUrl + '/v1/runs/search')
      assert.equal(opt.method, 'POST')
      assert.deepEqual(JSON.parse(opt.body), query)
      return Response.json({ items: [], next_cursor: null })
    },
  })
  assert.equal((await client.searchRuns(query)).next_cursor, null)
  for (const limit of [0, 201, 1.5]) assert.throws(() => client.searchRuns({ limit }), RangeError)
})

test('an experiment references the reviewed suite revision, even if a newer one exists', async () => {
  const suiteRef = { id: 'suite_1', revision: 7, content_hash: 'a'.repeat(64) }
  const client = new Blackbox({
    baseUrl,
    demo: true,
    fetch: async (url, opt) => {
      if (opt.method === 'GET') {
        assert.equal(url, baseUrl + '/v1/suites/suite_1?revision=7')
        return Response.json({ ref: suiteRef })
      }
      assert.equal(url, baseUrl + '/v1/evaluations')
      assert.deepEqual(JSON.parse(opt.body), {
        baseline: 'local-v1',
        candidate: 'local-v2',
        suite_ref: suiteRef,
      })
      return Response.json({ dataset: { suite_ref: suiteRef } })
    },
  })
  const { ref } = await client.savedSuite('suite_1', 7)
  assert.deepEqual((await client.evaluate({ key: 'run-7', suiteRef: ref })).dataset.suite_ref, suiteRef)
  assert.throws(() => client.evaluate({ key: 'run', cases: [], suiteRef }))
  assert.throws(() => client.savedSuite('../other', 1))
  assert.throws(() => client.suites({ id: '' }))
})

test('paired experiments strip nested event payloads, keep keys and wait for the gate', async () => {
  const point = { sequence: 8, hash: 'a'.repeat(64) }
  const calls = []
  const client = new Blackbox({ baseUrl, demo: true, fetch: async (url, options) => {
    calls.push([url, options])
    return Response.json(calls.length < 3 ? { id: 'trial_1', gate: null } : {
      id: 'trial_1', gate: { passed: false }, report_hash: '4'.repeat(64)
    })
  }})
  assert.throws(() => client.startExperiment({ cases: [] }, { key: 'trial' }))
  assert.throws(() => client.startExperiment({ cases: [{ event: point, source: '../other' }] }, { key: 'trial' }))
  assert.throws(() => client.cancelExperiment('../other'))
  await assert.rejects(() => client.waitExperiment('trial', { timeoutMs: Number.NaN }))
  const trial = await client.startExperiment({
    cases: [{ source: 'ses_1', event: { ...point, data: { discard: true } } }]
  }, { key: 'once' })
  assert.equal(calls[0][1].headers['Idempotency-Key'], 'once')
  assert.deepEqual(JSON.parse(calls[0][1].body), { cases: [{ source: 'ses_1', event: point }] })
  assert.equal((await client.waitExperiment(trial.id, { intervalMs: 1 })).gate.passed, false)
  assert.equal(calls.length, 3)
  await client.cancelExperiment(trial.id)
  assert.equal(calls[3][0], baseUrl + '/v1/runtime/experiments/trial_1/cancel')
})


test('preview pins only the selected session submission', async () => {
  const seen = []
  const client = new Blackbox({
    baseUrl,
    demo: true,
    fetch: async (url, options) => {
      seen.push([url, options.headers['X-Blackbox-Preview'], options.body])
      return Response.json({})
    },
  })
  const key = 'attempt'
  for (const previewHash of ['bad', '', 'a'.repeat(64) + '\n'])
    await assert.rejects(client.startSession({}, { key, previewHash }), /fingerprint/)
  await client.previewSession({})
  await client.startSession({}, { key, previewHash: 'a'.repeat(64) })
  await client.startSession({}, { key: 'fresh' })
  await client.reconcileSession('ses_42')
  assert.deepEqual(seen, [
    [baseUrl + '/v1/runtime/sessions/preview', undefined, '{}'],
    [baseUrl + '/v1/runtime/sessions', 'a'.repeat(64), '{}'],
    [baseUrl + '/v1/runtime/sessions', undefined, '{}'],
    [baseUrl + '/v1/runtime/sessions/ses_42/reconcile', undefined, undefined],
  ])
})

test('tool decisions require a reviewed pin and separate egress consent', async () => {
  const calls = []
  const client = new Blackbox({ baseUrl, demo: true, fetch: async (url, options) => {
    calls.push([url, options])
    return Response.json({ id: 'bench_1', status: calls.length < 4 ? 'sending' : 'completed' })
  }})
  const point = { sequence: 9, hash: '1'.repeat(64) }
  const spec = { name: 'trial', mode: 'remote', cases: [{
    source: 'ses_1', event: { ...point, data: { omit: true } }, expected: 'catalog.lookup'
  }] }
  const opts = { key: 'pinned', previewHash: 'a'.repeat(64) }
  assert.throws(() => client.startBenchmark(spec, opts))
  assert.throws(() => client.startBenchmark(spec, { ...opts, allowRemote: true, previewHash: 'invalid' }))
  assert.throws(() => client.startBenchmark({...spec, mode: 'local'}, { ...opts, allowRemote: true }))
  assert.throws(() => client.previewBenchmark({ cases: [] }))
  assert.throws(() => client.sessionDecisions('../other'))
  await assert.rejects(() => client.waitBenchmark('bench_1', { intervalMs: 0 }))
  assert.equal(calls.length, 0)
  await client.previewBenchmark(spec)
  const job = await client.startBenchmark(spec, { ...opts, allowRemote: true })
  const preview = JSON.parse(calls[0][1].body)
  assert.deepEqual(preview.cases[0].event, point)
  assert.deepEqual(JSON.parse(calls[1][1].body), { spec: preview, preview_hash: opts.previewHash, allow_remote: true })
  assert.equal(calls[1][1].headers['Idempotency-Key'], 'pinned')
  assert.equal((await client.waitBenchmark(job.id, { intervalMs: 1 })).status, 'completed')
  await client.cancelBenchmark(job.id)
  assert.match(calls.at(-1)[0], /\/runtime\/benchmarks\/bench_1\/cancel$/)
})

test('a positive chain check without the requested event is not a confirmed match', async () => {
  const point = { sequence: 2, hash: 'a'.repeat(64) }
  for (const matched_event of [undefined, { ...point, sequence: 3 }, { ...point, hash: 'b'.repeat(64) }]) {
    const client = new Blackbox({
      baseUrl, demo: true,
      fetch: async () => Response.json({ valid: true, matched_event }),
    })
    await assert.rejects(client.verifyAudit(point), { code: 'audit.event_unverified' })
    assert.equal((await client.verifyAudit()).valid, true)
  }
})

test('reviewing a model release is separate from activation and sends no API secrets in its payload', async () => {
  const client = new Blackbox({baseUrl, token: 'operator', fetch: async (url, options) => {
    assert.equal(new URL(url).pathname, '/v1/runtime/benchmarks/bench_1/release-pin')
    assert.equal(options.method, 'POST')
    assert.deepEqual(JSON.parse(options.body), {max_age_seconds: 7200, min_cases: 2})
    return Response.json({benchmark_id: 'bench_1'})
  }})
  assert.throws(() => client.benchmarkReleasePin('id', {minCases: true}))
  assert.throws(() => client.benchmarkReleasePin('id', {maxAgeSeconds: 59}))
  assert.throws(() => client.benchmarkReleasePin('../unsafe'))
  assert.equal((await client.benchmarkReleasePin('bench_1', {maxAgeSeconds: 7200, minCases: 2})).benchmark_id, 'bench_1')
})

test('one decision per authorized graph node, without widening paired scenarios or inferring consent', async () => {
  const sent = []
  const client = new Blackbox({baseUrl, demo: true, fetch: async (_url, options) => {
    sent.push(JSON.parse(options.body))
    return Response.json({})
  }})
  const cases = Array.from({length:17}, (_, i) => ({
    source: 'ses_1', expected: 'catalog.lookup',
    event: {sequence:i+1, hash:(i+1).toString(16).padStart(64, '0')},
  }))
  const spec = {name:'sixteen', mode:'remote', cases:cases.slice(0,16)}
  assert.throws(() => client.previewBenchmark({cases}))
  assert.throws(() => client.benchmarkReleasePin('bench_1', {minCases:17}))
  assert.throws(() => client.startBenchmark(spec, {key:'test', previewHash:'a'.repeat(64)}))
  assert.throws(() => client.startExperiment(spec, {key:'test'}), /eight historical scenarios/)
  assert.equal(sent.length, 0)
  await client.previewBenchmark(spec)
  await client.benchmarkReleasePin('bench_1', {minCases:16})
  assert.deepEqual(sent[0].cases, spec.cases)
  assert.equal(sent[1].min_cases, 16)
})
