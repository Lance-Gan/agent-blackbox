import { tr } from '../i18n'
import { eventQuery, matchesPin, pinQuery, readPin } from '../eventPin'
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
  '#time/' + kind + '/' + id + (event ? pinQuery(event) : '')
export const forkUrl = (kind: BranchKind, id: string, event?: Pick<AuditEvent, 'sequence' | 'hash'>) =>
  '#simulation/' + kind + '/' + id + (event ? pinQuery(event) : '')
export const branchUrl = (id: string) => '#simulation/result/' + id
export const compareUrl = (ids: string[]) => '#simulation/compare/' + ids.join('/')
export const validId = (id: string | undefined): id is string =>
  !!id && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(id)
export const labError = (key?: string | null) => {
  if (!key) return '—'
  const errors: Record<string, string> = {
    'simulation.unobserved': tr('No matching read at this point. Live tools were not contacted.'),
    'simulation.receipt_mismatch': tr('Simulated receipt differs from expectation.'),
    'simulation.integrity': tr('Simulation settings differ from the saved evidence.'),
    'runtime.attempt_limit': tr('Lease reclaim limit reached.'),
    'runtime.no_candidate': tr('No eligible tool.'),
    'runtime.actor_revoked': tr("The requester's execution grant is no longer valid."),
  }
  return errors[key] ?? (key.startsWith('runtime.') ? explainRuntime(key) : explain(key))
}
export const stateName = (s: SessionStatus | Run['status']) =>
  s === 'awaiting_input' ? tr('Awaiting proposal') : statuses()[s]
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
  if (item.kind === 'runtime.proposed' && tool) return tr('Proposal · ') + title(tool)
  if (item.kind === 'runtime.observed' && tool) return tr('Read · ') + title(tool)
  return events()[item.kind] ?? item.kind
}
export function branchFrom(trace: AuditEvent[] | undefined) {
  return trace?.[0]?.data.branch as BranchInfo | undefined
}
export function requestedIndex(trace: AuditEvent[], fallback: number) {
  const query = eventQuery()
  if (!query) return fallback
  const pin = readPin(query)
  return pin ? trace.findIndex((e) => matchesPin(e, pin)) : -1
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
    [tr('Session status')]: stateName(row.status),
    [tr('Next tool')]: row.pending ? title(row.pending.tool) : undefined,
    [tr('Review status')]: review
      ? {
          pending: tr('Awaiting independent review'),
          approved: tr('Approved'),
          rejected: tr('Rejected'),
          expired: tr('Expired'),
          cancelled: tr('Cancelled'),
          invalidated: tr('Invalid'),
        }[review]
      : undefined,
    [tr('Reviewer')]: row.review?.reviewer ?? undefined,
    [tr('Latest tool')]: latest ? title(latest.tool) : undefined,
    [tr('Calls completed')]: row.count,
    [tr('Execution units')]: row.spent,
    [tr('Model turns')]: row.model_calls,
    [tr('Retry')]: row.retries,
    [tr('Lease recovery')]: row.recoveries,
    ...Object.fromEntries(
      row.history.flatMap((o) =>
        Object.entries(o.output).map(([key, value]) => [
          fields()[key] ?? o.tool + '.' + key,
          formatValue(key, value),
        ]),
      ),
    ),
    [tr('Reason')]: row.error ? labError(row.error) : undefined,
  }
}
export function orderSummary(row: Run): Summary {
  const snap = row.snapshot
  return {
    [tr('Run status at event')]: stateName(row.status),
    [tr('Order version')]: snap ? 'v' + snap.version : undefined,
    [tr('Order status')]: snap
      ? { paid: tr('Payment received'), frozen: tr('Frozen'), closed: tr('Closed') }[snap.state]
      : undefined,
    [tr('Refundable amount')]: snap ? money(snap.paid_cents - snap.refunded_cents) : undefined,
    [tr('Proposed tool')]: row.proposal ? tools()[row.proposal.tool] : undefined,
    [tr('Policy decision')]: row.decision ? verdicts()[row.decision.verdict] : undefined,
    [tr('Rule')]: row.decision ? explain(row.decision.rule) : undefined,
    [tr('Projected balance')]: row.simulation ? money(row.simulation.after_cents) : undefined,
    [tr('Review ID')]: row.approval_id ?? undefined,
    [tr('Receipt amount')]: row.receipt ? money(row.receipt.amount_cents) : undefined,
    [tr('Result available')]: row.output ? tr('Yes') : undefined,
    [tr('Retry')]: row.retries,
    [tr('Exception')]: row.error ? labError(row.error) : undefined,
  }
}
export function changes(before: Summary, after: Summary) {
  return Array.from(new Set([...Object.keys(after), ...Object.keys(before)]))
    .filter((key) => before[key] !== after[key])
    .map((key) => ({ key, before: before[key], after: after[key] }))
}
