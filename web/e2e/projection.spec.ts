import { expect, test } from '@playwright/test'
import { setLocale } from '../src/i18n'
import { approvalNode, executionNode } from '../src/monitoring/orderNodes'
import { graph } from '../src/runtime/model'
import { sessionAt } from '../src/time/model'
import type { AgentSession, Manifest, Port } from '../../sdk/typescript/src/runtime'
import type { AuditEvent } from '../src/types'

for (const lang of ['en', 'zh-CN'] as const)
  test('an expired authorization supersedes the earlier approval even at the execute step · ' + lang, () => {
    setLocale(lang)
    const english = lang === 'en'
    const approved = {
      step: 'execute',
      status: 'queued',
      approval_id: 'apr_1',
      sandbox: false,
      error: null,
      decision: { verdict: 'approval', rule: 'approval.required', fingerprint: 'test', version: 1 },
    } as const
    expect(approvalNode(approved)).toEqual({ state: 'done', sub: english ? 'Request approved' : '审批通过' })
    expect(executionNode(approved)).toEqual({ state: 'off', sub: english ? 'Waiting' : '等待执行' })
    const expired = { ...approved, status: 'expired', error: 'approval.expired' } as const
    for (const frame of [expired, { ...expired, approval_id: null }]) {
      expect(approvalNode(frame)).toEqual({
        state: 'blocked',
        sub: english ? 'Review expired' : '审批已过期',
      })
      expect(executionNode(frame)).toEqual({ state: 'off', sub: english ? 'Not run' : '未执行' })
    }
    const uncertain = { ...approved, status: 'needs_reconciliation', step: 'verify' } as const
    expect(executionNode(uncertain)).toEqual({
      state: 'blocked',
      sub: english ? 'Receipt needs review' : '回执待核对',
    })
  })

test.afterEach(() => {
  setLocale('en')
})

test('graph accepts shared literals and rejects conflicting, unbound and overly large graphs', () => {
  const sku: Port = { kind: 'string', minimum: null, maximum: null, field: null, source: null, choices: [] }
  const make = (name: string, value = sku): Manifest => ({
    name,
    driver: 'https',
    effect: 'read',
    version: 1,
    description: name,
    units: 1,
    inputs: { sku: value },
    outputs: { value: sku },
  })
  const a = make('a.sku'),
    b = make('b.sku')
  expect(graph([a.name, b.name], [a, b]).ports).toHaveLength(1)
  expect(graph([a.name, b.name], [a, make(b.name, { ...sku, choices: ['other'] })]).valid).toBe(false)
  expect(graph([b.name], [a, make(b.name, { ...sku, source: a.name })]).valid).toBe(false)
  expect(graph([b.name], [a, make(b.name, { ...sku, source: a.name, field: 'value' })]).valid).toBe(true)
  expect(graph([a.name], [make(a.name, { ...sku, source: a.name, field: 'value' })]).valid).toBe(false)
  const many = Array.from({ length: 17 }, (_, i) => make('tool.n' + i))
  expect(
    graph(
      many.map((t) => t.name),
      many,
    ).valid,
  ).toBe(false)
})

test('replay separates approval from authorization to write and never imports future results', async ({
  request,
}) => {
  const base = '/v1/runtime/sessions'
  const receipt = await request.post(base, {
    headers: { 'X-Blackbox-Client': 'console', 'Idempotency-Key': 'read-' + Date.now() },
    data: {
      agent: 'stock-reader',
      target: 'inventory.check',
      objective: 'Test event projection',
      inputs: { sku: 'SKU-1001' },
    },
  })
  expect(receipt.status()).toBe(201)
  const id = (await receipt.json()).id
  const get = async (): Promise<AgentSession> => (await request.get(base + '/' + id)).json()
  await expect.poll(async () => (await get()).status).toBe('succeeded')
  const start = await get()
  expect(start.result).not.toBeNull()
  const event = (sequence: number, kind: string, data: Record<string, unknown>): AuditEvent => ({
    tenant: 'demo',
    sequence,
    run_id: null,
    at: sequence,
    kind: 'runtime.' + kind,
    actor: 'runtime',
    data,
    previous_hash: '',
    hash: '',
  })
  const launched = event(1, 'started', { step: 'plan', status: 'queued' })
  const approved = event(2, 'approved', {
    step: 'apply',
    status: 'running',
    review: { state: 'approved', reviewer: 'operator2' },
  })
  expect(sessionAt(start, [launched])).toMatchObject({ result: null, spent: 0, history: [], review: null })
  expect(sessionAt(start, [launched, approved]).review?.state).toBe('approved')
  for (const [status, step, expected] of [
    ['expired', 'apply', 'expired'],
    ['cancelled', 'apply', 'cancelled'],
    ['blocked', 'apply', 'invalidated'],
    ['failed', 'verify', 'approved'],
    ['succeeded', 'done', 'approved'],
  ]) {
    const frame = sessionAt(start, [launched, approved, event(3, status, { status, step })])
    expect(frame.review?.state).toBe(expected)
  }
  expect(approved.data.review).toEqual({ state: 'approved', reviewer: 'operator2' })
})
