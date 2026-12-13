import { useState, useRef, useLayoutEffect } from 'react'
import {
  Bot,
  Box,
  Check,
  Clock3,
  CreditCard,
  Database,
  FileCheck2,
  History,
  Maximize2,
  ShieldCheck,
  UserRoundCheck,
  X,
  type LucideIcon,
} from 'lucide-react'
import { Balance } from '../actions'
import { active, agentLabel, clock, events as labels, explain, money, shortId } from '../format'
import { Callout, Fields, Json, Modal } from '../ui'
import type { AuditEvent, Run, Step } from '../types'
import { atUrl } from '../time/model'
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
      y: 50,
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
      x: 30,
      y: 25,
      state: preflightBlocked ? 'off' : state(snapshot, ['observe']),
      kinds: ['order.read', 'step.retry'],
      description: '从业务快照读取订单状态与版本。支付记录使用同一份快照。',
    },
    {
      key: 'payment',
      label: '支付记录',
      sub: snapshot ? money(snapshot.paid_cents, true) : preflightBlocked ? '未读取' : '核对金额',
      icon: CreditCard,
      x: 30,
      y: 75,
      state: preflightBlocked ? 'off' : state(snapshot, ['observe']),
      kinds: ['order.read'],
      description: '核对实付金额和累计已退款金额，计算订单的剩余可退余额。',
    },
    {
      key: 'policy',
      label: '策略引擎',
      sub: status === 'blocked' ? '拒绝调用' : decision ? '策略 v' + decision.version : '校验权限',
      icon: ShieldCheck,
      x: 50,
      y: 50,
      state: status === 'blocked' ? 'blocked' : state(decision, ['policy']),
      kinds: ['policy.checked', 'policy.changed', 'policy.blocked', 'evidence.changed'],
      description: '核对 Agent 身份、工具授权、提议范围、订单状态和累计额度。',
    },
    {
      key: 'simulation',
      label: '隔离模拟',
      sub: simulation ? '0 次业务写入' : '预演影响',
      icon: Box,
      x: 70,
      y: 25,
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
      x: 70,
      y: 75,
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
      x: 90,
      y: 50,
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

// The SVG and its focusable buttons share one pixel coordinate space. Starting
// each stroke at a port keeps the full curve visible even in narrow split views.
type Geometry = { width: number; height: number; card: number; tall: number }
function useGeometry() {
  const canvas = useRef<HTMLDivElement>(null)
  const [bounds, setBounds] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const el = canvas.current!
    const watch = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      setBounds({ width, height })
    })
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  const wide = bounds.width >= 625
  const card = wide
    ? Math.min(168, Math.floor(bounds.width * 0.153))
    : Math.min(51, Math.max(32, Math.floor(bounds.width * 0.11)))
  const geometry = { ...bounds, card, tall: wide ? 76 : card }
  return { canvas, geometry, wide }
}
function Edge({
  from,
  to,
  geometry,
  animate,
  highlight,
}: {
  from: GraphNode
  to: GraphNode
  geometry: Geometry
  animate: boolean
  highlight: boolean
}) {
  const { width, height, card, tall } = geometry
  const vertical = from.x === to.x
  const x = (from.x * width) / 100 + (vertical ? 0 : card / 2)
  const y = (from.y * height) / 100 + (vertical ? tall / 2 : 0)
  const x2 = (to.x * width) / 100 - (vertical ? 0 : card / 2)
  const y2 = (to.y * height) / 100 - (vertical ? tall / 2 : 0)
  const mid = (x + x2) / 2
  const path = vertical ? `M ${x} ${y} V ${y2}` : `M ${x} ${y} C ${mid} ${y}, ${mid} ${y2}, ${x2} ${y2}`
  const tone = from.state === 'skip' || to.state === 'skip' ? 'off' : to.state
  return (
    <g className={'edge ' + tone + (highlight ? ' highlighted' : '')} fill="none">
      <path d={path} />
      <circle cx={x} cy={y} r="2.5" />
      <circle cx={x2} cy={y2} r="2.5" />
      {animate && (tone === 'running' || tone === 'waiting') && (
        <circle r="3.25" className="packet">
          <animateMotion dur="2.6s" repeatCount="indefinite" path={path} />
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
  const { canvas, geometry, wide } = useGeometry()
  const [hovered, hover] = useState<string>()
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
      <div className="graph-stages" aria-hidden="true">
        {[
          '接收任务',
          '读取业务',
          '策略校验',
          '风险控制',
          run.intent.tool === 'orders.lookup' ? '返回结果' : '执行核验',
        ].map((stage, i) => (
          <span key={stage}>
            <i>0{i + 1}</i>
            {stage}
          </span>
        ))}
      </div>
      <div ref={canvas} className={'canvas ' + (wide ? 'card-mode' : 'icon-mode')}>
        <svg width="100%" height="100%" aria-hidden="true">
          {edges.map(([from, to], index) => (
            <Edge
              key={index}
              from={nodes[from]}
              to={nodes[to]}
              geometry={geometry}
              animate={animate}
              highlight={!!hovered && (nodes[from].key === hovered || nodes[to].key === hovered)}
            />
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
              style={{ left: node.x + '%', top: node.y + '%', width: geometry.card, height: geometry.tall }}
              aria-haspopup="dialog"
              onPointerEnter={() => hover(node.key)}
              onPointerLeave={() => hover(undefined)}
              onFocus={() => hover(node.key)}
              onBlur={() => hover(undefined)}
              onClick={() => setFocus(node.key)}
            >
              <span className="node-icon">
                <Icon size={wide ? 17 : 21} strokeWidth={1.85} />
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
        {!nodes.some((n) => n.state === 'blocked') && (
          <span>
            <i className="dot blue" />
            执行中
          </span>
        )}
        <span>
          <i className="dot amber" />
          待审批
        </span>
        {nodes.some((n) => n.state === 'blocked') && (
          <span>
            <i className="dot stopped" />
            已停止
          </span>
        )}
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
          size="inspector"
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
              <section className="node-evidence" key={event.sequence}>
                <div>
                  <span>事件 #{event.sequence}</span>
                  <a
                    className="text-button"
                    href={atUrl('order', run.id, event)}
                    onClick={() => setFocus(undefined)}
                  >
                    <History size={14} />
                    回到此刻
                  </a>
                </div>
                <Json
                  label={(labels[event.kind] || event.kind) + ' · ' + clock(event.at)}
                  value={event.data}
                />
              </section>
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
