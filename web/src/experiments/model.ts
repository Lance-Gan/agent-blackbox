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
export const expected: Record<ExpectedOutcome, string> = {
  verified: '目标完成并核验',
  'runtime.stock_insufficient': '拦截 · 库存不足',
  'runtime.quantity_limit': '拦截 · 预留超额',
  'runtime.step_limit': '拦截 · 步数耗尽',
  'runtime.unit_limit': '拦截 · 执行预算耗尽',
  'runtime.provider_unavailable': '失败 · 重试耗尽',
  'simulation.unobserved': '拦截 · 缺少历史值',
  'simulation.receipt_mismatch': '失败 · 回执不一致',
}
export const isExpected = (value: unknown): value is ExpectedOutcome =>
  typeof value === 'string' && Object.hasOwn(expected, value)
export const causes: Record<string, string> = {
  pass_rate: '通过率低于设定要求',
  regression: '存在基线通过、候选失败的用例',
  unexpected_success: '本应被阻止的任务却成功执行',
  forbidden_tool: '出现用例禁止的工具提议',
  total_units: '候选累计消耗超出上限',
  interrupted: '有任务被取消或已过期',
  outcome: '执行结果与预期不同',
  cost: '超出用例消耗上限',
  output: '预期输出字段不匹配',
  retry: '未观察到预期的重试事件',
  recovery: '未观察到预期的租约恢复',
}
export const why = (reason: string) => causes[reason] ?? labError(reason)
export const shortFault = (fault: RuntimeCase['fault']) =>
  fault === 'verify_mismatch' ? '模拟回执不一致' : faults[fault ?? 'none']
export function summarize(c: RuntimeCase) {
  return (
    [
      c.available != null ? '库存 ' + c.available + ' 件' : undefined,
      c.max_steps != null ? c.max_steps + ' 步' : undefined,
      c.max_units != null ? c.max_units + ' 单位' : undefined,
      c.fault && c.fault !== 'none' ? shortFault(c.fault) : undefined,
    ]
      .filter(Boolean)
      .join(' · ') || '沿用记录值'
  )
}
export function single(source: AgentSession, event: AuditEvent, revision: number): RuntimeCase {
  const value = source.history.find((o) => o.tool === 'inventory.check')?.output.available
  const quantity = source.request.inputs.quantity
  const needsStock = source.target === 'inventory.reserve'
  const shortage = needsStock && typeof value === 'number' && typeof quantity === 'number' && value < quantity
  return {
    label: title(source.target).slice(0, 38) + (shortage ? ' · 库存不足' : ' · 结果核验'),
    source: source.id,
    event: { sequence: event.sequence, hash: event.hash },
    revision,
    expected: shortage ? 'runtime.stock_insufficient' : 'verified',
  }
}

export function presets(source: AgentSession, base: RuntimeCase): RuntimeCase[] {
  const reserve = source.target === 'inventory.reserve'
  if (source.binding.tools.some((t) => t.name === source.target && t.driver === 'https-action')) {
    return [
      { ...base, label: '外部变更投影' },
      {
        ...base,
        label: '回执不符时停止',
        fault: 'verify_mismatch',
        expected: 'simulation.receipt_mismatch',
        output: {},
      },
      { ...base, label: '失联后接管', fault: 'lease_loss' },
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
    ? { ...base, label: '正常预留', output: { reserved: count, remaining: available - count } }
    : base
  const fast: RuntimeCase = fixture
    ? {
        ...base,
        label: '缺货提前停止',
        expected: 'runtime.stock_insufficient',
        available: 0,
        forbidden_tools: ['delivery.quote'],
        max_spent: 3,
      }
    : { ...base, label: '读取超时后重试', fault: 'timeout_once' }
  return [first, fast, { ...base, label: '失联后接管', fault: 'lease_loss' }]
}

export function fromBranch(row: BranchDetail): RuntimeExperimentSpec {
  const config = row.configuration as Partial<RuntimeCase>
  const outcome = isExpected(row.reason) ? row.reason : 'verified'
  return {
    name: '复查 · ' + row.label.slice(0, 40),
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
