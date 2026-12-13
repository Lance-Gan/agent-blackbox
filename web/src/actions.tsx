import { useMemo, useState } from 'react'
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
import { refresh, request, useApi, useRun } from './api'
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
      notify('已定位原退款任务 · ' + shortId(original.id))
    })
  }
  const release = useApi<ReleaseStatus>('/v1/model-release', Boolean(me.remote_model) && !sandbox, 15000)
  const remoteReady = Boolean(
    release.data?.allowed && !release.error && release.data.model === me.remote_model,
  )
  const [key] = useState(() => crypto.randomUUID())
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
        ? await request<Run>('/v1/demo/start', 'POST', undefined, key)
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
                reason: reason.trim() || tools[tool],
              },
              sandbox,
              model,
            },
            key,
          )
      close()
      select(result.id)
      notify('任务已提交 · ' + shortId(result.id))
      void refresh()
    })
  }
  return (
    <Modal
      title="新建任务"
      onClose={close}
      subtitle={me.mode === 'demo' ? '使用本地演示账本，无真实资金流动。' : '任务将以当前登录身份提交。'}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div className="modal-content">
          <div className="segmented task-mode" role="group" aria-label="任务类型">
            <button type="button" aria-pressed="true">
              订单与退款
            </button>
            <button type="button" aria-pressed="false" onClick={() => launch()}>
              多步 Agent 会话
            </button>
          </div>
          {me.mode === 'demo' && (
            <button type="button" disabled={busy} className="sample-task" onClick={() => submit(true)}>
              <span className="icon-tile violet">
                <Play size={17} />
              </span>
              <span>
                <b>运行 ¥5,000 退款演示</b>
                <small>自动创建独立样例订单，体验完整审批流程</small>
              </span>
              <ChevronRight size={17} />
            </button>
          )}
          <div className="form-row">
            <label>
              调用工具
              <select value={tool} onChange={(e) => setTool(e.target.value as Tool)}>
                {Object.entries(tools).map(([t, name]) => (
                  <option key={t} value={t}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              执行 Agent
              <select value={agent} onChange={(e) => setAgent(e.target.value)}>
                {board.policy.allowed_agents.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="form-row">
            <label>
              订单编号
              <input
                list="available-orders"
                value={order}
                pattern="[A-Za-z0-9][A-Za-z0-9_.\-]{0,63}"
                required
                maxLength={64}
                placeholder="输入订单编号"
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
                退款金额 · CNY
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
              订单 v{snapshot.version} ·{' '}
              {snapshot.state === 'paid'
                ? '可退余额 ' + money(snapshot.paid_cents - snapshot.refunded_cents)
                : '已冻结或关闭'}
            </small>
          )}
          {liveRefund && (
            <div className="reference-field">
              <label>
                退款业务号 · {requiresReference ? '必填' : '选填'}
                <input
                  aria-label="退款业务号"
                  placeholder="上游退款单号，如 RET-2026-008"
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
                查询原任务
              </button>
              <small>
                {reference && !referenceValid
                  ? '使用字母或数字开头，只能包含字母、数字、点、短横线和下划线。'
                  : '同一笔退款在工作区内复用同一业务号，换人处理时也能防止重复提交。'}
              </small>
            </div>
          )}
          <label>
            任务说明
            <textarea
              placeholder={
                '例如，' +
                (tool === 'payments.refund' ? '商品已退回，请原路退款。' : '请核对订单和支付状态。')
              }
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={300}
              rows={2}
            />
          </label>
          <div className="form-row">
            <label>
              规划器
              <select value={model} onChange={(e) => setModel(e.target.value)}>
                <option value="local-v2">TF-IDF · v2（本地）</option>
                {me.remote_model && !sandbox && (
                  <option value="remote" disabled={!remoteReady}>
                    {me.remote_model}（远程）
                  </option>
                )}
              </select>
            </label>
            <label>
              执行环境
              <select
                value={sandbox ? 'sandbox' : 'active'}
                onChange={(e) => {
                  setSandbox(e.target.value === 'sandbox')
                  setModel('local-v2')
                }}
              >
                <option value="active">{me.target === 'ledger' ? '本地账本' : '外部业务系统'}</option>
                {me.target === 'ledger' && <option value="sandbox">隔离沙箱</option>}
              </select>
            </label>
          </div>
          {me.remote_model && !sandbox && !remoteReady && (
            <Callout tone={release.isPending ? 'soft' : 'warn'}>
              {release.isPending
                ? '正在核对远程模型状态'
                : release.error || !release.data?.reason
                  ? '无法确认远程模型状态，请刷新后重试。'
                  : '远程模型暂停使用 · ' + explain(release.data.reason)}
            </Callout>
          )}
          {model === 'remote' && remoteReady && (
            <Callout tone="warn">远程模型将收到订单快照、任务说明和金额，可能产生调用费用。</Callout>
          )}
          <BudgetHint
            agent={agent}
            amount={value}
            enabled={Boolean(
              board.policy.refund_budget && tool === 'payments.refund' && !sandbox && valid && !denied,
            )}
          >
            {!valid ? (
              <Callout tone="danger">请输入有效的正数金额，最多两位小数。</Callout>
            ) : (
              <Callout tone={denied ? 'danger' : risk ? 'warn' : 'soft'}>
                {limits.readOnly && tool === 'payments.refund'
                  ? '此 Agent 仅可查询订单。退款请求会在读取业务数据前被拦截。'
                  : denied
                    ? '预计被策略拦截，提交后可查看具体原因。'
                    : sandbox
                      ? '只执行模拟，业务账本不会被修改。'
                      : risk
                        ? '预计触发人工审批，最终以实时策略和订单状态为准。'
                        : '提交后将由工具网关检查当前权限与订单。'}
              </Callout>
            )}
          </BudgetHint>
          {error != null && <ErrorNote error={error} />}
        </div>
        <footer className="modal-actions">
          <button type="button" className="btn" onClick={close}>
            取消
          </button>
          <button
            className="btn primary"
            disabled={
              busy || !valid || referenceMissing || !order.trim() || (model === 'remote' && !remoteReady)
            }
          >
            <Play size={15} />
            {busy ? '正在提交' : '提交任务'}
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
        <small>执行前可退</small>
        <b>{money(simulation.before_cents, true)}</b>
      </span>
      <ArrowRight size={17} />
      <span>
        <small>执行后可退</small>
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
      notify(decision === 'approve' ? '审批通过，执行前将重新校验订单与权限。' : '已拒绝本次操作。')
      void refresh()
    })
  }
  return (
    <Modal title={enabled ? '审核退款操作' : '查看审批依据'} onClose={close} subtitle={shortId(id)}>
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
              <span>
                <small>拟退款金额</small>
                <strong>{money(evidence.intent.amount_cents)}</strong>
              </span>
              <ApprovalState state={data.state} />
            </div>
            <Fields
              rows={[
                ['订单编号', evidence.intent.order_id + ' · v' + evidence.snapshot.version],
                ['提交人', evidence.submitter],
                ...(evidence.refund_reference_hash
                  ? [
                      [
                        '退款业务号摘要',
                        <span title={evidence.refund_reference_hash}>
                          {evidence.refund_reference_hash.slice(0, 12)}…{' '}
                          <CopyButton value={evidence.refund_reference_hash} />
                        </span>,
                      ] as [string, React.ReactNode],
                    ]
                  : []),
                ['执行目标', evidence.target === 'ledger' ? '本地账本' : evidence.target],
                ['申请理由', evidence.intent.reason],
                ['自动额度', money(limitsFor(evidence.policy, evidence.intent.agent).auto, true) + ' / 订单'],
                ['已退金额', money(evidence.snapshot.refunded_cents, true)],
                ['策略版本', 'v' + evidence.decision.version + ' · ' + explain(evidence.decision.rule)],
              ]}
            />
            <Balance simulation={evidence.simulation} />
            {board.policy.refund_budget && (
              <BudgetHint agent={evidence.intent.agent} amount={evidence.intent.amount_cents} />
            )}
            <div className="fingerprint">
              <span>
                <Clock size={13} />
                {clock(data.expires_at, true)} 过期
              </span>
              <span title={data.fingerprint}>
                SHA-256 {data.fingerprint.slice(0, 10)}…<CopyButton value={data.fingerprint} />
              </span>
            </div>
            {board.revision !== evidence.decision.version && (
              <Callout tone="warn">当前策略已更新，原审批无法直接授权执行。</Callout>
            )}
            {!enabled ? (
              <Callout tone="warn">
                {data.state !== 'pending'
                  ? '此操作已有决定或已失效。'
                  : me.subject === evidence.submitter
                    ? '提交人不能审批自己的任务，请由其他审核人处理。'
                    : '当前权限或工作区状态不允许审批。'}
              </Callout>
            ) : (
              <label>
                审批意见（选填）
                <textarea
                  rows={2}
                  maxLength={300}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="补充你的审核依据"
                />
              </label>
            )}
            {error != null && <ErrorNote error={error} />}
          </div>
          <footer className="modal-actions">
            <button className="btn" onClick={close}>
              返回
            </button>
            {enabled && (
              <>
                <span className="spacer" />
                <button className="btn destructive" disabled={busy} onClick={() => submit('reject')}>
                  <X size={15} />
                  拒绝
                </button>
                <button className="btn primary" disabled={busy} onClick={() => submit('approve')}>
                  <ShieldCheck size={16} />
                  批准并继续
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
      notify('已创建独立沙箱任务')
      void refresh()
    })
  }
  return (
    <Modal title="沙箱复测" onClose={close} subtitle={'基于 ' + shortId(id) + ' 的原始输入和订单快照'}>
      <div className="modal-content">
        {run.error ? (
          <ErrorNote error={run.error} />
        ) : !run.data ? (
          <Loading />
        ) : (
          <Fields
            rows={[
              ['来源订单', run.data.intent.order_id],
              ['订单快照', 'v' + snapshot.version + ' · 事件 #' + ref.sequence],
              ['当时可退', money(snapshot.paid_cents - snapshot.refunded_cents)],
              ['执行工具', run.data.intent.tool],
              ['金额', money(run.data.intent.amount_cents)],
              ['规划器', '本地 TF-IDF · v2'],
            ]}
          />
        )}
        <label>
          故障注入
          <select value={fault} onChange={(e) => setFault(e.target.value as Fault)}>
            {Object.entries(faults).map(([key, name]) => (
              <option value={key} key={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <Callout>
          复测使用当前策略与独立副本，不调用外部服务，不写入原账本。模型输出可能与历史记录不同。
        </Callout>
        {error != null && <ErrorNote error={error} />}
      </div>
      <footer className="modal-actions">
        <button className="btn" onClick={close}>
          取消
        </button>
        <button className="btn primary" disabled={busy || !run.data || !!run.error} onClick={replay}>
          {busy ? <Check size={16} /> : <FlaskConical size={16} />}开始复测
        </button>
      </footer>
    </Modal>
  )
}
