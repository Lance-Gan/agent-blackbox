import { createHmac } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Blackbox, WebhookError, verifyWebhook } from '../dist/index.js'

const now = 1_800_000_000
const secret = 'server-fixture'.repeat(4)
const tenant = 'alpha'
const id = 'wh_' + '1'.repeat(32)
const event = {
  tenant,
  sequence: 7,
  actor: 'runtime',
  run_id: 'run_a',
  at: now * 1000,
  kind: 'run.succeeded',
  data: { text: '退款已核验' },
  hash: 'a'.repeat(64),
  previous_hash: 'b'.repeat(64),
}
function signed(body = Buffer.from(JSON.stringify(event))) {
  const mac = createHmac('sha256', secret)
    .update(now + '.' + id + '.')
    .update(body)
    .digest('hex')
  return {
    body,
    now,
    tenant,
    secret,
    headers: {
      'X-Blackbox-Signature': 'v1=' + mac,
      'x-blackbox-delivery': id,
      'X-Blackbox-Timestamp': String(now),
    },
  }
}

test('authenticates one immutable byte snapshot before decoding a UTF-8 event', async () => {
  const request = signed()
  const verified = verifyWebhook({ ...request, headers: new Headers(request.headers) })
  request.body.fill(0)
  assert.deepEqual(await verified, { event, deliveryId: id, timestamp: now })
  for (const delta of [-300, 300])
    assert.equal((await verifyWebhook({ ...signed(), now: now + delta })).deliveryId, id)
})

test('rejects invalid signatures, ambiguous deliveries, wrong tenant, stale timestamps and wrong envelopes', async () => {
  const request = signed()
  const duplicate = new Headers(request.headers)
  duplicate.append('X-Blackbox-Delivery', id)
  for (const change of [
    { body: Buffer.concat([request.body, Buffer.of(32)]) },
    { now: now - 301 },
    { now: now + 301 },
    { secret: 'x'.repeat(32) },
    { tenant: 'beta' },
    { headers: duplicate },
    { headers: {} },
    { headers: { ...request.headers, 'X-Blackbox-Delivery': id } },
    { headers: { ...request.headers, 'x-blackbox-delivery': 'wh_' + '0'.repeat(32) } },
    { headers: { ...request.headers, 'X-Blackbox-Signature': 'v2=' + 'a'.repeat(64) } },
    signed(Buffer.of(255)),
    signed(Buffer.from('{}')),
    signed(Buffer.alloc(1048577)),
    signed(Buffer.from(JSON.stringify({ ...event, sequence: false }))),
  ])
    await assert.rejects(verifyWebhook({ ...request, ...change }), WebhookError)
  await assert.rejects(verifyWebhook({ ...request, secret: 'short' }), TypeError)
})

test('sends delivery state, cursor and original ID on the administrative API', async () => {
  const api = new Blackbox({
    baseUrl: 'https://example.org',
    token: 'admin',
    fetch: async (url, options) => {
      const path = new URL(url)
      return Response.json([path.pathname + path.search, options.method])
    },
  })
  assert.deepEqual(await api.deliveries({ state: 'dead', limit: 25, before: 50 }), [
    '/v1/deliveries?limit=25&state=dead&before=50',
    'GET',
  ])
  assert.deepEqual(await api.retryDelivery(id), ['/v1/deliveries/' + id + '/retry', 'POST'])
  assert.throws(() => api.deliveries({ before: 0 }), RangeError)
  assert.throws(() => api.deliveries({ limit: 201 }), RangeError)
  assert.throws(() => api.deliveries({ state: 'unknown' }), TypeError)
  assert.throws(() => api.retryDelivery('../bad'), TypeError)
})
