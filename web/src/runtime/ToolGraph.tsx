import { counted, tr } from '../i18n'
import { dependencyRoute } from './route'
import { useRef, useLayoutEffect, useState } from 'react'
import { CheckCircle2, Clock3, CircleDashed, Loader2, OctagonAlert, Radio, LockKeyhole } from 'lucide-react'
import { Identifier } from '../design/Identifier'
import { symbol, title, activeSession, formatValue } from './model'
import type { AgentSession, Manifest, Observation, Values } from '../../../sdk/typescript/src/runtime'

function layout(tools: Manifest[], space: number) {
  const depth = new Map<string, number>()
  const groups: Manifest[][] = []
  const edges: { from: string; to: string; key: string }[] = []
  for (const tool of tools) {
    const sources = new Set(Object.values(tool.inputs).flatMap((port) => (port.source ? [port.source] : [])))
    const rank = Math.max(0, ...[...sources].map((source) => (depth.get(source) ?? 0) + 1))
    depth.set(tool.name, rank)
    ;(groups[rank] ??= []).push(tool)
    for (const from of sources) edges.push({ from, to: tool.name, key: from + ':' + tool.name })
  }
  const height = Math.max(248, ...groups.map((group) => group.length * 124))
  const gap = space < 480 ? 24 : space < 640 ? 36 : 62
  const card = Math.max(77, Math.min(198, Math.floor((space + gap) / groups.length) - gap))
  const width = groups.length * (card + gap) - gap
  const points = new Map<string, { x: number; y: number }>()
  groups.forEach((group, i) =>
    group.forEach((t, j) =>
      points.set(t.name, { x: i * (card + gap) + card / 2, y: ((j + 0.5) / group.length) * height }),
    ),
  )
  return { height, width, points, edges, card, gap }
}

function preview(row: AgentSession, tool: Manifest, seen?: Observation) {
  if (!seen && tool.effect === 'write') {
    if (row.sandbox) return tr('Simulation only')
    if (row.status === 'needs_reconciliation') return tr('Receipt only')
    if (row.step === 'verify')
      return row.error === 'runtime.action_declined' ? tr('Not applied') : tr('Inspect receipt')
    if (row.review?.state === 'approved' && activeSession(row.status)) return tr('Granted')
    if (!activeSession(row.status)) return tr('Not dispatched')
    if (
      row.review?.state === 'pending' &&
      row.pending?.tool === 'inventory.reserve' &&
      tool.name === row.pending.tool &&
      tool.driver === 'native'
    ) {
      const { available, quantity } = row.pending.arguments
      if (typeof available === 'number' && typeof quantity === 'number')
        return available + ' → ' + (available - quantity)
    }
    return tr('Independent review required')
  }
  if (!seen) return counted(tool.units, ' units')
  if (tool.driver === 'https-action') return 'v' + seen.output.version
  if (tool.driver !== 'native') return String(Object.values(seen.output)[0])
  const output: Values = seen.output
  const key =
    tool.name === 'catalog.lookup'
      ? 'warehouse'
      : tool.name === 'delivery.quote'
        ? 'fee_cents'
        : tool.name === 'inventory.check'
          ? 'available'
          : tool.name === 'inventory.reserve'
            ? 'reserved'
            : Object.keys(output)[0]
  const label =
    tool.name === 'inventory.check'
      ? tr('Available ')
      : tool.name === 'inventory.reserve'
        ? tr('Reserved ')
        : ''
  return label + formatValue(key, output[key])
}

export function ToolGraph({
  row,
  selected,
  onSelect,
  highlight,
}: {
  row: AgentSession
  selected: string
  onSelect: (name: string) => void
  highlight?: string
}) {
  const tools = row.binding.tools
  const [space, setSpace] = useState(640)
  const { height, width, points, edges, card, gap } = layout(tools, space)
  const scroller = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setSpace(Math.floor(entry.contentRect.width)))
    observer.observe(scroller.current!)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const el = scroller.current
    const node = el?.querySelector<HTMLElement>('.rt-node[aria-pressed="true"]')
    if (!el || !node) return
    const x = node.getBoundingClientRect().left - el.getBoundingClientRect().left
    if (x < 10 || x + node.clientWidth > el.clientWidth - 10)
      el.scrollLeft += x + (node.clientWidth - el.clientWidth) / 2
  }, [selected, space])
  const [pointed, setPointed] = useState('')
  const focus = pointed || highlight || selected
  const adjacent = new Set(
    edges.flatMap(({ from, to }) => (from === focus ? [to] : to === focus ? [from] : [])),
  )
  const complete = new Set(row.history.map((item) => item.tool))
  const available = new Set(row.candidates.map((item) => item.tool))
  return (
    <div className="rt-graph">
      <div
        ref={scroller}
        className="rt-scroll"
        role="region"
        tabIndex={0}
        aria-label={tr('Tool dependency graph')}
      >
        <div
          className={'rt-world' + (card < 150 ? ' condensed' : '') + (card < 101 ? ' narrow' : '')}
          style={{ width, height }}
        >
          <svg width={width} height={height} aria-hidden>
            {edges.map(({ from, to, key }) => {
              const a = points.get(from)!,
                b = points.get(to)!
              const x = a.x + card / 2,
                y = b.x - card / 2
              const route = dependencyRoute(x, a.y, y, b.y, gap, height)
              return (
                <path
                  key={key}
                  data-connected={from === focus || to === focus || undefined}
                  className={
                    complete.has(to)
                      ? 'complete'
                      : complete.has(from) && activeSession(row.status)
                        ? 'ready'
                        : ''
                  }
                  d={route}
                />
              )
            })}
          </svg>
          {tools.map((tool) => {
            const name = tool.name
            const pos = points.get(name)!
            const seen = row.history.find((item) => item.tool === name)
            const pending = row.pending?.tool === name
            const failed =
              row.status !== 'needs_reconciliation' &&
              !activeSession(row.status) &&
              row.status !== 'succeeded' &&
              (pending || (row.target === name && !row.pending))
            const waiting = pending && ['awaiting_approval', 'needs_reconciliation'].includes(row.status)
            const Icon = symbol(name)
            const state = seen
              ? 'done'
              : failed
                ? 'failed'
                : waiting
                  ? 'waiting'
                  : pending
                    ? 'pending'
                    : available.has(name)
                      ? 'ready'
                      : 'idle'
            const StateIcon = seen
              ? CheckCircle2
              : failed
                ? OctagonAlert
                : waiting
                  ? Clock3
                  : pending
                    ? Loader2
                    : available.has(name)
                      ? Radio
                      : CircleDashed
            const label = {
              done: tr('Completed'),
              failed: tr('Stopped'),
              waiting: row.status === 'needs_reconciliation' ? tr('Reconcile') : tr('Pending review'),
              pending: tr('Enabled'),
              ready: tr('Eligible'),
              idle: tr('Not called'),
            }[state]
            return (
              <button
                key={name}
                style={{ left: pos.x, top: pos.y, width: card }}
                className={'rt-node ' + state}
                aria-pressed={name === selected}
                data-history={highlight === name || undefined}
                title={(title(name) === name ? name : title(name) + ' · ' + name) + ' · ' + label}
                data-connected={adjacent.has(name) || undefined}
                onMouseEnter={() => setPointed(name)}
                onMouseLeave={() => setPointed('')}
                onFocus={() => setPointed(name)}
                onBlur={() => setPointed('')}
                onClick={() => onSelect(name)}
              >
                <span>
                  <Icon size={18} />
                  <b data-native={tool.driver === 'native' || undefined}>{title(name)}</b>
                  <StateIcon className={pending && !waiting && !failed ? 'spin' : ''} size={16} />
                </span>
                {tool.driver === 'native' ? (
                  <Identifier name={name} />
                ) : (
                  <code>
                    {tool.driver === 'https-action'
                      ? tr('HTTPS · Update')
                      : tool.driver.toUpperCase() + tr(' · Read')}
                  </code>
                )}
                <small>
                  {label}
                  <span>{preview(row, tool, seen)}</span>
                </small>
              </button>
            )
          })}
        </div>
      </div>
      <footer>
        <LockKeyhole size={13} />
        <span>
          {row.binding.profile.revision ? tr('Grant v') + row.binding.profile.revision : tr('Built-in grant')}
          {tr(' · Bound')} {counted(tools.length, ' tools')}
        </span>
        <span className="spacer" />
        <span>{tr('Choose a tool to inspect its evidence')}</span>
      </footer>
    </div>
  )
}
