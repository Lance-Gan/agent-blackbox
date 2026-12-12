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
