import { tr } from './i18n'
import { RefundThreshold } from './design/RefundThreshold'
import { useState } from 'react'
import {
  ArrowRight,
  BadgeCheck,
  ChevronRight,
  FlaskConical,
  Hourglass,
  ShieldCheck,
  ShieldX,
} from 'lucide-react'
import { active, agentLabel, canReview, canSubmit, explain, limitsFor, money } from './format'
import { refresh, request } from './api'
import { Callout, DialogTrigger, ErrorNote, Fields, Modal, useAction, useWorkspace } from './ui'
import type {
  AuditEvent,
  Decision,
  Observation,
  Order,
  Proposal,
  Receipt,
  Run,
  Simulation,
  Status,
  Step,
} from './types'

function observation(event: AuditEvent): Order | undefined {
  if (event.kind === 'order.read') return event.data.output as Order
  if (event.kind === 'evidence.changed' || event.kind === 'policy.blocked')
    return event.data.snapshot as Order | undefined
}

export function snapshotAt(trace: AuditEvent[], index: number): Observation | undefined {
  for (let i = Math.min(index, trace.length - 1); i >= 0; i--) {
    const snapshot = observation(trace[i])
    if (snapshot) {
      const { sequence, hash } = trace[i]
      return { snapshot, ref: { sequence, hash } }
    }
  }
}

export function atEvent(run: Run, trace: AuditEvent[]): Run {
  const frame: Run = {
    ...run,
    step: 'observe',
    status: 'queued',
    retries: 0,
    error: null,
    updated_at: run.created_at,
    finished_at: null,
    snapshot: null,
    decision: null,
    proposal: null,
    simulation: null,
    receipt: null,
    usage: null,
    approval_id: null,
    output: null,
    dispatched_at: null,
    attempt: 0,
  }
  for (const event of trace) {
    const data = event.data
    frame.status = data.status as Status
    frame.step = data.step as Step
    frame.updated_at = event.at
    if (event.kind !== 'step.retry') frame.error = null
    const snapshot = observation(event)
    if (snapshot) {
      frame.snapshot = snapshot
      frame.simulation = null
      frame.approval_id = null
    }
    if (event.kind === 'plan.created') {
      frame.proposal = data.output as Proposal
      frame.usage = data.usage as Run['usage']
    }
    if (event.kind === 'policy.checked') frame.decision = data.output as Decision
    if (event.kind === 'simulation.completed') frame.simulation = data.output as Simulation
    if (event.kind === 'approval.requested') frame.approval_id = data.approval_id as string
    if (event.kind === 'approval.rejected') frame.error = 'approval.rejected'
    if (event.kind === 'approval.expired') frame.error = 'approval.expired'
    if (event.kind === 'step.retry') frame.retries++
    if (event.kind === 'gateway.dispatched') frame.dispatched_at = event.at
    if (event.kind === 'evidence.changed') frame.decision = data.output as Decision
    if (event.kind === 'policy.blocked') {
      frame.error = data.rule as string
      if (data.output) frame.decision = data.output as Decision
    }
    if (['gateway.executed', 'sandbox.applied', 'gateway.responded'].includes(event.kind))
      frame.receipt = data.output as Receipt
    if (event.kind === 'run.succeeded' || (event.kind === 'run.failed' && data.output))
      frame.output = data.output as Run['output']
    if (data.error) frame.error = String(data.error)
    if (!active(frame)) frame.finished_at = event.at
  }
  return frame
}

export function RunActions({ run, point }: { run: Run; point?: Observation }) {
  const { me, replay, notify } = useWorkspace()
  const { busy, act, error } = useAction()
  const [confirm, setConfirm] = useState(false)
  const cancel = canSubmit(me.role) && active(run) && !run.dispatched_at && !run.receipt
  const reconcile = canReview(me.role) && run.status === 'needs_reconciliation'
  function operate() {
    void act(async () => {
      await request('/v1/runs/' + run.id + (reconcile ? '/reconcile' : '/cancel'), 'POST')
      setConfirm(false)
      notify(
        reconcile ? tr('Reconciliation requested. This does not repeat the write.') : tr('Task cancelled.'),
      )
      void refresh()
    })
  }
  return (
    <div className="button-row">
      {point && canSubmit(me.role) && (
        <DialogTrigger className="btn compact" open={() => replay(run.id, point)}>
          <FlaskConical size={15} />
          {tr('Sandbox retest')}
        </DialogTrigger>
      )}
      {(cancel || reconcile) && (
        <DialogTrigger
          className={'btn compact ' + (cancel ? 'destructive' : 'primary')}
          open={() => setConfirm(true)}
        >
          {cancel ? tr('Cancel run') : tr('Reconcile again')}
        </DialogTrigger>
      )}
      {confirm && (
        <Modal
          onClose={() => setConfirm(false)}
          title={cancel ? tr('Cancel this run?') : tr('Check the external receipt again?')}
        >
          <div className="modal-content">
            <Callout tone="warn">
              {cancel
                ? tr('Cancellation stops all remaining steps. This run will not resume.')
                : tr('Check the original receipt without resubmitting the refund.')}
            </Callout>
            {error != null && <ErrorNote error={error} />}
          </div>
          <footer className="modal-actions">
            <button className="btn" onClick={() => setConfirm(false)}>
              {tr('Back')}
            </button>
            <button className="btn primary" disabled={busy} onClick={operate}>
              {tr('Confirm')}
              {cancel ? tr('Cancel') : tr('Check status')}
            </button>
          </footer>
        </Modal>
      )}
    </div>
  )
}

export function Inspector({ run }: { run: Run }) {
  const { board, review, me } = useWorkspace()
  const pending = board.approvals.find((item) => item.id === run.approval_id)
  const success = run.status === 'succeeded'
  const needsReview = run.status === 'awaiting_approval' && run.approval_id
  const issue = !active(run) && !success
  const Icon = success ? BadgeCheck : needsReview ? ShieldCheck : issue ? ShieldX : Hourglass
  const title = needsReview
    ? tr('Awaiting approval')
    : success
      ? run.sandbox
        ? tr('Sandbox retest complete')
        : tr('Execution verified')
      : run.error === 'refund.declined'
        ? tr('Merchant confirmed no refund')
        : run.status === 'needs_reconciliation'
          ? tr('Awaiting receipt check')
          : issue
            ? tr('Execution stopped')
            : tr('Executing')
  const threshold = limitsFor(pending?.evidence.policy ?? board.policy, run.intent.agent).auto
  const description = needsReview
    ? run.decision?.rule === 'evidence.changed'
      ? tr('The approval evidence changed. Check it again.')
      : tr('Cumulative refunds exceed the automatic limit of ') + money(threshold, true) + tr('. ')
    : success
      ? run.sandbox
        ? tr('Retest passed. The original ledger is unchanged.')
        : run.intent.tool === 'orders.lookup'
          ? tr('Order and payment details were read safely.')
          : tr('The receipt matches the requested order, amount and version.')
      : issue
        ? explain(run.error)
        : tr('Checking business state and permissions.')
  return (
    <aside
      className={'inspector ' + (needsReview ? 'waiting' : success ? 'success' : issue ? 'issue' : 'working')}
    >
      <div className="decision-source">
        <span>{tr('Decision')}</span>
        <code title={run.intent.tool}>{run.intent.tool}</code>
      </div>
      <div className="inspector-heading">
        <span
          className={'icon-tile ' + (needsReview ? 'amber' : success ? 'green' : issue ? 'red' : 'violet')}
        >
          <Icon size={21} />
        </span>
        <h3>{title}</h3>
      </div>
      <p>{description}</p>
      <div className="inspector-data">
        {run.intent.tool === 'payments.refund' && (
          <div className="big-money">
            <span>{success && !run.sandbox ? tr('Already refunded') : tr('Refund requested')}</span>
            <strong>{money(run.intent.amount_cents)}</strong>
          </div>
        )}
        {needsReview && pending && (
          <RefundThreshold
            limit={threshold}
            requested={pending.evidence.intent.amount_cents}
            prior={pending.evidence.snapshot.refunded_cents}
          />
        )}
        <Fields
          rows={[
            [tr('Order ID'), <code className="inspector-order">{run.intent.order_id}</code>],
            [tr('Agent'), agentLabel(run.intent.agent)],
            ...(run.simulation
              ? [
                  [
                    success ? tr('Refundable balance') : tr('Projected refundable balance'),
                    money(run.simulation.after_cents, true),
                  ] as [string, string],
                ]
              : []),
            ...(run.decision ? [[tr('Policy version'), 'v' + run.decision.version] as [string, string]] : []),
          ]}
        />
      </div>
      <div className="inspector-bottom">
        {needsReview ? (
          <DialogTrigger className="btn primary full" open={() => review(run.approval_id!)}>
            {canReview(me.role) ? tr('Review action') : tr('Review evidence')}
            <ArrowRight size={16} />
          </DialogTrigger>
        ) : (
          <a className="btn full" href={'#runs/' + run.id}>
            {tr('View run')}
            <ChevronRight size={16} />
          </a>
        )}
      </div>
    </aside>
  )
}
