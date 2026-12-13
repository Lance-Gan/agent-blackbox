import { useEffect, useState } from 'react'
import {
  ArrowRight,
  BadgeCheck,
  Bot,
  Box,
  Check,
  ChevronRight,
  Clock3,
  CreditCard,
  Database,
  FileCheck2,
  FlaskConical,
  History,
  Hourglass,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  ShieldX,
  SkipBack,
  SkipForward,
  UserRoundCheck,
  X,
  type LucideIcon,
} from 'lucide-react'
import { Balance } from './actions'
import {
  active,
  agentLabel,
  canReview,
  canSubmit,
  clock,
  duration,
  events as labels,
  explain,
  limitsFor,
  money,
  shortId,
} from './format'
import { refresh, request } from './api'
import { Callout, ErrorNote, Fields, Json, Modal, StatusPill, useAction, useWorkspace } from './ui'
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

type NodeState = 'done' | 'running' | 'waiting' | 'off' | 'blocked' | 'skip'
type GraphNode = {
  key: string
  label: string
  sub: string
  icon: LucideIcon
  x: number
  y: number
  state: NodeState
  kinds: string[]
  description: string
}

function graphNodes(run: Run): GraphNode[] {
  const { snapshot, decision, simulation, status, step } = run
  const read = run.intent.tool === 'orders.lookup'
  const preflightBlocked = status === 'blocked' && !snapshot
  const gated = decision?.verdict === 'approval' && !run.sandbox
  function state(done: unknown, stages: Step[]): NodeState {
    if (done) return 'done'
    if (!stages.includes(step)) return 'off'
    if (status === 'awaiting_approval') return 'waiting'
    return active(run) ? 'running' : 'blocked'
  }
  const nodes: GraphNode[] = [
    {
      key: 'agent',
      label: agentLabel(run.intent.agent),
      sub: run.proposal ? '提议已生成' : preflightBlocked ? '已提交' : run.model,
      icon: Bot,
      x: 10,
      y: 43,
      state: state(preflightBlocked || run.proposal, ['observe', 'plan']),
      kinds: ['run.queued', 'plan.created'],
      description: '收到结构化任务后读取业务数据，再根据工单语义提出工具调用。',
    },
    {
      key: 'order',
      label: '订单查询',
      sub: snapshot
        ? 'v' + snapshot.version + ' · ' + { paid: '已支付', frozen: '冻结', closed: '关闭' }[snapshot.state]
        : preflightBlocked
          ? '未读取'
          : '读取订单',
      icon: Database,
      x: 29.5,
      y: 19,
      state: preflightBlocked ? 'off' : state(snapshot, ['observe']),
      kinds: ['order.read', 'step.retry'],
      description: '从业务快照读取订单状态与版本。支付记录使用同一份快照。',
    },
    {
      key: 'payment',
      label: '支付记录',
      sub: snapshot ? money(snapshot.paid_cents, true) : preflightBlocked ? '未读取' : '核对金额',
      icon: CreditCard,
      x: 29.5,
      y: 68.5,
      state: preflightBlocked ? 'off' : state(snapshot, ['observe']),
      kinds: ['order.read'],
      description: '核对实付金额和累计已退款金额，计算订单的剩余可退余额。',
    },
    {
      key: 'policy',
      label: '策略引擎',
      sub: status === 'blocked' ? '拒绝调用' : decision ? '策略 v' + decision.version : '校验权限',
      icon: ShieldCheck,
      x: 49.5,
      y: 43,
      state: status === 'blocked' ? 'blocked' : state(decision, ['policy']),
      kinds: ['policy.checked', 'policy.changed', 'policy.blocked', 'evidence.changed'],
      description: '核对 Agent 身份、工具授权、提议范围、订单状态和累计额度。',
    },
    {
      key: 'simulation',
      label: '隔离模拟',
      sub: simulation ? '0 次业务写入' : '预演影响',
      icon: Box,
      x: 69.5,
      y: 19,
      state: read ? 'skip' : state(simulation, ['simulate']),
      kinds: ['simulation.completed'],
      description: '纯函数计算执行前后余额，模拟过程不持有业务连接。',
    },
    {
      key: 'approval',
      label: '人工审批',
      sub:
        status === 'awaiting_approval'
          ? '等待处理'
          : run.approval_id && (step === 'execute' || step === 'verify' || step === 'done')
            ? '审批通过'
            : decision && !gated
              ? '无需审批'
              : '人工复核',
      icon: UserRoundCheck,
      x: 69.5,
      y: 68.5,
      state: ['rejected', 'expired'].includes(status)
        ? 'blocked'
        : decision && !gated
          ? 'skip'
          : state(run.approval_id && ['execute', 'verify', 'done'].includes(step), ['approval']),
      kinds: ['approval.requested', 'approval.approved', 'approval.rejected', 'approval.expired'],
      description: '高风险操作需要独立审批。审批依据绑定策略、请求、订单快照和目标。',
    },
    {
      key: 'result',
      label: read ? '返回结果' : '执行与核验',
      sub:
        status === 'succeeded'
          ? '已核验'
          : run.error === 'refund.declined'
            ? '商户已拒绝'
            : step === 'verify'
              ? '核对回执'
              : run.sandbox
                ? '沙箱副本'
                : '等待执行',
      icon: FileCheck2,
      x: 89.5,
      y: 43,
      state: state(status === 'succeeded', ['execute', 'verify']),
      kinds: [
        'gateway.executed',
        'gateway.dispatched',
        'gateway.responded',
        'gateway.response_unknown',
        'sandbox.applied',
        'verification.uncertain',
        'run.succeeded',
        'run.failed',
      ],
      description: '写入前重新校验条件，使用稳定操作 ID 执行，随后核对独立回执。',
    },
  ]
  return nodes
}

// Order and payment are views of a single observation. Approval is downstream
// of simulation. Dynamic edges keep bypassed steps out of the executed path.
function connections(run: Run) {
  const read = run.intent.tool === 'orders.lookup'
  const gated = run.decision?.verdict === 'approval' && !run.sandbox
  const observed =
    run.status === 'blocked' && !run.snapshot
      ? [[0, 3]]
      : [
          [0, 1],
          [0, 2],
          [1, 3],
          [2, 3],
        ]
  if (read) return [...observed, [3, 6]]
  return [
    ...observed,
    [3, 4],
    ...(gated || !run.decision
      ? [
          [4, 5],
          [5, 6],
        ]
      : [[4, 6]]),
  ]
}
function Edge({
  from,
  to,
  index,
  animate,
}: {
  from: GraphNode
  to: GraphNode
  index: number
  animate: boolean
}) {
  const x = from.x * 10,
    y = from.y * 4,
    x2 = to.x * 10,
    y2 = to.y * 4
  const path =
    'M' +
    x +
    ' ' +
    y +
    ' C ' +
    (x + (x2 - x) * 0.62) +
    ' ' +
    y +
    ', ' +
    (x2 - (x2 - x) * 0.62) +
    ' ' +
    y2 +
    ', ' +
    x2 +
    ' ' +
    y2
  const on = to.state !== 'off' && to.state !== 'skip' && from.state !== 'skip'
  const tone = on ? (to.state === 'blocked' ? 'blocked' : to.state === 'waiting' ? 'waiting' : 'done') : 'off'
  return (
    <g className={'edge ' + tone}>
      <path d={path} vectorEffect="non-scaling-stroke" fill="none" />
      {on && animate && (to.state === 'running' || to.state === 'waiting') && (
        <circle r="4.2" className="packet">
          <animateMotion dur="3.2s" begin={-index * 0.59 + 's'} repeatCount="indefinite" path={path} />
        </circle>
      )}
    </g>
  )
}

export function TraceGraph({
  run,
  trace,
  expanded = false,
  animate = true,
}: {
  run: Run
  trace: AuditEvent[]
  expanded?: boolean
  animate?: boolean
}) {
  const nodes = graphNodes(run)
  const edges = connections(run)
  const [focused, setFocus] = useState<string>()
  const [full, setFull] = useState(false)
  const selected = nodes.find((node) => node.key === focused)
  const evidence = selected ? trace.filter((event) => selected.kinds.includes(event.kind)) : []
  const related = trace.filter((event) =>
    ['run.failed', 'run.cancelled', 'policy.blocked', 'step.retry'].includes(event.kind),
  )
  const readable: Record<NodeState, string> = {
    done: '已完成',
    running: '执行中',
    waiting: '待审批',
    off: '未执行',
    blocked: '已停止',
    skip: '无需执行',
  }
  return (
    <div className={'graph' + (expanded ? ' expanded' : '')}>
      <div className="canvas">
        <svg viewBox="0 0 1000 400" preserveAspectRatio="none" aria-hidden="true">
          {edges.map(([from, to], index) => (
            <Edge key={index} from={nodes[from]} to={nodes[to]} index={index} animate={animate} />
          ))}
        </svg>
        {nodes.map((node) => {
          const Icon = node.icon
          return (
            <button
              type="button"
              key={node.key}
              title={node.description}
              className={'node ' + node.key + ' ' + node.state}
              style={{ left: node.x + '%', top: node.y + '%' }}
              onClick={() => setFocus(node.key)}
            >
              <span className="node-icon">
                <Icon size={25} strokeWidth={1.85} />
                {node.state === 'done' && (
                  <i>
                    <Check size={11} strokeWidth={3} />
                  </i>
                )}
                {node.state === 'blocked' && (
                  <i>
                    <X size={11} strokeWidth={3} />
                  </i>
                )}
                {node.state === 'waiting' && (
                  <i>
                    <Clock3 size={11} strokeWidth={2.6} />
                  </i>
                )}
                {node.state === 'running' && <i />}
              </span>
              <span className="node-text">
                <b>{node.label}</b>
                <small>{node.sub}</small>
                {node.sub !== readable[node.state] && (
                  <span className="sr-only"> · {readable[node.state]}</span>
                )}
              </span>
            </button>
          )
        })}
      </div>
      <div className="graph-legend">
        <span>
          <i className="dot green" />
          已完成
        </span>
        <span>
          <i className="dot blue" />
          执行中
        </span>
        <span>
          <i className="dot amber" />
          待审批
        </span>
        <span>
          <i className="dot gray" />
          未执行
        </span>
        {!expanded && (
          <button
            className="icon-button"
            title="展开执行图"
            aria-label="展开执行图"
            onClick={() => setFull(true)}
          >
            <Maximize2 size={15} />
          </button>
        )}
      </div>
      {full && (
        <Modal
          title="执行拓扑"
          size="fullscreen"
          subtitle={run.intent.order_id + ' · ' + shortId(run.id)}
          onClose={() => setFull(false)}
        >
          <TraceGraph run={run} trace={trace} expanded animate={animate} />
        </Modal>
      )}
      {selected && (
        <Modal
          title={selected.label + ' · ' + readable[selected.state]}
          subtitle={selected.description}
          onClose={() => setFocus(undefined)}
        >
          <div className="modal-content">
            {selected.key === 'payment' && run.snapshot && (
              <Fields
                rows={[
                  ['实付金额', money(run.snapshot.paid_cents)],
                  ['已退款', money(run.snapshot.refunded_cents)],
                  ['剩余可退', money(run.snapshot.paid_cents - run.snapshot.refunded_cents)],
                ]}
              />
            )}
            {selected.key === 'simulation' && run.simulation && <Balance simulation={run.simulation} />}
            {selected.key === 'policy' && run.decision && (
              <Callout tone={run.status === 'blocked' ? 'danger' : 'soft'}>
                {explain(run.decision.rule)}
              </Callout>
            )}
            {selected.state === 'blocked' &&
              run.error &&
              (selected.key !== 'policy' || run.decision?.rule !== run.error) && (
                <Callout tone="danger">{explain(run.error)}</Callout>
              )}
            {(evidence.length ? evidence : selected.state === 'blocked' ? related : []).map((event) => (
              <Json
                key={event.sequence}
                label={(labels[event.kind] || event.kind) + ' · ' + clock(event.at)}
                value={event.data}
              />
            ))}
            {!evidence.length && selected.state !== 'blocked' && (
              <Callout>
                {run.status === 'blocked' && !run.snapshot && ['payment', 'order'].includes(selected.key)
                  ? '策略在查询前就已拦截请求，未读取业务数据。'
                  : selected.state === 'skip'
                    ? '当前请求不需要此步骤。'
                    : '当前时点尚无该节点的事件。'}
              </Callout>
            )}
          </div>
        </Modal>
      )}
    </div>
  )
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

export function Replay({
  run,
  trace,
  index,
  setIndex,
  point,
}: {
  run: Run
  trace: AuditEvent[]
  index: number
  setIndex: (index: number) => void
  point?: Observation
}) {
  const { replay, me } = useWorkspace()
  const [playing, setPlaying] = useState(false)
  const event = trace[index]
  useEffect(() => {
    if (!playing) return
    if (index >= trace.length - 1) {
      setPlaying(false)
      return
    }
    const timer = window.setTimeout(() => {
      if (document.querySelector('dialog[open]')) setPlaying(false)
      else setIndex(index + 1)
    }, 1350)
    return () => window.clearTimeout(timer)
  }, [playing, index, trace.length, setIndex])
  if (!event) return <Callout>正在等待第一条运行事件。</Callout>
  const history = trace.slice(0, index + 1)
  const frame = atEvent(run, history)
  function seek(i: number) {
    setPlaying(false)
    setIndex(Math.min(trace.length - 1, Math.max(0, i)))
  }
  return (
    <section className="panel replay">
      <header className="panel-head">
        <h2>
          <History size={18} />
          时间回放
        </h2>
        <span className="badge gray history-label">只读历史</span>
        <StatusPill status={frame.status} />
        <span className="spacer" />
        {run.snapshot && canSubmit(me.role) && (
          <button
            className="btn compact"
            disabled={!point}
            title={
              point
                ? '使用快照 v' + point.snapshot.version + ' · 事件 #' + point.ref.sequence
                : '播放至读取订单后可复测'
            }
            onClick={() => {
              setPlaying(false)
              if (point) replay(run.id, point)
            }}
          >
            <FlaskConical size={15} />
            沙箱复测
          </button>
        )}
      </header>
      <div className="watch-grid">
        <TraceGraph run={frame} trace={history} animate={playing} />
        <section className="event-detail">
          <span className="eyebrow">
            事件 {index + 1} / {trace.length}
          </span>
          <h3>{labels[event.kind] || event.kind}</h3>
          <span className="muted">
            {clock(event.at, true)} · {event.actor}
          </span>
          <Json label="当时的事件数据" value={event.data} />
        </section>
      </div>
      <div className="player">
        <button
          className="icon-button"
          aria-label="上一步"
          disabled={index === 0}
          onClick={() => seek(index - 1)}
        >
          <SkipBack size={16} />
        </button>
        <button
          className="btn primary icon"
          aria-label={playing ? '暂停回放' : '播放回放'}
          onClick={() => {
            if (index === trace.length - 1) setIndex(0)
            setPlaying(!playing)
          }}
        >
          {playing ? (
            <Pause size={17} />
          ) : index === trace.length - 1 ? (
            <RotateCcw size={16} />
          ) : (
            <Play size={16} />
          )}
        </button>
        <button
          className="icon-button"
          aria-label="下一步"
          disabled={index === trace.length - 1}
          onClick={() => seek(index + 1)}
        >
          <SkipForward size={16} />
        </button>
        <input
          aria-label="历史事件位置"
          aria-valuetext={
            '第 ' + (index + 1) + ' 项，共 ' + trace.length + ' 项，' + (labels[event.kind] || event.kind)
          }
          type="range"
          min={0}
          max={trace.length - 1}
          value={index}
          onChange={(e) => seek(Number(e.target.value))}
        />
        <span>
          {index + 1} / {trace.length}
        </span>
      </div>
      <div className="timeline">
        {trace.map((entry, i) => (
          <button
            key={entry.sequence}
            aria-current={index === i ? 'step' : undefined}
            onClick={() => seek(i)}
            className={index === i ? 'current' : ''}
          >
            <span>{String(i + 1).padStart(2, '0')}</span>
            <b>{labels[entry.kind] || entry.kind}</b>
            <code>{entry.kind}</code>
            <small>+ {duration(entry.at - trace[0].at)}</small>
            <ChevronRight size={15} />
          </button>
        ))}
      </div>
    </section>
  )
}
