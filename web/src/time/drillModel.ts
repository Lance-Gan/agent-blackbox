import { byLocale, tr, type Message } from '../i18n'
import type { AgentSession, SessionPreview, SessionRequest } from '../../../sdk/typescript/src/runtime'
import type { RuntimeExperimentSpec, RuntimeExperimentReport } from '../../../sdk/typescript/src/experiments'
import type { AuditEvent } from '../types'
import { presets, single } from '../experiments/model'

export const drillHome = '#simulation/drill'
export const route = (source: string, report?: string) =>
  drillHome + '/' + source + (report ? '/' + report : '')
export const sequence = ['catalog.lookup', 'delivery.quote', 'inventory.check', 'inventory.reserve']
// The original objective is part of the evidence. Changing the display language must never
// reinterpret a capture or change its case names and submission fingerprint.
const objective =
  'Recovery drill · Read product, shipping and stock only. Stop after step three.' satisfies Message
function captureLocale(item: SessionPreview | AgentSession) {
  const text = item.request.objective
  if (text === tr(objective, 'en')) return 'en'
  if (text === tr(objective, 'zh-CN')) return 'zh-CN'
  return null
}
export const sourceRequest = (sku: string): SessionRequest => ({
  agent: 'fulfillment',
  model: 'local-v1',
  target: 'inventory.reserve',
  objective: tr(objective),
  inputs: { sku, quantity: 1, region: 'east' },
  max_steps: 3,
  max_units: 5,
  timeout_seconds: 120,
})
export const enrollment = byLocale(() =>
  tr(
    'In the tool catalog, enable all four built-in tools for fulfillment and allow at least 4 steps, 10 units and one reservation.',
  ),
)

export function approvedTemplate(item: SessionPreview | AgentSession) {
  const { request: req, binding: b } = item
  return (
    captureLocale(item) !== null &&
    req.agent === 'fulfillment' &&
    req.target === 'inventory.reserve' &&
    req.model === 'local-v1' &&
    req.inputs.quantity === 1 &&
    req.inputs.region === 'east' &&
    !req.observations.length &&
    b.limits.steps === 3 &&
    b.limits.units === 5 &&
    b.tools.length === 4 &&
    b.tools.every((t) => t.driver === 'native' && sequence.includes(t.name)) &&
    sequence.every((name) => b.tools.some((t) => t.name === name))
  )
}
export function fixtureReady(source: AgentSession) {
  return (
    !source.sandbox &&
    approvedTemplate(source) &&
    !source.review &&
    !source.result &&
    source.status === 'blocked' &&
    source.error === 'runtime.step_limit' &&
    source.spent === 5 &&
    source.history.length === 3 &&
    source.history.every((o, i) => o.tool === sequence[i])
  )
}

export function planFor(
  source: AgentSession,
  point: AuditEvent,
  revision: number,
  units: number,
): RuntimeExperimentSpec {
  const base = { ...single(source, point, revision), max_steps: 4, max_units: 10 }
  const language = captureLocale(source)
  if (!language) throw new Error(tr('This record is not a recovery drill'))
  const cases = presets(source, base, language)
  // A concurrent reservation might have emptied the selected SKU since it was listed.
  // Never silently replace the expected positive case with a different test.
  if (
    base.expected !== 'verified' ||
    !cases[0]?.output ||
    !fixtureReady(source) ||
    point.sequence !== source.events.at(-1) ||
    point.data.session_id !== source.id ||
    point.kind !== 'runtime.blocked' ||
    point.data.reason !== 'runtime.step_limit'
  ) {
    throw new Error(
      tr('Capture no longer supports a reservation. Choose an in-stock product and capture again.'),
    )
  }
  return {
    name: tr('Recovery drill · Stock reservation', language),
    cases,
    max_candidate_units: units,
    min_pass_bps: 10000,
  }
}

export function matches(report: RuntimeExperimentReport, source: AgentSession, point: AuditEvent) {
  const spec = report.spec
  if (
    !fixtureReady(source) ||
    !spec.cases.length ||
    spec.cases.length !== 3 ||
    report.results.length !== 3 ||
    !spec.cases[0] ||
    !Number.isInteger(spec.max_candidate_units) ||
    spec.min_pass_bps !== 10000
  )
    return false
  try {
    const expected = planFor(source, point, spec.cases[0].revision, spec.max_candidate_units!)
    return (
      spec.name === expected.name &&
      spec.cases.every((c, i) => {
        const ref = expected.cases[i]
        const result = report.results[i]
        const fields = Object.entries(ref.output ?? {})
        return (
          result.agent === source.agent &&
          result.target === source.target &&
          c.source === source.id &&
          c.event.sequence === point.sequence &&
          c.event.hash === point.hash &&
          c.revision === ref.revision &&
          c.label === ref.label &&
          c.expected === ref.expected &&
          c.max_steps === ref.max_steps &&
          c.max_units === ref.max_units &&
          (c.available ?? null) === (ref.available ?? null) &&
          (c.fault ?? 'none') === (ref.fault ?? 'none') &&
          (c.max_spent ?? null) === (ref.max_spent ?? null) &&
          JSON.stringify(c.forbidden_tools ?? []) === JSON.stringify(ref.forbidden_tools ?? []) &&
          Object.keys(c.output ?? {}).length === fields.length &&
          fields.every(([k, v]) => c.output?.[k] === v)
        )
      })
    )
  } catch {
    return false
  }
}
