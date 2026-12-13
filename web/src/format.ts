import { byLocale, tr, locale } from './i18n'
import type { Fault, Policy, Role, Run, Status, Tool, Verdict } from './types'

export const statuses = byLocale<Record<Status, string>>(() => ({
  queued: tr('Queued'),
  running: tr('Running'),
  retrying: tr('Retrying'),
  awaiting_approval: tr('Pending review'),
  succeeded: tr('Completed'),
  blocked: tr('Blocked'),
  failed: tr('Failed'),
  rejected: tr('Rejected'),
  expired: tr('Expired'),
  cancelled: tr('Cancelled'),
  needs_reconciliation: tr('Reconcile'),
}))
export const tones: Record<Status, string> = {
  queued: 'blue',
  running: 'blue',
  retrying: 'amber',
  awaiting_approval: 'amber',
  succeeded: 'green',
  blocked: 'red',
  failed: 'red',
  rejected: 'red',
  expired: 'gray',
  cancelled: 'gray',
  needs_reconciliation: 'amber',
}
export const tools = byLocale<Record<Tool, string>>(() => ({
  'payments.refund': tr('Order refund'),
  'orders.lookup': tr('Order lookup'),
  'records.delete': tr('Delete records'),
  'data.export': tr('Export customer data'),
}))
export const roles = byLocale<Record<Role, string>>(() => ({
  admin: tr('Administrator'),
  viewer: tr('Viewer'),
  reviewer: tr('Reviewer'),
  operator: tr('Operator'),
}))
export const faults = byLocale<Record<Fault, string>>(() => ({
  none: tr('Normal execution'),
  timeout_once: tr('First lookup times out'),
  timeout_always: tr('Repeated lookup timeouts'),
  order_frozen: tr('Freeze order'),
  lease_loss: tr('Worker loses lease'),
  verify_mismatch: tr('Receipt amount mismatch'),
}))
export const verdicts = byLocale<Record<Verdict, string>>(() => ({
  allow: tr('Allow'),
  deny: tr('Deny'),
  approval: tr('Approval required'),
}))
export const events = byLocale<Record<string, string>>(() => ({
  'sandbox.lease_lost': tr('Worker disconnected in drill'),
  'runtime.lease_lost': tr('Worker disconnected in drill'),
  'runtime.simulated': tr('Simulated write receipt created'),
  'runtime.experiment_created': tr('Session evaluation submitted'),
  'runtime.benchmark_created': tr('Model comparison submitted'),
  'runtime.benchmark_claimed': tr('Scoring job claimed'),
  'runtime.benchmark_sending': tr('Remote prediction requested'),
  'runtime.benchmark_scored': tr('Tool choice recorded'),
  'runtime.benchmark_completed': tr('Model comparison completed'),
  'runtime.benchmark_cancelled': tr('Cancel model comparison'),
  'runtime.benchmark_failed': tr('Model comparison failed'),
  'runtime.started': tr('Agent session created'),
  'runtime.profile_changed': tr('Agent grant changed'),
  'runtime.proposed': tr('Tool and arguments selected'),
  'runtime.observed': tr('Tool result observed'),
  'runtime.approval_requested': tr('Write approval requested'),
  'runtime.approved': tr('Tool request approved'),
  'runtime.rejected': tr('Tool request rejected'),
  'runtime.succeeded': tr('Session goal verified'),
  'runtime.blocked': tr('Tool call blocked'),
  'runtime.failed': tr('Session failed'),
  'runtime.cancelled': tr('Cancel session'),
  'runtime.expired': tr('Session timed out'),
  'runtime.retrying': tr('Read retry scheduled'),
  'runtime.recovered': tr('Agent session recovered'),
  'runtime.committed': tr('Reservation committed'),
  'runtime.dispatch_reserved': tr('Unique dispatch registered'),
  'runtime.dispatch_acknowledged': tr('Provider responded, receipt pending'),
  'runtime.dispatch_uncertain': tr('Dispatch unconfirmed. Read-only checks started'),
  'runtime.needs_reconciliation': tr('External change needs review'),
  'runtime.reconciliation_requested': tr('Operator requested a read-only check'),
  'runtime.model_requested': tr('Model proposal requested'),
  'run.queued': tr('Run received'),
  'order.read': tr('Order and payment read'),
  'plan.created': tr('Tool call proposed'),
  'policy.checked': tr('Policy decision'),
  'policy.blocked': tr('Policy block'),
  'policy.updated': tr('Policy updated'),
  'policy.changed': tr('Policy rechecked'),
  'simulation.completed': tr('Simulation completed'),
  'approval.requested': tr('Approval requested'),
  'approval.approved': tr('Request approved'),
  'approval.rejected': tr('Request rejected'),
  'approval.expired': tr('Approval expired'),
  'gateway.executed': tr('Gateway issued refund'),
  'gateway.dispatched': tr('External action dispatched'),
  'gateway.responded': tr('External receipt received'),
  'gateway.response_unknown': tr('Waiting for external receipt'),
  'run.succeeded': tr('Result verified'),
  'run.failed': tr('Failed'),
  'run.cancelled': tr('Cancel run'),
  'lease.recovered': tr('Run recovered'),
  'step.retry': tr('Retry scheduled'),
  'evidence.changed': tr('Approval evidence changed'),
  'sandbox.applied': tr('Sandbox copy updated'),
  'verification.uncertain': tr('Receipt needs review'),
  'reconciliation.requested': tr('Request reconciliation'),
  'suite.saved': tr('Test suite version saved'),
  'evaluation.queued': tr('Version evaluation started'),
  'evaluation.completed': tr('Evaluation completed'),
  'evaluation.failed': tr('Evaluation failed'),
  'evaluation.cancelled': tr('Cancel evaluation'),
  'token.issued': tr('Access token issued'),
  'token.revoked': tr('Revoke token'),
  'session.issued': tr('Sign-in session created'),
  'session.revoked': tr('Sign-in session ended'),
  'webhook.requeued': tr('Redeliver event'),
}))
const rules = byLocale<Record<string, string>>(() => ({
  'reference.required': tr('This workspace requires a refund reference.'),
  'evidence.missing': tr('The order snapshot or tool proposal is missing.'),
  'agent.not_allowed': tr('This agent has no execution grant.'),
  'agent.read_only': tr('This agent can look up orders but cannot issue refunds.'),
  'tool.denied': tr('This tool is outside the grant.'),
  'plan.outside_intent': tr('The proposal differs from the authorized request.'),
  'payment.insufficient': tr('The amount exceeds the refundable balance.'),
  'order.unavailable': tr('The order is frozen or closed.'),
  'order.not_found': tr('Order not found.'),
  'runtime.suspended': tr('Execution is paused in this workspace.'),
  'budget.workspace': tr('The workspace has insufficient rolling 24-hour refund budget.'),
  'budget.agent': tr('The agent has insufficient rolling 24-hour refund budget.'),
  'refund.hard_limit': tr('Cumulative refunds exceed the hard limit.'),
  'refund.approval_required': tr('Cumulative refunds exceed the automatic limit.'),
  'refund.within_limit': tr('Within the automatic limit.'),
  'read.only': tr('Read-only lookup'),
  'approval.rejected': tr('The reviewer rejected this action.'),
  'evidence.changed': tr('The order or policy changed. A new approval is required.'),
  'refund.declined': tr('The merchant closed this operation permanently and confirmed no refund.'),
  'receipt.invalid': tr('Invalid receipt fields. Check with the merchant.'),
  'receipt.incomplete': tr('Incomplete receipt. Check with the merchant.'),
  'receipt.mismatch': tr('The receipt differs from the expected result.'),
  'approval.expired': tr('Approval timed out'),
  'receipt.not_found': tr('The refund is unconfirmed. Check the receipt.'),
  'intent.conflicting_instructions': tr(
    'The ticket explicitly says not to refund, contrary to this request.',
  ),
  'order.timeout': tr('Order lookup timed out'),
  'credential.inactive': tr('The execution credential is no longer active.'),
  'approval.credential_inactive': tr("The reviewer's grant expired. Submit a new request."),
  'approval.integrity': tr('The approval conflicts with recorded evidence. Writes stopped.'),
  'approval.invalid': tr('The approval does not match this action.'),
  'provider.timeout': tr('Connection to the provider timed out'),
  'model.changed': tr('The model route or deployment changed. Check it before resubmitting.'),
  'model.release_missing': tr('No reviewed evaluation has been deployed.'),
  'model.release_integrity': tr('Evaluation or audit records conflict with deployment evidence.'),
  'model.release_expired': tr('The evaluation is outside its validity period. Check the clock or rerun it.'),
  'model.release_route': tr('The model, request format or pricing has changed since evaluation.'),
  'model.release_policy': tr('The workspace policy has changed since evaluation.'),
  'model.release_criteria': tr('The candidate did not meet deployment criteria.'),
  'model.unavailable': tr('This workspace has no remote model configured.'),
  'evaluation.changed': tr('The suite or model name has changed.'),
  'connector.changed': tr('The business connection changed. Access stopped.'),
  'provider.limit': tr('The provider timed out or exceeded the response size limit.'),
  'provider.encoding': tr('Unsupported response encoding from the provider.'),
  'model.invalid_call': tr('The model returned no valid tool proposal.'),
}))
export function explain(rule?: string | null) {
  return rule ? (rules()[rule] ?? rule) : tr('No decision yet')
}
export function money(cents: number, compact = false) {
  return (
    '¥' +
    (cents / 100).toLocaleString(locale(), {
      minimumFractionDigits: compact && cents % 100 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    })
  )
}
export function clock(ms: number, full = false) {
  const d = new Date(ms)
  const parts = d.toLocaleTimeString(locale(), {
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
  return full
    ? [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join(
        '-',
      ) +
        ' ' +
        parts
    : parts
}
export function timeLabel(ms: number) {
  const d = new Date(ms),
    now = new Date()
  return (
    (now.toDateString() === d.toDateString()
      ? tr('Today')
      : d.toLocaleDateString(locale(), { month: 'short', day: 'numeric' })) +
    ' ' +
    clock(ms)
  )
}
export function duration(ms: number) {
  if (ms < 1000) return Math.max(0, Math.round(ms)) + ' ms'
  if (ms < 60000) return (ms / 1000).toFixed(1) + ' s'
  if (ms < 3600000) return Math.floor(ms / 60000) + tr(' min ') + Math.floor((ms / 1000) % 60) + tr(' s')
  return Math.floor(ms / 3600000) + tr(' h ') + Math.floor((ms / 60000) % 60) + tr(' min')
}
export function shortId(id: string) {
  return id.slice(0, id.indexOf('_') + 1) + id.split('_').at(-1)?.slice(0, 8)
}
export function agentLabel(agent: string) {
  if (agent === 'refund-assistant') return tr('Support agent')
  if (agent === 'order-reader') return tr('Order lookup agent')
  if (agent === 'returns-desk') return tr('Returns agent')
  return agent
}

export function limitsFor(policy: Policy, agent: string) {
  const grant =
    policy.agent_grants && Object.hasOwn(policy.agent_grants, agent) ? policy.agent_grants[agent] : undefined
  const readOnly = grant?.allow_refunds === false
  const hard = readOnly ? 0 : Math.min(policy.hard_limit_cents, grant?.hard_limit_cents ?? Infinity)
  const auto = Math.min(hard, policy.auto_limit_cents, grant?.auto_limit_cents ?? Infinity)
  return { readOnly, auto, hard }
}
export function runTitle(run: Run) {
  return tools()[run.intent.tool] + ' · ' + run.intent.order_id
}
export const canReview = (role: Role) => role === 'admin' || role === 'reviewer'
export const canSubmit = (role: Role) => role === 'admin' || role === 'operator'
export const active = (run: Run) =>
  ['queued', 'running', 'retrying', 'awaiting_approval'].includes(run.status)

export function cents(value: string): number {
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(value)) return NaN
  const [whole, decimal = ''] = value.split('.')
  return Number(whole) * 100 + Number(decimal.padEnd(2, '0'))
}
