import type {
  BenchmarkSpec,
  BenchmarkStatus,
  DecisionCase,
  DecisionPoint,
  DecisionSource,
  Prediction,
  ModelRoute,
} from '../../../sdk/typescript/src/benchmarks'
import { title } from '../runtime/model'
import { labError } from '../time/model'

export const home = '#lab/decisions'
export const base = '/v1/runtime/benchmarks'
export const reportUrl = (id: string) => home + '/report/' + id
export const sourceUrl = (id: string) => '/v1/runtime/sessions/' + id + '/decisions'
export const pickName = (name: string | null | undefined) =>
  name === 'stop' ? '主动停止' : name ? title(name) : '未选择'
export type Entry = { point: DecisionPoint; label: DecisionCase; remote: ModelRoute | null }
export function draft(source: DecisionSource, point: DecisionPoint, label?: DecisionCase): Entry {
  return {
    point,
    remote: source.remote,
    label: label ?? { source: source.id, event: point.event, expected: point.original, forbidden: [] },
  }
}
export function initial(source: DecisionSource, query: string) {
  const params = new URLSearchParams(query)
  const at = params.get('at'),
    hash = params.get('hash')
  if (!query) return source.points.slice(0, 8).map((p) => draft(source, p))
  if (params.size !== 2 || query.includes('?')) return null
  if (params.getAll('at').length !== 1 || params.getAll('hash').length !== 1) return null
  const p = source.points.find((p) => String(p.event.sequence) === at && p.event.hash === hash)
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
export const statusNames: Record<BenchmarkStatus, string> = {
  queued: '排队中',
  running: '评估中',
  sending: '已提交模型请求',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
}
export function delta(a?: Prediction, b?: Prediction) {
  if (!a || !b) return '等待结果'
  if (a.error || b.error) return '请求异常'
  if (a.passed !== b.passed) return b.passed ? '改善' : '退步'
  if (!a.passed) return '均未达标'
  return '一致'
}
const messages: Record<string, string> = {
  model_error: '有模型请求未得到有效选择',
  pass_rate: '候选通过率未达标',
  regression: '出现退步',
  forbidden_tool: '候选提议违反约束',
  token_limit: '候选 Token 总量超限',
  tokens_unknown: '未返回完整 Token 用量',
  cost_unknown: '缺少用量或单价',
  cost_limit: '估算费用超过门槛',
  latency: '候选 P95 延迟超限',
  'benchmark.dispatch_unknown': '发送阶段执行器失联，费用可能已产生。请先查上游记录。系统不会自动重发。',
  'benchmark.recovery_exhausted': '执行器连续失联，已停止领取任务。',
  'benchmark.stale': '模型、路由或输入在评估期间发生变化。',
  'benchmark.model_unavailable': '执行器未加载已确认的模型版本。',
  'benchmark.model_error': '模型请求失败。',
  'benchmark.egress_denied': '该来源未被授权执行远程评估。',
  'benchmark.source_changed': '原会话的配置已变化。',
  'benchmark.forbidden': '命中禁用工具',
  'runtime.model_invalid': '模型响应不符合单次工具选择约定。',
  'runtime.tool_denied': '工具不在允许的选择范围内。',
  'runtime.provider_unavailable': '模型服务暂不可用。',
}
export const detail = (code: string) => messages[code] ?? labError(code)
export const expectedRate = (bps: number) => Number((bps / 100).toFixed(2)) + '%'
export const dollars = (value: number | null) =>
  value == null
    ? '未知'
    : '$' +
      Number(value.toFixed(9)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 9 })
