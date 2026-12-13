import { tr, phrase } from './i18n'
import { useMemo, useState, useRef } from 'react'
import {
  ArrowRight,
  Check,
  ChevronRight,
  Clock,
  FlaskConical,
  Play,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react'
import { BudgetHint } from './Budgets'
import { demoKey, startDemo, refresh, request, useApi, useRun } from './api'
import { canReview, cents, clock, explain, faults, limitsFor, money, shortId, tools } from './format'
import {
  ApprovalState,
  Callout,
  CopyButton,
  ErrorNote,
  Fields,
  Loading,
  Modal,
  useAction,
  useWorkspace,
} from './ui'
import type { Approval, Fault, Observation, Order, ReleaseStatus, Run, Simulation, Tool } from './types'

export function CreateTask({ close }: { close: () => void }) {
  const { board, me, select, notify, launch } = useWorkspace()
  const { act, busy, error } = useAction()
  const orders = useApi<Order[]>('/v1/orders', me.target === 'ledger')
  const [tool, setTool] = useState<Tool>('payments.refund')
  const [order, setOrder] = useState(me.mode === 'demo' ? 'ORD-7829' : '')
  const [amount, setAmount] = useState('5000')
  const [agent, setAgent] = useState(board.policy.allowed_agents[0])
  const [model, setModel] = useState('local-v2')
  const [reason, setReason] = useState('')
  const [sandbox, setSandbox] = useState(false)
  const [reference, setReference] = useState('')
  const liveRefund = tool === 'payments.refund' && !sandbox
  const requiresReference = liveRefund && !!board.policy.require_refund_reference
  const referenceValid = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(reference)
  const referenceMissing = liveRefund && (reference ? !referenceValid : requiresReference)
  function resolveReference() {
    void act(async () => {
      const original = await request<Run>('/v1/refunds/resolve', 'POST', { refund_reference: reference })
      close()
      select(original.id)
      notify(tr('Found original refund · ') + shortId(original.id))
    })
  }
  const release = useApi<ReleaseStatus>('/v1/model-release', Boolean(me.remote_model) && !sandbox, 15000)
  const remoteReady = Boolean(
    release.data?.allowed && !release.error && release.data.model === me.remote_model,
  )
  const [key] = useState(() => crypto.randomUUID())
  const sampleKey = useRef<string | null>(null)
  const value = tool === 'payments.refund' ? cents(amount) : 0
  const snapshot = orders.data?.find((item) => item.order_id === order)
  const total = value + (snapshot?.refunded_cents ?? 0)
  const limits = limitsFor(board.policy, agent)
  const denied =
    tool === 'data.export' ||
    tool === 'records.delete' ||
    (tool === 'payments.refund' && (limits.readOnly || total > limits.hard)) ||
    Boolean(
      snapshot && tool === 'payments.refund' && (snapshot.state !== 'paid' || total > snapshot.paid_cents),
    )
  const risk = tool === 'payments.refund' && total > limits.auto
  const valid = Number.isInteger(value) && (tool !== 'payments.refund' || value > 0) && value <= 1_000_000_000
  function submit(sample = false) {
    if (model === 'remote' && !remoteReady) return
    void act(async () => {
      const result = sample
        ? await startDemo((sampleKey.current ??= demoKey()))
        : await request<Run>(
            '/v1/runs',
            'POST',
            {
              refund_reference: liveRefund && reference ? reference : undefined,
              intent: {
                tool,
                agent,
                order_id: order,
                amount_cents: value,
                reason: reason.trim() || tools()[tool],
              },
              sandbox,
              model,
            },
            key,
          )
      close()
      select(result.id)
      notify(tr('Run submitted · ') + shortId(result.id))
      void refresh()
    })
  }
  return (
    <Modal
      title={tr('New run')}
      onClose={close}
      subtitle={
        me.mode === 'demo'
          ? tr('Local demo ledger. No money moves.')
          : tr('This run will use your current identity.')
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div className="modal-content">
          <div className="segmented task-mode" role="group" aria-label={tr('Task type')}>
            <button type="button" aria-pressed="true">
              {tr('Orders & refunds')}
            </button>
            <button type="button" aria-pressed="false" onClick={() => launch()}>
              {tr('Multistep agent session')}
            </button>
          </div>
          {me.mode === 'demo' && (
            <button type="button" disabled={busy} className="sample-task" onClick={() => submit(true)}>
              <span className="icon-tile violet">
                <Play size={17} />
              </span>
              <span>
                <b>{tr('Try a ¥5,000 refund')}</b>
                <small>{tr('Create an isolated demo order and follow the approval process')}</small>
              </span>
              <ChevronRight size={17} />
            </button>
          )}
          <div className="form-row">
            <label>
              {tr('Tool')}
              <select value={tool} onChange={(e) => setTool(e.target.value as Tool)}>
                {Object.entries(tools()).map(([t, name]) => (
                  <option key={t} value={t}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {tr('Acting agent')}
              <select value={agent} onChange={(e) => setAgent(e.target.value)}>
                {board.policy.allowed_agents.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="form-row">
            <label>
              {tr('Order ID')}
              <input
                list="available-orders"
                value={order}
                pattern="[A-Za-z0-9][A-Za-z0-9_.\-]{0,63}"
                required
                maxLength={64}
                placeholder={tr('Enter order ID')}
                onChange={(e) => setOrder(e.target.value)}
              />
              <datalist id="available-orders">
                {orders.data?.map((row) => (
                  <option key={row.order_id} value={row.order_id}>
                    {money(row.paid_cents - row.refunded_cents, true)}
                  </option>
                ))}
              </datalist>
            </label>
            {tool === 'payments.refund' && (
              <label>
                {tr('Refund amount · CNY')}
                <input
                  placeholder="0.00"
                  required
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
              </label>
            )}
          </div>
          {snapshot && (
            <small className="context-hint">
              {tr('Order v')}
              {snapshot.version} ·{' '}
              {snapshot.state === 'paid'
                ? tr('Refundable ') + money(snapshot.paid_cents - snapshot.refunded_cents)
                : tr('Frozen or closed')}
            </small>
          )}
          {liveRefund && (
            <div className="reference-field">
              <label>
                {tr('Refund reference · ')}
                {requiresReference ? tr('Required') : tr('Optional')}
                <input
                  aria-label={tr('Refund reference')}
                  placeholder={tr('Upstream reference, e.g. RET-2026-008')}
                  maxLength={64}
                  required={requiresReference}
                  value={reference}
                  onChange={(event) => setReference(event.target.value)}
                  autoComplete="off"
                  readOnly={busy}
                />
              </label>
              <button
                type="button"
                className="btn"
                disabled={busy || !referenceValid}
                onClick={resolveReference}
              >
                {tr('Find original run')}
              </button>
              <small>
                {reference && !referenceValid
                  ? tr(
                      'Start with a letter or number. Use only letters, numbers, dots, hyphens and underscores.',
                    )
                  : tr(
                      'Reuse one reference per refund in this workspace to prevent duplicates when the operator changes.',
                    )}
              </small>
            </div>
          )}
          <label>
            {tr('Task description')}
            <textarea
              placeholder={
                tr('For example, ') +
                (tool === 'payments.refund'
                  ? tr('The item was returned. Refund the original payment.')
                  : tr('Check the order and payment status.'))
              }
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={300}
              rows={2}
            />
          </label>
          <div className="form-row">
            <label>
              {tr('Planner')}
              <select value={model} onChange={(e) => setModel(e.target.value)}>
                <option value="local-v2">{tr('TF-IDF · v2 (local)')}</option>
                {me.remote_model && !sandbox && (
                  <option value="remote" disabled={!remoteReady}>
                    {me.remote_model}
                    {tr(' (remote)')}
                  </option>
                )}
              </select>
            </label>
            <label>
              {tr('Run environment')}
              <select
                value={sandbox ? 'sandbox' : 'active'}
                onChange={(e) => {
                  setSandbox(e.target.value === 'sandbox')
                  setModel('local-v2')
                }}
              >
                <option value="active">
                  {me.target === 'ledger' ? tr('Local demo ledger') : tr('External system')}
                </option>
                {me.target === 'ledger' && <option value="sandbox">{tr('Isolated sandbox')}</option>}
              </select>
            </label>
          </div>
          {me.remote_model && !sandbox && !remoteReady && (
            <Callout tone={release.isPending ? 'soft' : 'warn'}>
              {release.isPending
                ? tr('Checking remote model status')
                : release.error || !release.data?.reason
                  ? tr('Cannot confirm remote model status. Refresh and retry.')
                  : tr('Remote model paused · ') + explain(release.data.reason)}
            </Callout>
          )}
          {model === 'remote' && remoteReady && (
            <Callout tone="warn">
              {tr(
                'The remote model receives the order snapshot, task description and amount. Charges may apply.',
              )}
            </Callout>
          )}
          <BudgetHint
            agent={agent}
            amount={value}
            enabled={Boolean(
              board.policy.refund_budget && tool === 'payments.refund' && !sandbox && valid && !denied,
            )}
          >
            {!valid ? (
              <Callout tone="danger">{tr('Enter a positive amount with up to two decimal places.')}</Callout>
            ) : (
              <Callout tone={denied ? 'danger' : risk ? 'warn' : 'soft'}>
                {limits.readOnly && tool === 'payments.refund'
                  ? tr('This agent can only read orders. Refunds are blocked before accessing business data.')
                  : denied
                    ? tr('Likely policy block. Submit to inspect the decision.')
                    : sandbox
                      ? tr('Simulation only. The business ledger will stay unchanged.')
                      : risk
                        ? tr('Expect a review. The live policy and order state determine the decision.')
                        : tr(
                            'The tool gateway will check current permissions and the order after submission.',
                          )}
              </Callout>
            )}
          </BudgetHint>
          {error != null && <ErrorNote error={error} />}
        </div>
        <footer className="modal-actions">
          <button type="button" className="btn" onClick={close}>
            {tr('Cancel')}
          </button>
          <button
            className="btn primary"
            disabled={
              busy || !valid || referenceMissing || !order.trim() || (model === 'remote' && !remoteReady)
            }
          >
            <Play size={15} />
            {busy ? tr('Submitting') : tr('Submit run')}
          </button>
        </footer>
      </form>
    </Modal>
  )
}

export function Balance({ simulation }: { simulation: Simulation }) {
  return (
    <div className="balance">
      <span>
        <small>{tr('Refundable before')}</small>
        <b>{money(simulation.before_cents, true)}</b>
      </span>
      <ArrowRight size={17} />
      <span>
        <small>{tr('Refundable after')}</small>
        <b>{money(simulation.after_cents, true)}</b>
      </span>
    </div>
  )
}

export function ReviewDialog({ id, close }: { id: string; close: () => void }) {
  const { me, notify, board } = useWorkspace()
  const approval = useApi<Approval>('/v1/approvals/' + id)
  const [comment, setComment] = useState('')
  const { act, busy, error } = useAction()
  const data = approval.data,
    evidence = data?.evidence
  const enabled = Boolean(
    data &&
    data.state === 'pending' &&
    canReview(me.role) &&
    evidence?.submitter !== me.subject &&
    !board.policy.suspended,
  )
  function submit(decision: 'approve' | 'reject') {
    if (!data || !enabled) return
    void act(async () => {
      await request('/v1/approvals/' + id + '/decision', 'POST', {
        decision,
        fingerprint: data.fingerprint,
        comment,
      })
      close()
      notify(
        decision === 'approve'
          ? tr('Approved. The runtime will check the order and permissions again before writing.')
          : tr('Action rejected.'),
      )
      void refresh()
    })
  }
  return (
    <Modal
      title={enabled ? tr('Review refund') : tr('Review evidence')}
      onClose={close}
      subtitle={shortId(id)}
    >
      {approval.error ? (
        <div className="modal-content">
          <ErrorNote error={approval.error} />
        </div>
      ) : !data || !evidence ? (
        <Loading />
      ) : (
        <>
          <div className="modal-content">
            <div className="review-amount">
              <span className="icon-tile amber">
                <ShieldAlert size={20} />
              </span>
              <span className="review-total">
                <small>{tr('Proposed refund')}</small>
                <strong>{money(evidence.intent.amount_cents)}</strong>
              </span>
              <ApprovalState state={data.state} />
            </div>
            <Fields
              rows={[
                [tr('Order ID'), evidence.intent.order_id + ' · v' + evidence.snapshot.version],
                [tr('Requester'), evidence.submitter],
                ...(evidence.refund_reference_hash
                  ? [
                      [
                        tr('Refund reference digest'),
                        <span title={evidence.refund_reference_hash}>
                          {evidence.refund_reference_hash.slice(0, 12)}…{' '}
                          <CopyButton value={evidence.refund_reference_hash} />
                        </span>,
                      ] as [string, React.ReactNode],
                    ]
                  : []),
                [
                  tr('Execution target'),
                  evidence.target === 'ledger' ? tr('Local demo ledger') : evidence.target,
                ],
                [tr('Reason for request'), evidence.intent.reason],
                [
                  tr('Auto limit'),
                  money(limitsFor(evidence.policy, evidence.intent.agent).auto, true) + tr(' / order'),
                ],
                [tr('Refunded'), money(evidence.snapshot.refunded_cents, true)],
                [
                  tr('Policy version'),
                  'v' + evidence.decision.version + ' · ' + explain(evidence.decision.rule),
                ],
              ]}
            />
            <Balance simulation={evidence.simulation} />
            {board.policy.refund_budget && (
              <BudgetHint agent={evidence.intent.agent} amount={evidence.intent.amount_cents} />
            )}
            <div className="fingerprint">
              <span>
                <Clock size={13} />
                {phrase('Expires at {0}', clock(data.expires_at, true))}
              </span>
              <span title={data.fingerprint}>
                SHA-256 {data.fingerprint.slice(0, 10)}…<CopyButton value={data.fingerprint} />
              </span>
            </div>
            {board.revision !== evidence.decision.version && (
              <Callout tone="warn">
                {tr('Policy changed. The previous approval cannot authorize execution.')}
              </Callout>
            )}
            {!enabled ? (
              <Callout tone="warn">
                {data.state !== 'pending'
                  ? tr('This request was decided or is no longer valid.')
                  : me.subject === evidence.submitter
                    ? tr('Ask another reviewer. Submitters cannot approve their own tasks.')
                    : tr('Your permissions or the workspace state prevent review.')}
              </Callout>
            ) : (
              <label>
                {tr('Reviewer note (optional)')}
                <textarea
                  rows={2}
                  maxLength={300}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder={tr('Record your reason for this decision')}
                />
              </label>
            )}
            {error != null && <ErrorNote error={error} />}
          </div>
          <footer className="modal-actions review-actions">
            <button className="btn" onClick={close}>
              {tr('Back')}
            </button>
            {enabled && (
              <>
                <span className="spacer" />
                <button className="btn destructive" disabled={busy} onClick={() => submit('reject')}>
                  <X size={15} />
                  {tr('Deny')}
                </button>
                <button className="btn primary" disabled={busy} onClick={() => submit('approve')}>
                  <ShieldCheck size={16} />
                  {tr('Approve & resume')}
                </button>
              </>
            )}
          </footer>
        </>
      )}
    </Modal>
  )
}

export function ReplayDialog({ id, point, close }: { id: string; point: Observation; close: () => void }) {
  const { snapshot, ref } = point
  const { select, notify } = useWorkspace()
  const run = useRun(id)
  const [fault, setFault] = useState<Fault>('none')
  const { act, busy, error } = useAction()
  const key = useMemo(() => crypto.randomUUID(), [id, fault, ref.hash])
  function replay() {
    void act(async () => {
      const result = await request<Run>(
        '/v1/runs/' + id + '/replay',
        'POST',
        { fault, snapshot_event: ref },
        key,
      )
      close()
      select(result.id)
      notify(tr('Isolated sandbox run created'))
      void refresh()
    })
  }
  return (
    <Modal
      title={tr('Sandbox retest')}
      onClose={close}
      subtitle={tr('Using ') + shortId(id) + tr(' and its recorded inputs and order snapshot')}
    >
      <div className="modal-content">
        {run.error ? (
          <ErrorNote error={run.error} />
        ) : !run.data ? (
          <Loading />
        ) : (
          <Fields
            rows={[
              [tr('Source order'), run.data.intent.order_id],
              [tr('Order snapshot'), 'v' + snapshot.version + tr(' · Event #') + ref.sequence],
              [tr('Refundable then'), money(snapshot.paid_cents - snapshot.refunded_cents)],
              [tr('Execution tool'), run.data.intent.tool],
              [tr('Amount'), money(run.data.intent.amount_cents)],
              [tr('Planner'), tr('Local TF-IDF · v2')],
            ]}
          />
        )}
        <label>
          {tr('Fault injection')}
          <select value={fault} onChange={(e) => setFault(e.target.value as Fault)}>
            {Object.entries(faults()).map(([key, name]) => (
              <option value={key} key={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <Callout>
          {tr(
            'The retest uses the current policy and a separate copy. It never calls external services or writes to the original ledger. Model outputs may vary.',
          )}
        </Callout>
        {error != null && <ErrorNote error={error} />}
      </div>
      <footer className="modal-actions">
        <button className="btn" onClick={close}>
          {tr('Cancel')}
        </button>
        <button className="btn primary" disabled={busy || !run.data || !!run.error} onClick={replay}>
          {busy ? <Check size={16} /> : <FlaskConical size={16} />}
          {tr('Start retest')}
        </button>
      </footer>
    </Modal>
  )
}
