import { byLocale, tr } from '../i18n'
import type {
  BenchmarkSpec,
  BenchmarkStatus,
  DecisionCase,
  DecisionPoint,
  DecisionSource,
  DecisionScope,
  Prediction,
  ModelRoute,
} from '../../../sdk/typescript/src/benchmarks'
import { readPin, matchesPin } from '../eventPin'
import { title } from '../runtime/model'
import { labError } from '../time/model'

export const maxDecisionPoints = 16
export const home = '#lab/decisions'
export const base = '/v1/runtime/benchmarks'
export const reportUrl = (id: string) => home + '/report/' + id
export const sourceUrl = (id: string) => '/v1/runtime/sessions/' + id + '/decisions'
export const pickName = (name: string | null | undefined) =>
  name === 'stop' ? tr('Voluntary stop') : name ? title(name) : tr('No choice')
export type Entry = {
  point: DecisionPoint
  label: DecisionCase
  remote: ModelRoute | null
  scope: DecisionScope | null
}
export function draft(source: DecisionSource, point: DecisionPoint, label?: DecisionCase): Entry {
  return {
    point,
    scope: source.scope ?? null,
    remote: source.remote,
    label: label ?? { source: source.id, event: point.event, expected: point.original, forbidden: [] },
  }
}
export function initial(source: DecisionSource, query: string) {
  if (!query) return source.points.slice(0, maxDecisionPoints).map((p) => draft(source, p))
  const pin = readPin(query)
  if (!pin) return null
  const p = source.points.find((p) => matchesPin(p.event, pin))
  return p ? [draft(source, p)] : null
}
export function restore(loaded: DecisionSource[], spec: BenchmarkSpec) {
  const rows: Entry[] = []
  for (const label of spec.cases) {
    const source = loaded.find((s) => s.id === label.source)
    const p = source?.points.find(
      (item) => item.event.sequence === label.event.sequence && item.event.hash === label.event.hash,
    )
    if (!source || !p) return null
    rows.push(draft(source, p, label))
  }
  return rows
}
export function sharedRoute(rows: Entry[]) {
  const first = rows[0]?.remote
  return first && rows.every((r) => r.remote?.fingerprint === first.fingerprint) ? first : null
}
export const finished = (s: BenchmarkStatus) => ['failed', 'completed', 'cancelled'].includes(s)
export const statusNames = byLocale<Record<BenchmarkStatus, string>>(() => ({
  queued: tr('Queued'),
  running: tr('Evaluating'),
  sending: tr('Model request sent'),
  completed: tr('Completed'),
  failed: tr('Failure'),
  cancelled: tr('Cancelled'),
}))
export function delta(a?: Prediction, b?: Prediction) {
  if (!a || !b) return tr('Waiting for results')
  if (a.error || b.error) return tr('Request error')
  if (a.passed !== b.passed) return b.passed ? tr('Improved') : tr('Regressed')
  if (!a.passed) return tr('Both failed')
  return tr('Same')
}
const messages = byLocale<Record<string, string>>(() => ({
  model_error: tr('A model request returned no valid choice.'),
  pass_rate: tr('Candidate pass rate below target'),
  regression: tr('Regression detected'),
  forbidden_tool: tr('Candidate proposal violated a constraint'),
  token_limit: tr('Candidate token limit exceeded'),
  tokens_unknown: tr('Incomplete token counts'),
  cost_unknown: tr('Missing usage or price'),
  cost_limit: tr('Estimated cost exceeds threshold'),
  latency: tr('Candidate P95 latency exceeded the limit'),
  'benchmark.dispatch_unknown': tr(
    'Worker lost while sending. Charges may apply. Check the provider log. No automatic resend.',
  ),
  'benchmark.recovery_exhausted': tr('Worker lost repeatedly. Stopped claiming tasks.'),
  'benchmark.stale': tr('The model, route or inputs changed during evaluation.'),
  'benchmark.model_unavailable': tr('The worker did not load the confirmed model version.'),
  'benchmark.model_error': tr('Model request failed.'),
  'benchmark.egress_denied': tr('This source is not authorized for remote evaluation.'),
  'benchmark.source_changed': tr('The original session configuration changed.'),
  'benchmark.forbidden': tr('Forbidden tool selected'),
  'runtime.model_invalid': tr('Model response violated the single-choice contract.'),
  'runtime.tool_denied': tr('Tool outside the allowed choices.'),
  'runtime.provider_unavailable': tr('Model service temporarily unavailable.'),
}))
export const detail = (code: string) => messages()[code] ?? labError(code)
export const expectedRate = (bps: number) => Number((bps / 100).toFixed(2)) + '%'
export const dollars = (value: number | null) =>
  value == null
    ? tr('Unknown value')
    : '$' +
      Number(value.toFixed(9)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 9 })
