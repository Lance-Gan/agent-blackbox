import { counted, tr, phrase } from '../i18n'
import { TraceGraph } from '../monitoring/TraceGraph'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Braces,
  ChevronDown,
  ChevronUp,
  Search,
  X,
  ChevronRight,
  CircleAlert,
  Clock3,
  Download,
  FastForward,
  FileClock,
  Fingerprint,
  FlaskConical,
  GitCompareArrows,
  GitBranch,
  GitFork,
  History,
  Link2,
  ListTree,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  SkipBack,
  SkipForward,
} from 'lucide-react'
import { auditUrl, eventQuery, pinQuery } from '../eventPin'
import { RangeView } from './RangeView'
import { identity, rangeUrl, replaySelection, resolveSelection } from './range'
import { useApi, useRun, useTrace } from '../api'
import { canSubmit, clock, duration, runTitle } from '../format'
import { CaseFromRun } from '../SuiteLibrary'
import { atEvent, snapshotAt } from '../trace'
import {
  Callout,
  CopyButton,
  Empty,
  ErrorNote,
  Json,
  Loading,
  Modal,
  StatusPill,
  exportJson,
  useWorkspace,
} from '../ui'
import { SessionBadge } from '../runtime/Inbox'
import { ToolGraph } from '../runtime/ToolGraph'
import { ToolPanel } from '../runtime/Agents'
import { sessions, title } from '../runtime/model'
import { TimeHome } from './Home'
import {
  atUrl,
  branchFrom,
  branchUrl,
  changes,
  eventTitle,
  forkUrl,
  isFault,
  orderSummary,
  phase,
  sessionAt,
  sessionSummary,
  sourceUrl,
  validId,
} from './model'
import type { AgentSession } from '../../../sdk/typescript/src/runtime'
import type { AuditEvent, Case, Run } from '../types'
import type { BranchKind } from '../../../sdk/typescript/src/simulation'

type Source = { kind: 'order'; row: Run } | { kind: 'session'; row: AgentSession }
type LabelCase = (item: Case) => void

function Controls({
  trace,
  index,
  seek,
  playing,
  toggle,
  speed,
  setSpeed,
  start,
  compare,
}: {
  trace: AuditEvent[]
  index: number
  seek: (to: number) => void
  playing: boolean
  toggle: () => void
  speed: number
  setSpeed: (v: number) => void
  start: number | null
  compare: () => void
}) {
  const entry = trace[index]
  const last = index === trace.length - 1
  const time = entry.at - trace[0].at
  const next = trace.findIndex((e, i) => i > index && isFault(e))
  const first = trace.findIndex(isFault)
  return (
    <div className="tm-controls">
      <div className="tm-scale">
        <span>
          {tr('By event order ')}
          <b>#{entry.sequence}</b>
        </span>
        <span className="spacer" />
        <span className="read">{tr('Execution')}</span>
        <span className="review">{tr('Review')}</span>
        <span className="stop">{tr('Error or stop')}</span>
        <span className="verified">{tr('Completion or recovery')}</span>
      </div>
      <div className="tm-rail">
        <div className="tm-ticks" aria-hidden>
          {start !== null && (
            <span
              className="tm-interval-bar"
              style={{
                left: (start / (trace.length - 1)) * 100 + '%',
                width: ((index - start) / (trace.length - 1)) * 100 + '%',
              }}
            />
          )}
          {trace.map((event, i) => (
            <i
              key={event.sequence}
              data-baseline={start === i || undefined}
              className={phase(event) + (i < index ? ' passed' : '') + (i === index ? ' current' : '')}
            />
          ))}
        </div>
        <input
          type="range"
          aria-label={tr('Event position')}
          aria-valuetext={phrase('Event {0} of {1}, {2}', index + 1, trace.length, eventTitle(entry))}
          min={0}
          max={trace.length - 1}
          value={index}
          disabled={trace.length === 1}
          onChange={(e) => seek(Number(e.target.value))}
        />
      </div>
      <div className="tm-player">
        <button
          className="icon-button"
          aria-label={tr('Previous step')}
          disabled={index === 0}
          onClick={() => seek(index - 1)}
        >
          <SkipBack size={16} />
        </button>
        <button
          className="tm-play"
          aria-label={playing ? tr('Pause replay') : tr('Play replay')}
          onClick={toggle}
          disabled={trace.length === 1 || (last && start === index - 1)}
        >
          {playing ? <Pause size={15} /> : last ? <RotateCcw size={16} /> : <Play size={15} />}
        </button>
        <button
          className="icon-button"
          aria-label={tr('Next step')}
          disabled={last}
          onClick={() => seek(index + 1)}
        >
          <SkipForward size={16} />
        </button>
        <span className="tm-counter">
          <b>{String(index + 1).padStart(2, '0')}</b> / {String(trace.length).padStart(2, '0')}
        </span>
        <span className="tm-offset">
          <Clock3 size={14} />+{duration(time)}
        </span>
        <span className="spacer" />
        {first >= 0 && (
          <button className="tm-jump" onClick={() => seek(next >= 0 ? next : first)}>
            <CircleAlert size={14} />
            {next >= 0 ? tr('Next failure or recovery') : tr('First failure or recovery')}
          </button>
        )}
        {trace.length > 1 && (
          <button className="tm-compare-toggle" aria-pressed={start !== null} onClick={compare}>
            <GitCompareArrows size={15} />
            {start === null ? tr('Compare events') : tr('End comparison')}
          </button>
        )}
        <label className="tm-speed">
          <FastForward size={14} />
          <select
            aria-label={tr('Playback speed')}
            value={speed}
            onChange={(e) => setSpeed(Number(e.target.value))}
          >
            {[0.5, 1, 2, 4].map((v) => (
              <option key={v} value={v}>
                {v}×
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  )
}

function Timeline({
  trace,
  index,
  start,
  seek,
  pause,
}: {
  trace: AuditEvent[]
  index: number
  seek: (to: number) => void
  pause: () => void
  start: number | null
}) {
  const [text, setText] = useState('')
  const field = useRef<HTMLInputElement>(null)
  // Search existing event labels only. Payloads and evidence are reconstructed by Player on seek.
  const query = text.trim().toLowerCase()
  const matches = trace.flatMap((item, i) => {
    if (!query) return []
    const found = /^#?\d+$/.test(query)
      ? item.sequence === Number(query.replace('#', ''))
      : (eventTitle(item) + ' ' + item.kind).toLowerCase().includes(query)
    return found ? [i] : []
  })
  const hits = new Set(matches)
  function move(back: boolean) {
    if (!matches.length) return
    const dest = back
      ? ([...matches].reverse().find((i) => i < index) ?? matches[matches.length - 1])
      : (matches.find((i) => i > index) ?? matches[0])
    seek(dest)
  }
  function clear() {
    setText('')
    field.current?.focus()
  }
  const items = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const region = items.current
    const current = region?.querySelector<HTMLElement>('[aria-current="step"]')
    if (!region || !current) return
    function focusSelection(region: HTMLDivElement, current: HTMLElement) {
      const bounds = region.getBoundingClientRect()
      const item = current.getBoundingClientRect()
      if (item.top < bounds.top || item.bottom > bounds.bottom)
        region.scrollTop += item.top - bounds.top - (region.clientHeight - current.offsetHeight) / 2
      if (item.left < bounds.left || item.right > bounds.right)
        region.scrollLeft += item.left - bounds.left - (region.clientWidth - current.offsetWidth) / 2
    }
    focusSelection(region, current)
    const observer = new ResizeObserver(() => focusSelection(region, current))
    observer.observe(region)
    return () => observer.disconnect()
  }, [index])
  const issues = trace.filter(isFault).length
  return (
    <div className="tm-list">
      <header>
        <ListTree size={15} />
        <b>{tr('Event sequence')}</b>
        <span>{trace.length}</span>
        <span className="spacer" />
        {issues > 0 && (
          <small>
            {issues}
            {tr(' failures and recoveries')}
          </small>
        )}
      </header>
      <div className="tm-find">
        <Search size={14} />
        <input
          ref={field}
          aria-label={tr('Find historical events')}
          placeholder={tr('Name, type or #number')}
          value={text}
          onFocus={pause}
          onChange={(e) => {
            pause()
            setText(e.target.value)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape') {
              e.stopPropagation()
              clear()
            }
            if (e.key === 'Enter') {
              e.preventDefault()
              move(e.shiftKey)
            }
          }}
        />
        {query && (
          <>
            <span role="status">
              {matches.length
                ? hits.has(index)
                  ? matches.indexOf(index) + 1 + ' / ' + matches.length
                  : counted(matches.length, ' items')
                : tr('No matches')}
            </span>
            <button
              disabled={!matches.length}
              onClick={() => move(true)}
              aria-label={tr('Previous match')}
              title={tr('Previous match (Shift + Enter)')}
            >
              <ChevronUp size={15} />
            </button>
            <button
              disabled={!matches.length}
              onClick={() => move(false)}
              aria-label={tr('Next match')}
              title={tr('Next match (Enter)')}
            >
              <ChevronDown size={15} />
            </button>
          </>
        )}
        {text && (
          <button aria-label={tr('Clear event search')} title={tr('Clear (Esc)')} onClick={clear}>
            <X size={14} />
          </button>
        )}
      </div>
      <div ref={items} className="timeline" role="group" aria-label={tr('Select past event')}>
        {trace.map((item, i) => (
          <button
            key={item.sequence}
            onClick={() => seek(i)}
            data-endpoint={start === null ? undefined : i === start ? 'A' : i === index ? 'B' : undefined}
            data-in-range={(start !== null && i > start && i < index) || undefined}
            aria-current={index === i ? 'step' : undefined}
            className={phase(item) + (i === index ? ' current' : '') + (hits.has(i) ? ' matched' : '')}
            title={'#' + item.sequence + ' · ' + eventTitle(item)}
          >
            <span className="tm-number">
              {start !== null && i === start
                ? 'A'
                : start !== null && i === index
                  ? 'B'
                  : String(i + 1).padStart(2, '0')}
            </span>
            <div>
              <b>{eventTitle(item)}</b>
              <code>{item.kind}</code>
            </div>
            <small>+{duration(item.at - trace[0].at)}</small>
          </button>
        ))}
      </div>
    </div>
  )
}

function Detail({
  comparing,
  event,
  delta,
  previous,
}: {
  event: AuditEvent
  delta: ReturnType<typeof changes>
  previous?: AuditEvent
  comparing: boolean
}) {
  const [tab, select] = useState<'changes' | 'event' | 'proof'>('changes')
  return (
    <section className="event-detail tm-detail">
      <header>
        <div>
          <span className="eyebrow">
            {comparing ? tr('Event comparison') : tr('Event #') + event.sequence + ' · ' + event.actor}
          </span>
          <h3>
            {comparing && previous
              ? phrase('Event #{0} → #{1}', previous.sequence, event.sequence)
              : eventTitle(event)}
          </h3>
        </div>
        <span className="spacer" />
        <div className="segmented" role="group" aria-label={tr('Point in time')}>
          <button aria-pressed={tab === 'changes'} onClick={() => select('changes')}>
            {tr('State changes')}
          </button>
          <button aria-pressed={tab === 'event'} onClick={() => select('event')}>
            <Braces size={13} />
            {tr(' Events')}
          </button>
          <button aria-pressed={tab === 'proof'} onClick={() => select('proof')}>
            <Fingerprint size={13} />
            {tr(' Evidence')}
          </button>
        </div>
      </header>
      {tab === 'event' ? (
        comparing && previous ? (
          <div className="tm-pair-json">
            {[previous, event].map((point, i) => (
              <Json
                key={point.sequence}
                label={
                  (i === 0 ? 'A' : 'B') +
                  ' · #' +
                  point.sequence +
                  ' · ' +
                  eventTitle(point) +
                  ' · ' +
                  point.actor
                }
                value={point.data}
              />
            ))}
          </div>
        ) : (
          <Json label={tr('Event data at this point')} value={event.data} />
        )
      ) : tab === 'proof' ? (
        <div className="tm-proof">
          {comparing && previous && (
            <div>
              <a className="text-button" href={auditUrl(previous)}>
                {phrase('Baseline event #{0}', previous.sequence)}
              </a>
              <code>{previous.hash}</code>
            </div>
          )}
          <span>
            {clock(event.at, true)} · {event.tenant} · {event.kind}
          </span>
          <div>
            <b>{tr('Event hash')}</b>
            <code>{event.hash}</code>
            <CopyButton value={event.hash} label={tr('Copy event hash')} />
          </div>
          <div>
            <b>{tr('Previous link')}</b>
            <code>{event.previous_hash}</code>
            <CopyButton value={event.previous_hash} label={tr('Copy previous hash')} />
          </div>
          <small>
            {tr('Event numbers are tenant-wide. Events from this task may skip numbers.')}
            <a className="text-button" href={auditUrl(event)}>
              {tr('Check in audit log')}
              <ArrowRight size={13} />
            </a>
          </small>
        </div>
      ) : (
        <div className="tm-diff">
          <div className="tm-diff-head">
            <span>{tr('Field')}</span>
            <span>
              {previous
                ? comparing
                  ? phrase('A · #{0}', previous.sequence)
                  : tr('Previous event #') + previous.sequence
                : tr('Before run')}
            </span>
            <span />
            <span>{comparing ? phrase('B · #{0}', event.sequence) : tr('Current · ') + clock(event.at)}</span>
          </div>
          {delta.length ? (
            delta.map((change) => (
              <div key={change.key}>
                <span>{change.key}</span>
                <span>{change.before ?? '—'}</span>
                <ArrowRight size={13} />
                <b>{change.after ?? '—'}</b>
              </div>
            ))
          ) : (
            <p>{tr('Key state fields did not change. Inspect the event data recorded at this point.')}</p>
          )}
        </div>
      )}
    </section>
  )
}

function SessionCanvas({ row }: { row: AgentSession }) {
  const [tool, select] = useState('')
  const focus = tool || row.pending?.tool || row.history.at(-1)?.tool || row.binding.tools[0].name
  return (
    <>
      <ToolGraph row={row} selected={focus} onSelect={select} />
      {tool && (
        <Modal title={tr('Tool state at this point')} onClose={() => select('')} size="wide">
          <div className="modal-content">
            <ToolPanel row={row} selected={tool} />
          </div>
        </Modal>
      )}
    </>
  )
}

function Player({ source, trace, onPrepare }: { source: Source; trace: AuditEvent[]; onPrepare: LabelCase }) {
  const { me, replay, notify } = useWorkspace()
  const { row, kind } = source
  const [selection, select] = useState(() =>
    replaySelection(location.hash.includes('?') ? eventQuery() : null, trace[0]),
  )
  const resolved = resolveSelection(trace, selection, kind, row.id)
  const index = resolved?.index ?? -1
  const start = resolved?.start ?? null
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const event = trace[index]
  const branch = branchFrom(trace)
  const selectedAddress =
    event && (start === null ? atUrl(kind, row.id, event) : rangeUrl(kind, row.id, trace[start], event))
  const address = useRef(location.hash)
  const comparing = useRef(start !== null)
  useEffect(() => {
    // Persist an edited range in the current history entry. Never overwrite pending navigation
    // or the URL of a normal scrub. On exit, leave the user at the last selected single event.
    if (
      !event ||
      !selectedAddress ||
      address.current !== location.hash ||
      (start === null && !comparing.current)
    )
      return
    comparing.current = start !== null
    if (address.current === selectedAddress) return
    try {
      window.history.replaceState(window.history.state, '', selectedAddress)
      address.current = selectedAddress
    } catch {
      // Embedded browsers can rate-limit history edits. Explicit copy always uses the selection.
    }
  }, [event, selectedAddress, start])
  const paused = () => setPlaying(false)
  function seek(i: number) {
    paused()
    const target = Math.max(0, Math.min(trace.length - 1, i))
    const leave = start !== null && target <= start
    if (leave) notify(tr('The playhead reached or passed the start. Comparison closed.'))
    select({ start: leave ? null : (selection?.start ?? null), end: identity(trace[target]) })
  }
  function setStart(i: number) {
    paused()
    if (i >= 0 && i < index) select({ start: identity(trace[i]), end: identity(event) })
  }
  function compare() {
    paused()
    if (start !== null) select({ start: null, end: identity(event) })
    else select({ start: identity(trace[0]), end: identity(index === 0 ? trace[trace.length - 1] : event) })
  }
  function toggle() {
    if (index === trace.length - 1)
      select({ start: selection?.start ?? null, end: identity(trace[start === null ? 0 : start + 1]) })
    setPlaying(!playing)
  }
  useEffect(() => {
    if (!playing) return
    if (index < 0 || index >= trace.length - 1) {
      setPlaying(false)
      return
    }
    const timer = window.setTimeout(() => {
      if (document.querySelector('dialog[open]') || document.hidden) setPlaying(false)
      else select({ start: selection?.start ?? null, end: identity(trace[index + 1]) })
    }, 1350 / speed)
    return () => window.clearTimeout(timer)
  }, [playing, index, trace, selection, speed])
  if (!event)
    return (
      <Callout tone="warn">
        {tr('Sequence or hash in the link differs from history.')}
        <a className="text-button" href={atUrl(kind, row.id)}>
          {tr('Start from beginning')}
        </a>
      </Callout>
    )
  const history = trace.slice(0, index + 1)
  const previous = history.slice(0, start === null ? -1 : start + 1)
  const point = source.kind === 'order' ? snapshotAt(history, index) : undefined
  const frame = source.kind === 'order' ? atEvent(source.row, history) : sessionAt(source.row, history)
  const anchor =
    source.kind === 'order' ? point?.ref : 'history' in frame && frame.history.length ? event : undefined
  const caption =
    source.kind === 'order' ? runTitle(source.row) : title(source.row.target) + ' · ' + source.row.agent
  const delta =
    source.kind === 'order' && 'intent' in frame
      ? changes(index ? orderSummary(atEvent(source.row, previous)) : {}, orderSummary(frame))
      : source.kind === 'session' && 'history' in frame
        ? changes(index ? sessionSummary(sessionAt(source.row, previous)) : {}, sessionSummary(frame))
        : []
  const mayCreate = canSubmit(me.role)
  const share = new URL(selectedAddress, location.origin + location.pathname).href
  let canvas: ReactNode
  if ('intent' in frame) canvas = <TraceGraph run={frame} trace={history} animate={playing} />
  else canvas = <SessionCanvas row={frame} />
  return (
    <>
      <div className="section-toolbar tm-toolbar">
        <a href="#time" className="text-button muted">
          <ArrowLeft size={15} />
          {tr('History')}
        </a>
        <a href={sourceUrl(kind, row.id)} className="tm-title">
          {caption}
          <ChevronRight size={14} />
        </a>
        {branch && (
          <a href={branchUrl(branch.id)} className="badge violet">
            <GitBranch size={13} />
            {branch.label}
          </a>
        )}
        <span className="spacer" />
        <span className="tm-copy">
          <Link2 size={14} />
          <span>{start === null ? tr('Replay link') : tr('Range link')}</span>
          <CopyButton value={share} label={start === null ? tr('Copy replay link') : tr('Copy range link')} />
        </span>
        <button
          className="btn compact"
          onClick={() => {
            paused()
            exportJson(row.id + '-at-' + event.sequence, {
              frame,
              events: history,
              through: { sequence: event.sequence, hash: event.hash },
            })
          }}
        >
          <Download size={14} />
          {tr('Export this point')}
        </button>
        {source.kind === 'order' && (
          <span onClickCapture={paused}>
            <CaseFromRun run={source.row} point={point} onPrepare={onPrepare} />
          </span>
        )}
      </div>
      <section className="panel replay machine">
        <header className="panel-head wrap">
          <h2>
            <History size={18} />
            {tr('Time Machine')}
          </h2>
          <span className="badge gray history-label">{tr('Read-only history')}</span>
          {'intent' in frame ? <StatusPill status={frame.status} /> : <SessionBadge status={frame.status} />}
          <span className="spacer" />
          {source.kind === 'order' && mayCreate && (
            <button
              className="btn compact"
              disabled={!point}
              onClick={() => {
                paused()
                if (point) replay(row.id, point)
              }}
            >
              <FlaskConical size={15} />
              {tr('Sandbox retest')}
            </button>
          )}
          {source.kind === 'session' && mayCreate && event.kind === 'runtime.proposed' && (
            <a className="btn compact" href={'#lab/decisions/new/' + row.id + pinQuery(event)}>
              <GitBranch size={15} />
              {tr('Compare this choice')}
            </a>
          )}
          {source.kind === 'session' && mayCreate && (
            <button
              className="btn compact"
              disabled={!anchor}
              onClick={() => {
                if (anchor) location.hash = '#lab/sessions/new/' + row.id + pinQuery(anchor)
              }}
            >
              <FlaskConical size={15} />
              {tr('Create evaluation suite')}
            </button>
          )}
          {mayCreate && (
            <button
              className="btn compact primary"
              title={
                anchor
                  ? tr('From event #') + anchor.sequence + tr(' create a sandbox branch')
                  : tr('Waiting for a reusable recorded read')
              }
              disabled={!anchor}
              onClick={() => {
                if (anchor) location.hash = forkUrl(kind, row.id, anchor)
              }}
            >
              <GitFork size={15} />
              {tr('Create branch')}
            </button>
          )}
        </header>
        <Controls {...{ trace, index, seek, playing, toggle, speed, setSpeed, compare, start }} />
        <div className="tm-frame">
          <Timeline trace={trace} index={index} start={start} seek={seek} pause={paused} />
          <div className="tm-stage">
            {start !== null ? (
              <RangeView
                {...{ trace, start, index, kind, seek, setStart }}
                pause={paused}
                id={row.id}
                fields={delta.length}
              />
            ) : (
              <div className="tm-scene" onClickCapture={paused}>
                {canvas}
              </div>
            )}
            <div className="tm-anchor">
              <ShieldCheck size={14} />
              {anchor
                ? (point ? tr('Order snapshot v') + point.snapshot.version : tr('Read result recorded')) +
                  tr(' · Branch point #') +
                  anchor.sequence
                : tr('No reusable snapshot yet')}
              <span className="spacer" />
              <span>{clock(event.at, true)}</span>
            </div>
            <Detail
              key={String(start !== null)}
              event={event}
              delta={delta}
              comparing={start !== null}
              previous={trace[start ?? index - 1]}
            />
          </div>
        </div>
      </section>
      <div className="tm-footnote">
        <FileClock size={15} />
        <span>
          {tr(
            'This view includes only events up to the selected point. Playback advances in event order at equal intervals.',
          )}
          <a className="text-button" href={sourceUrl(kind, row.id)}>
            {tr('Back to live details')}
          </a>
        </span>
      </div>
    </>
  )
}

function Loaded({ kind, id, onPrepare }: { kind: BranchKind; id: string; onPrepare: LabelCase }) {
  const order = useRun(kind === 'order' ? id : undefined)
  const events = useTrace(kind === 'order' ? id : undefined)
  const agent = useApi<AgentSession>(sessions + '/' + id, kind === 'session')
  const trail = useApi<AuditEvent[]>(sessions + '/' + id + '/events', kind === 'session')
  const row = kind === 'order' ? order : agent
  const log = kind === 'order' ? events : trail
  if (row.error || log.error)
    return (
      <ErrorNote
        error={row.error ?? log.error}
        retry={() => {
          void row.refetch()
          void log.refetch()
        }}
      />
    )
  if (!row.data || !log.data) return <Loading />
  if (row.data.id !== id)
    return <Callout tone="warn">{tr('Sequence or hash in the link differs from history.')}</Callout>
  if (!log.data.length) return <Empty title={tr('No events to replay')} />
  const source: Source = kind === 'order' ? { kind, row: order.data! } : { kind, row: agent.data! }
  return <Player source={source} trace={log.data} onPrepare={onPrepare} />
}

export default function Machine({ onPrepare }: { onPrepare: LabelCase }) {
  const [, path, child, extra] = location.hash.split('?')[0].split('/')
  const alias = location.hash.startsWith('#runs/')
  const id = alias ? path : child
  const kind = alias ? 'order' : path
  if (!path) return <TimeHome />
  if (!validId(id) || extra !== undefined || (kind !== 'order' && kind !== 'session'))
    return (
      <Callout tone="warn">
        {tr('Invalid replay link.')}
        <a href="#time">{tr('Back to history')}</a>
      </Callout>
    )
  return <Loaded kind={kind} id={id} onPrepare={onPrepare} />
}
