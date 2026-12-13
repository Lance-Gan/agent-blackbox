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
import { Callout, ErrorNote, Fields, Modal, useAction, useWorkspace } from './ui'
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
      notify(reconcile ? '已请求核对，系统不会重复写入。' : '任务已取消。')
      void refresh()
    })
  }
  return (
    <div className="button-row">
      {point && canSubmit(me.role) && (
        <button className="btn compact" onClick={() => replay(run.id, point)}>
          <FlaskConical size={15} />
          沙箱复测
        </button>
      )}
      {(cancel || reconcile) && (
        <button
          className={'btn compact ' + (cancel ? 'destructive' : 'primary')}
          onClick={() => setConfirm(true)}
        >
          {cancel ? '取消任务' : '重新核对'}
        </button>
      )}
      {confirm && (
        <Modal onClose={() => setConfirm(false)} title={cancel ? '取消当前任务？' : '重新查询外部回执？'}>
          <div className="modal-content">
            <Callout tone="warn">
              {cancel
                ? '取消后系统将终止未执行的步骤，不再继续此任务。'
                : '仅查询原操作的回执，不会重复提交退款。'}
            </Callout>
            {error != null && <ErrorNote error={error} />}
          </div>
          <footer className="modal-actions">
            <button className="btn" onClick={() => setConfirm(false)}>
              返回
            </button>
            <button className="btn primary" disabled={busy} onClick={operate}>
              确认{cancel ? '取消' : '核对'}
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
    ? '等待人工审批'
    : success
      ? run.sandbox
        ? '沙箱复测完成'
        : '执行已核验'
      : run.error === 'refund.declined'
        ? '商户确认未退款'
        : run.status === 'needs_reconciliation'
          ? '等待核对回执'
          : issue
            ? '任务已停止'
            : '正在执行'
  const threshold = limitsFor(pending?.evidence.policy ?? board.policy, run.intent.agent).auto
  const projected = run.intent.amount_cents + (run.snapshot?.refunded_cents ?? 0)
  const description = needsReview
    ? run.decision?.rule === 'evidence.changed'
      ? '审批依据已变更，请重新核对。'
      : '累计退款超出自动额度 ' + money(threshold, true) + '。'
    : success
      ? run.sandbox
        ? '复测已通过，原账本未发生变动。'
        : run.intent.tool === 'orders.lookup'
          ? '已安全读取订单与支付信息。'
          : '回执与申请的订单、金额及版本一致。'
      : issue
        ? explain(run.error)
        : '正在检查业务状态与执行权限。'
  return (
    <aside
      className={'inspector ' + (needsReview ? 'waiting' : success ? 'success' : issue ? 'issue' : 'working')}
    >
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
            <span>{success && !run.sandbox ? '已退款金额' : '申请退款金额'}</span>
            <strong>{money(run.intent.amount_cents)}</strong>
          </div>
        )}
        {needsReview && pending && projected > threshold && (
          <div className="threshold">
            <div aria-hidden>
              <i style={{ width: (threshold / projected) * 100 + '%' }} />
            </div>
            <small>
              <span>自动额度 {money(threshold, true)}</span>
              <span>超出 {money(projected - threshold, true)}</span>
            </small>
          </div>
        )}
        <Fields
          rows={[
            ['订单编号', <code>{run.intent.order_id}</code>],
            ['执行主体', agentLabel(run.intent.agent)],
            ...(run.simulation
              ? [
                  [success ? '剩余可退' : '预计剩余可退', money(run.simulation.after_cents, true)] as [
                    string,
                    string,
                  ],
                ]
              : []),
            ...(run.decision ? [['策略版本', 'v' + run.decision.version] as [string, string]] : []),
          ]}
        />
      </div>
      <div className="inspector-bottom">
        {needsReview ? (
          <button className="btn primary full" onClick={() => review(run.approval_id!)}>
            {canReview(me.role) ? '审核操作' : '查看审批依据'}
            <ArrowRight size={16} />
          </button>
        ) : (
          <a className="btn full" href={'#runs/' + run.id}>
            查看运行详情
            <ChevronRight size={16} />
          </a>
        )}
      </div>
    </aside>
  )
}
