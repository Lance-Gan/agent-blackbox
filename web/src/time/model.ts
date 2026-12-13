import type {
  AgentSession,
  Observation,
  SessionReview,
  SessionStatus,
  SessionStep,
  ToolCall,
} from '../../../sdk/typescript/src/runtime'
import type { BranchInfo, BranchKind } from '../../../sdk/typescript/src/simulation'
import type { AuditEvent, Run } from '../types'
import { events, explain, money, statuses, tools, verdicts } from '../format'
import { activeSession, explainRuntime, fields, formatValue, title } from '../runtime/model'

export const simulations = '/v1/simulations'
export const sourceUrl = (kind: BranchKind, id: string) => (kind === 'order' ? '#runs/' : '#agents/') + id
export const atUrl = (kind: BranchKind, id: string, event?: Pick<AuditEvent, 'sequence' | 'hash'>) =>
  '#time/' + kind + '/' + id + (event ? '?at=' + event.sequence + '&hash=' + event.hash : '')
export const forkUrl = (kind: BranchKind, id: string, event?: Pick<AuditEvent, 'sequence' | 'hash'>) =>
  '#simulation/' + kind + '/' + id + (event ? '?at=' + event.sequence + '&hash=' + event.hash : '')
export const branchUrl = (id: string) => '#simulation/result/' + id
export const compareUrl = (ids: string[]) => '#simulation/compare/' + ids.join('/')
export const validId = (id: string | undefined): id is string =>
  !!id && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(id)
export const labError = (key?: string | null) => {
  if (!key) return '—'
  const errors: Record<string, string> = {
    'simulation.unobserved': '选定时刻缺少匹配的只读结果，未访问线上工具。',
    'simulation.receipt_mismatch': '模拟回执与预期不一致。',
    'simulation.integrity': '模拟配置与保存的执行证据不符。',
    'runtime.attempt_limit': '租约重领次数已达上限。',
    'runtime.no_candidate': '没有满足条件的候选工具。',
    'runtime.actor_revoked': '提交人的执行权限已失效。',
  }
  return errors[key] ?? (key.startsWith('runtime.') ? explainRuntime(key) : explain(key))
}
export const stateName = (s: SessionStatus | Run['status']) =>
  s === 'awaiting_input' ? '等待提议' : statuses[s]
export const isFault = (item: AuditEvent) =>
  [
    'lease.recovered',
    'sandbox.lease_lost',
    'runtime.lease_lost',
    'runtime.recovered',
    'step.retry',
    'runtime.retrying',
    'runtime.dispatch_uncertain',
    'runtime.needs_reconciliation',
    'runtime.reconciliation_requested',
    'gateway.response_unknown',
    'verification.uncertain',
    'reconciliation.requested',
    'evidence.changed',
    'runtime.failed',
    'run.failed',
    'runtime.expired',
    'run.expired',
  ].includes(item.kind)
export function phase(item: AuditEvent) {
  if (isFault(item))
    return item.kind.includes('recover') || item.kind === 'runtime.reconciliation_requested'
      ? 'recovery'
      : 'fault'
  if (/failed|blocked|expired|rejected|cancelled/.test(item.kind)) return 'stop'
  if (item.kind.includes('succeeded')) return 'verified'
  if (/approval|approved|policy/.test(item.kind)) return 'review'
  if (/committed|simulated|dispatch|gateway|sandbox.applied/.test(item.kind)) return 'write'
  if (/read|observed/.test(item.kind)) return 'read'
  return 'control'
}
export function eventTitle(item: AuditEvent) {
  const tool =
    (item.data.observation as Observation | undefined)?.tool ??
    (item.data.proposal as ToolCall | undefined)?.tool
  if (item.kind === 'runtime.proposed' && tool) return '提议 · ' + title(tool)
  if (item.kind === 'runtime.observed' && tool) return '读取 · ' + title(tool)
  return events[item.kind] ?? item.kind
}
export function branchFrom(trace: AuditEvent[] | undefined) {
  return trace?.[0]?.data.branch as BranchInfo | undefined
}
export function requestedIndex(trace: AuditEvent[], fallback: number) {
  const query = new URLSearchParams(location.hash.split('?')[1])
  const seq = query.get('at')
  const hash = query.get('hash')
  if (seq === null && hash === null) return fallback
  if (!seq || (hash !== null && !/^[a-f0-9]{64}$/.test(hash))) return -1
  return trace.findIndex((e) => String(e.sequence) === seq && (!hash || e.hash === hash))
}

// Replay uses the original immutable task envelope, never the materialized outcome.
// All changing state is rebuilt from the selected prefix of committed events.
export function sessionAt(session: AgentSession, history: AuditEvent[]): AgentSession {
  const frame: AgentSession = {
    ...session,
    updated_at: session.created_at,
    step: 'plan',
    status: 'queued',
    history: [],
    pending: null,
    candidates: [],
    turn: null,
    review: null,
    result: null,
    events: [],
    error: null,
    finished_at: null,
    count: 0,
    spent: 0,
    retries: 0,
    recoveries: 0,
    model_calls: 0,
  }
  for (const event of history) {
    const { kind, data } = event
    frame.events.push(event.sequence)
    frame.status = data.status as SessionStatus
    frame.step = data.step as SessionStep
    frame.updated_at = event.at
    frame.error = typeof data.reason === 'string' ? data.reason : null
    if (kind === 'runtime.model_requested') frame.model_calls++
    if (kind === 'runtime.recovered') frame.recoveries++
    if (kind === 'runtime.retrying') frame.retries++
    if (kind === 'runtime.cancelled') frame.error = 'runtime.cancelled'
    if (kind === 'runtime.rejected') frame.error = 'runtime.rejected'
    if (data.proposal) frame.pending = data.proposal as ToolCall
    if (data.review) frame.review = data.review as SessionReview
    if (data.observation) {
      const observation = data.observation as Observation
      frame.history.push(observation)
      frame.count = frame.history.length
      frame.spent = Number(data.spent ?? frame.spent + observation.units)
      frame.pending = null
      if (kind === 'runtime.succeeded') frame.result = observation.output
    }
    if (activeSession(frame.status)) frame.finished_at = null
    else {
      frame.finished_at = event.at
      if (
        frame.status !== 'succeeded' &&
        frame.step !== 'verify' &&
        (frame.review?.state === 'pending' || frame.review?.state === 'approved')
      )
        frame.review = {
          ...frame.review,
          state:
            frame.status === 'expired'
              ? 'expired'
              : frame.status === 'cancelled'
                ? 'cancelled'
                : 'invalidated',
        }
    }
  }
  return frame
}

type Summary = Record<string, string | number | undefined>
export function sessionSummary(row: AgentSession): Summary {
  const review = row.review?.state
  const latest = row.history.at(-1)
  return {
    会话状态: stateName(row.status),
    待调用工具: row.pending ? title(row.pending.tool) : undefined,
    审批状态: review
      ? {
          pending: '等待独立审批',
          approved: '已通过',
          rejected: '已拒绝',
          expired: '已过期',
          cancelled: '已取消',
          invalidated: '失效',
        }[review]
      : undefined,
    审批人: row.review?.reviewer ?? undefined,
    最近完成: latest ? title(latest.tool) : undefined,
    完成调用: row.count,
    执行单位: row.spent,
    模型轮次: row.model_calls,
    重试: row.retries,
    租约恢复: row.recoveries,
    ...Object.fromEntries(
      row.history.flatMap((o) =>
        Object.entries(o.output).map(([key, value]) => [
          fields[key] ?? o.tool + '.' + key,
          formatValue(key, value),
        ]),
      ),
    ),
    原因: row.error ? labError(row.error) : undefined,
  }
}
export function orderSummary(row: Run): Summary {
  const snap = row.snapshot
  return {
    任务状态: stateName(row.status),
    订单版本: snap ? 'v' + snap.version : undefined,
    订单状态: snap ? { paid: '已付款', frozen: '已冻结', closed: '已关闭' }[snap.state] : undefined,
    可退金额: snap ? money(snap.paid_cents - snap.refunded_cents) : undefined,
    提议工具: row.proposal ? tools[row.proposal.tool] : undefined,
    策略判定: row.decision ? verdicts[row.decision.verdict] : undefined,
    命中规则: row.decision ? explain(row.decision.rule) : undefined,
    模拟后余额: row.simulation ? money(row.simulation.after_cents) : undefined,
    审批单: row.approval_id ?? undefined,
    回执金额: row.receipt ? money(row.receipt.amount_cents) : undefined,
    已取得核验结果: row.output ? '是' : undefined,
    重试: row.retries,
    异常: row.error ? labError(row.error) : undefined,
  }
}
export function changes(before: Summary, after: Summary) {
  return Array.from(new Set([...Object.keys(after), ...Object.keys(before)]))
    .filter((key) => before[key] !== after[key])
    .map((key) => ({ key, before: before[key], after: after[key] }))
}
