import { tr, locale } from '../i18n'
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
import { approvalNode, executionNode, type NodeState } from './orderNodes'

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
      sub: run.proposal ? tr('Proposed') : preflightBlocked ? tr('Submitted for execution') : run.model,
      icon: Bot,
      x: 10,
      y: 50,
      state: state(preflightBlocked || run.proposal, ['observe', 'plan']),
      kinds: ['run.queued', 'plan.created'],
      description: tr(
        'Reads business data from a structured request, then proposes a tool call based on the ticket.',
      ),
    },
    {
      key: 'order',
      label: tr('Lookup'),
      sub: snapshot
        ? 'v' +
          snapshot.version +
          ' · ' +
          { paid: tr('Paid'), frozen: tr('Frozen state'), closed: tr('Close') }[snapshot.state]
        : preflightBlocked
          ? tr('Unread')
          : tr('Read order'),
      icon: Database,
      x: 30,
      y: 25,
      state: preflightBlocked ? 'off' : state(snapshot, ['observe']),
      kinds: ['order.read', 'step.retry'],
      description: tr('Read the order status and version from the same snapshot as the payment.'),
    },
    {
      key: 'payment',
      label: tr('Payment'),
      sub: snapshot ? money(snapshot.paid_cents, true) : preflightBlocked ? tr('Unread') : tr('Check amount'),
      icon: CreditCard,
      x: 30,
      y: 75,
      state: preflightBlocked ? 'off' : state(snapshot, ['observe']),
      kinds: ['order.read'],
      description: tr('Compare paid and refunded totals to find the remaining refundable balance.'),
    },
    {
      key: 'policy',
      label: tr('Policy engine'),
      sub:
        status === 'blocked'
          ? tr('Call denied')
          : decision
            ? tr('Policy v') + decision.version
            : tr('Check access'),
      icon: ShieldCheck,
      x: 50,
      y: 50,
      state: status === 'blocked' ? 'blocked' : state(decision, ['policy']),
      kinds: ['policy.checked', 'policy.changed', 'policy.blocked', 'evidence.changed'],
      description: tr('Check agent identity, tool grant, proposal scope, order state and cumulative limits.'),
    },
    {
      key: 'simulation',
      label: tr('Simulation'),
      sub: simulation ? tr('0 live writes') : tr('Preview impact'),
      icon: Box,
      x: 70,
      y: 25,
      state: read ? 'skip' : state(simulation, ['simulate']),
      kinds: ['simulation.completed'],
      description: tr(
        'A pure calculation projects balances before and after execution with no business connection.',
      ),
    },
    {
      key: 'approval',
      label: tr('Human review'),
      ...approvalNode(run),
      icon: UserRoundCheck,
      x: 70,
      y: 75,
      kinds: ['approval.requested', 'approval.approved', 'approval.rejected', 'approval.expired'],
      description: tr(
        'High-risk actions require independent review. Approval binds the policy, request, order snapshot and target.',
      ),
    },
    {
      key: 'result',
      label: read ? tr('Return result') : tr('Execute & verify'),
      ...executionNode(run),
      icon: FileCheck2,
      x: 90,
      y: 50,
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
      description: tr(
        'Recheck before writing, execute with a stable operation ID and verify an independent receipt.',
      ),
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
  const wide = bounds.width >= 555
  const card = wide
    ? bounds.width > 975
      ? 50
      : 44
    : Math.min(40, Math.max(31, Math.floor(bounds.width * 0.1)))
  const geometry = { ...bounds, card, tall: card }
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
  const bend = Math.min(10, Math.abs(x2 - x) / 3, Math.abs(y2 - y) / 3)
  const dy = Math.sign(y2 - y) * bend
  const path = vertical
    ? `M ${x} ${y} V ${y2}`
    : `M ${x} ${y} H ${mid - bend} Q ${mid} ${y} ${mid} ${y + dy} V ${y2 - dy} Q ${mid} ${y2} ${mid + bend} ${y2} H ${x2}`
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
  eventKind,
}: {
  eventKind?: string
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
  // On narrow graphs use short labels only for known nodes. The evidence drawer keeps the full name.
  const compact: Record<string, string | undefined> = {
    result: run.intent.tool === 'orders.lookup' ? 'Result' : 'Verify',
    policy: 'Policy',
    approval: 'Review',
    agent: run.intent.agent === 'refund-assistant' ? 'Support' : undefined,
  }
  const readable: Record<NodeState, string> = {
    done: tr('Completed'),
    running: tr('Running'),
    waiting: tr('Pending review'),
    off: tr('Not run'),
    blocked: tr('Stopped'),
    skip: tr('Not needed'),
  }
  return (
    <div className={'graph' + (expanded ? ' expanded' : '')}>
      <div className="graph-stages" aria-hidden="true">
        {[
          tr('Run received'),
          tr('Read data'),
          tr('Check policy'),
          tr('Risk control'),
          run.intent.tool === 'orders.lookup' ? tr('Return result') : tr('Verify result'),
        ].map((stage, i) => (
          <span key={stage}>
            <i>0{i + 1}</i>
            {stage}
          </span>
        ))}
      </div>
      <div ref={canvas} className={'canvas ' + (wide ? 'card-mode' : 'icon-mode')}>
        <svg width="100%" height="100%" aria-hidden="true">
          <g className="routing-guides" aria-hidden>
            {[25, 50, 75].map((n) => (
              <line key={n} x1="1%" y1={n + '%'} x2="99%" y2={n + '%'} />
            ))}
            {[10, 30, 50, 70, 90].map((n) => (
              <line key={n} y1="0%" x1={n + '%'} y2="100%" x2={n + '%'} />
            ))}
          </g>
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
              data-history={eventKind && node.kinds.includes(eventKind) ? true : undefined}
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
                <Icon size={wide ? 20 : 17} strokeWidth={1.85} />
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
                <b>{wide || locale() !== 'en' ? node.label : (compact[node.key] ?? node.label)}</b>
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
          {tr('Completed')}
        </span>
        {!nodes.some((n) => n.state === 'blocked') && (
          <span>
            <i className="dot blue" />
            {tr('Running')}
          </span>
        )}
        <span>
          <i className="dot amber" />
          {tr('Pending review')}
        </span>
        {nodes.some((n) => n.state === 'blocked') && (
          <span>
            <i className="dot stopped" />
            {tr('Stopped')}
          </span>
        )}
        <span>
          <i className="dot gray" />
          {tr('Not run')}
        </span>
        {!expanded && (
          <button
            className="icon-button"
            title={tr('Expand graph')}
            aria-label={tr('Expand graph')}
            onClick={() => setFull(true)}
          >
            <Maximize2 size={15} />
          </button>
        )}
      </div>
      {full && (
        <Modal
          title={tr('Execution graph')}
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
                  [tr('Amount paid'), money(run.snapshot.paid_cents)],
                  [tr('Refunded total'), money(run.snapshot.refunded_cents)],
                  [tr('Refundable balance'), money(run.snapshot.paid_cents - run.snapshot.refunded_cents)],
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
                  <span>
                    {tr('Event #')}
                    {event.sequence}
                  </span>
                  <a
                    className="text-button"
                    href={atUrl('order', run.id, event)}
                    onClick={() => setFocus(undefined)}
                  >
                    <History size={14} />
                    {tr('Replay here in history')}
                  </a>
                </div>
                <Json
                  label={(labels()[event.kind] || event.kind) + ' · ' + clock(event.at)}
                  value={event.data}
                />
              </section>
            ))}
            {!evidence.length && selected.state !== 'blocked' && (
              <Callout>
                {run.status === 'blocked' && !run.snapshot && ['payment', 'order'].includes(selected.key)
                  ? tr('Policy blocked the request before lookup. No business data was read.')
                  : selected.state === 'skip'
                    ? tr('This request does not require this step.')
                    : tr('No event for this node at the current point.')}
              </Callout>
            )}
          </div>
        </Modal>
      )}
    </div>
  )
}
