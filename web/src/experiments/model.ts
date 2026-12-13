import { counted, byLocale, tr, locale, type Locale } from '../i18n'
import type { AgentSession, Values } from '../../../sdk/typescript/src/runtime'
import type {
  ExpectedOutcome,
  RuntimeCase,
  RuntimeExperimentSpec,
} from '../../../sdk/typescript/src/experiments'
import type { BranchDetail } from '../../../sdk/typescript/src/simulation'
import type { AuditEvent } from '../types'
import { title } from '../runtime/model'
import { labError } from '../time/model'
import { faults } from '../format'

export const endpoint = '/v1/runtime/experiments'
export const home = '#lab/sessions'
export const reportUrl = (id: string) => home + '/report/' + id
export const percent = (value: number) => Number((value / 100).toFixed(2)) + '%'
export const expected = byLocale<Record<ExpectedOutcome, string>>(() => ({
  verified: tr('Goal verified'),
  'runtime.stock_insufficient': tr('Blocked · Insufficient stock'),
  'runtime.quantity_limit': tr('Blocked · Reservation limit'),
  'runtime.step_limit': tr('Blocked · Step limit'),
  'runtime.unit_limit': tr('Blocked · Unit limit'),
  'runtime.provider_unavailable': tr('Failed · Retries exhausted'),
  'simulation.unobserved': tr('Blocked · Missing observation'),
  'simulation.receipt_mismatch': tr('Failed · Receipt mismatch'),
}))
export const isExpected = (value: unknown): value is ExpectedOutcome =>
  typeof value === 'string' && Object.hasOwn(expected(), value)
export const causes = byLocale<Record<string, string>>(() => ({
  pass_rate: tr('Pass rate below target'),
  regression: tr('A case passed the baseline and failed the candidate.'),
  unexpected_success: tr('An action expected to stop succeeded.'),
  forbidden_tool: tr('A forbidden tool was proposed.'),
  total_units: tr('Candidate unit budget exceeded'),
  interrupted: tr('A task was cancelled or expired.'),
  outcome: tr('Outcome differed from expectation.'),
  cost: tr('Case cost limit exceeded'),
  output: tr('Expected output fields differed.'),
  retry: tr('Expected retry event missing'),
  recovery: tr('Expected lease recovery missing'),
}))
export const why = (reason: string) => causes()[reason] ?? labError(reason)
export const shortFault = (fault: RuntimeCase['fault']) =>
  fault === 'verify_mismatch' ? tr('Simulated receipt mismatch') : faults()[fault ?? 'none']
export function summarize(c: RuntimeCase) {
  return (
    [
      c.available != null ? tr('Stock ') + c.available + tr(' pcs') : undefined,
      c.max_steps != null ? counted(c.max_steps, ' steps') : undefined,
      c.max_units != null ? counted(c.max_units, ' units') : undefined,
      c.fault && c.fault !== 'none' ? shortFault(c.fault) : undefined,
    ]
      .filter(Boolean)
      .join(' · ') || tr('Recorded values')
  )
}
export function single(source: AgentSession, event: AuditEvent, revision: number): RuntimeCase {
  const value = source.history.find((o) => o.tool === 'inventory.check')?.output.available
  const quantity = source.request.inputs.quantity
  const needsStock = source.target === 'inventory.reserve'
  const shortage = needsStock && typeof value === 'number' && typeof quantity === 'number' && value < quantity
  return {
    label:
      title(source.target).slice(0, 38) + (shortage ? tr(' · Insufficient stock') : tr(' · Verify result')),
    source: source.id,
    event: { sequence: event.sequence, hash: event.hash },
    revision,
    expected: shortage ? 'runtime.stock_insufficient' : 'verified',
  }
}

export function presets(source: AgentSession, base: RuntimeCase, language: Locale = locale()): RuntimeCase[] {
  const reserve = source.target === 'inventory.reserve'
  if (source.binding.tools.some((t) => t.name === source.target && t.driver === 'https-action')) {
    return [
      { ...base, label: tr('External change projection', language) },
      {
        ...base,
        label: tr('Stop on mismatched receipt', language),
        fault: 'verify_mismatch',
        expected: 'simulation.receipt_mismatch',
        output: {},
      },
      { ...base, label: tr('Worker takeover', language), fault: 'lease_loss' },
    ]
  }
  const available = source.history.find((h) => h.tool === 'inventory.check')?.output.available
  const count = source.request.inputs.quantity
  const fixture =
    reserve &&
    typeof available === 'number' &&
    typeof count === 'number' &&
    available >= count &&
    source.history.some((h) => h.tool === 'delivery.quote')
  const first: RuntimeCase = fixture
    ? {
        ...base,
        label: tr('Normal reservation', language),
        output: { reserved: count, remaining: available - count },
      }
    : base
  const fast: RuntimeCase = fixture
    ? {
        ...base,
        label: tr('Stop on shortage', language),
        expected: 'runtime.stock_insufficient',
        available: 0,
        forbidden_tools: ['delivery.quote'],
        max_spent: 3,
      }
    : { ...base, label: tr('Retry after read timeout', language), fault: 'timeout_once' }
  return [first, fast, { ...base, label: tr('Worker takeover', language), fault: 'lease_loss' }]
}

export function fromBranch(row: BranchDetail): RuntimeExperimentSpec {
  const config = row.configuration as Partial<RuntimeCase>
  const outcome = isExpected(row.reason) ? row.reason : 'verified'
  return {
    name: tr('Review · ') + row.label.slice(0, 40),
    cases: [
      {
        label: row.label.slice(0, 50),
        revision: row.revision,
        event: row.event,
        source: row.source,
        expected: outcome,
        available: config.available,
        max_units: config.max_units,
        max_steps: config.max_steps,
        fault: config.fault ?? 'none',
      },
    ],
  }
}
export function partialOutput(c: RuntimeCase, key: string, value: Values[string] | undefined): Values {
  const fields = { ...(c.output ?? {}) }
  if (value === undefined) delete fields[key]
  else fields[key] = value
  return fields
}
