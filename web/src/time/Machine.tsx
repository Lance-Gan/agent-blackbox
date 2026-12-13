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
import { auditUrl, pinQuery } from '../eventPin'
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
  requestedIndex,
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
}: {
  trace: AuditEvent[]
  index: number
  seek: (to: number) => void
  playing: boolean
  toggle: () => void
  speed: number
  setSpeed: (v: number) => void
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
          按事件顺序 <b>#{entry.sequence}</b>
        </span>
        <span className="spacer" />
        <span className="read">执行</span>
        <span className="review">审核</span>
        <span className="stop">异常或停止</span>
        <span className="verified">完成或恢复</span>
      </div>
      <div className="tm-rail">
        <div className="tm-ticks" aria-hidden>
          {trace.map((event, i) => (
            <i
              key={event.sequence}
              className={phase(event) + (i < index ? ' passed' : '') + (i === index ? ' current' : '')}
            />
          ))}
        </div>
        <input
          type="range"
          aria-label="历史事件位置"
          aria-valuetext={`第 ${index + 1} 项，共 ${trace.length} 项，${eventTitle(entry)}`}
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
          aria-label="上一步"
          disabled={index === 0}
          onClick={() => seek(index - 1)}
        >
          <SkipBack size={16} />
        </button>
        <button className="tm-play" aria-label={playing ? '暂停回放' : '播放回放'} onClick={toggle}>
          {playing ? <Pause size={15} /> : last ? <RotateCcw size={16} /> : <Play size={15} />}
        </button>
        <button className="icon-button" aria-label="下一步" disabled={last} onClick={() => seek(index + 1)}>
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
            {next >= 0 ? '下个故障或恢复点' : '首个故障或恢复点'}
          </button>
        )}
        <label className="tm-speed">
          <FastForward size={14} />
          <select aria-label="回放速度" value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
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
  seek,
  pause,
}: {
  trace: AuditEvent[]
  index: number
  seek: (to: number) => void
  pause: () => void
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
        <b>事件序列</b>
        <span>{trace.length}</span>
        <span className="spacer" />
        {issues > 0 && <small>{issues} 个异常与恢复点</small>}
      </header>
      <div className="tm-find">
        <Search size={14} />
        <input
          ref={field}
          aria-label="查找历史事件"
          placeholder="事件名称、类型或 #序号"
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
                  : matches.length + ' 项'
                : '无匹配'}
            </span>
            <button
              disabled={!matches.length}
              onClick={() => move(true)}
              aria-label="上个匹配事件"
              title="上个匹配事件 (Shift + Enter)"
            >
              <ChevronUp size={15} />
            </button>
            <button
              disabled={!matches.length}
              onClick={() => move(false)}
              aria-label="下个匹配事件"
              title="下个匹配事件 (Enter)"
            >
              <ChevronDown size={15} />
            </button>
          </>
        )}
        {text && (
          <button aria-label="清空事件查找" title="清空 (Esc)" onClick={clear}>
            <X size={14} />
          </button>
        )}
      </div>
      <div ref={items} className="timeline" role="group" aria-label="选择历史事件">
        {trace.map((item, i) => (
          <button
            key={item.sequence}
            onClick={() => seek(i)}
            aria-current={index === i ? 'step' : undefined}
            className={phase(item) + (i === index ? ' current' : '') + (hits.has(i) ? ' matched' : '')}
            title={'#' + item.sequence + ' · ' + eventTitle(item)}
          >
            <span className="tm-number">{String(i + 1).padStart(2, '0')}</span>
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
  event,
  delta,
  previous,
}: {
  event: AuditEvent
  delta: ReturnType<typeof changes>
  previous?: AuditEvent
}) {
  const [tab, select] = useState<'changes' | 'event' | 'proof'>('changes')
  return (
    <section className="event-detail tm-detail">
      <header>
        <div>
          <span className="eyebrow">
            事件 #{event.sequence} · {event.actor}
          </span>
          <h3>{eventTitle(event)}</h3>
        </div>
        <span className="spacer" />
        <div className="segmented" role="group" aria-label="时间点详情">
          <button aria-pressed={tab === 'changes'} onClick={() => select('changes')}>
            状态变化
          </button>
          <button aria-pressed={tab === 'event'} onClick={() => select('event')}>
            <Braces size={13} /> 事件
          </button>
          <button aria-pressed={tab === 'proof'} onClick={() => select('proof')}>
            <Fingerprint size={13} /> 证据
          </button>
        </div>
      </header>
      {tab === 'event' ? (
        <Json label="当时的事件数据" value={event.data} />
      ) : tab === 'proof' ? (
        <div className="tm-proof">
          <span>
            {clock(event.at, true)} · {event.tenant} · {event.kind}
          </span>
          <div>
            <b>事件哈希</b>
            <code>{event.hash}</code>
            <CopyButton value={event.hash} label="复制事件哈希" />
          </div>
          <div>
            <b>链上前一项</b>
            <code>{event.previous_hash}</code>
            <CopyButton value={event.previous_hash} label="复制前序哈希" />
          </div>
          <small>
            事件按租户全局编号，同一次任务的序号可以不连续。
            <a className="text-button" href={auditUrl(event)}>
              在审计日志核对
              <ArrowRight size={13} />
            </a>
          </small>
        </div>
      ) : (
        <div className="tm-diff">
          <div className="tm-diff-head">
            <span>字段</span>
            <span>{previous ? '上一事件 #' + previous.sequence : '任务开始前'}</span>
            <span />
            <span>当前 · {clock(event.at)}</span>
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
            <p>主要状态字段未变化，可查看此时写入的事件数据。</p>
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
        <Modal title="此时的工具状态" onClose={() => select('')} size="wide">
          <div className="modal-content">
            <ToolPanel row={row} selected={tool} />
          </div>
        </Modal>
      )}
    </>
  )
}

function Player({ source, trace, onPrepare }: { source: Source; trace: AuditEvent[]; onPrepare: LabelCase }) {
  const { me, replay } = useWorkspace()
  const { row, kind } = source
  const [index, setIndex] = useState(() => requestedIndex(trace, 0))
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const event = trace[index]
  const branch = branchFrom(trace)
  const paused = () => setPlaying(false)
  function seek(i: number) {
    paused()
    setIndex(Math.max(0, Math.min(trace.length - 1, i)))
  }
  function toggle() {
    if (index === trace.length - 1) setIndex(0)
    setPlaying(!playing)
  }
  useEffect(() => {
    if (!playing) return
    if (index >= trace.length - 1) {
      setPlaying(false)
      return
    }
    const timer = window.setTimeout(() => {
      if (document.querySelector('dialog[open]') || document.hidden) setPlaying(false)
      else setIndex(index + 1)
    }, 1350 / speed)
    return () => window.clearTimeout(timer)
  }, [playing, index, trace.length, speed])
  if (!event)
    return (
      <Callout tone="warn">
        当前链接的序号或哈希与历史记录不匹配。
        <a className="text-button" href={atUrl(kind, row.id)}>
          从头查看
        </a>
      </Callout>
    )
  const history = trace.slice(0, index + 1)
  const previous = history.slice(0, -1)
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
  const share = new URL(atUrl(kind, row.id, event), location.href).href
  let canvas: ReactNode
  if ('intent' in frame) canvas = <TraceGraph run={frame} trace={history} animate={playing} />
  else canvas = <SessionCanvas row={frame} />
  return (
    <>
      <div className="section-toolbar tm-toolbar">
        <a href="#time" className="text-button muted">
          <ArrowLeft size={15} />
          历史记录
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
          <span>时间点链接</span>
          <CopyButton value={share} label="复制时间点链接" />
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
          导出此时记录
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
            时间回放
          </h2>
          <span className="badge gray history-label">只读历史</span>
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
              沙箱复测
            </button>
          )}
          {source.kind === 'session' && mayCreate && event.kind === 'runtime.proposed' && (
            <a className="btn compact" href={'#lab/decisions/new/' + row.id + pinQuery(event)}>
              <GitBranch size={15} />
              对比这次选择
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
              创建评估集
            </button>
          )}
          {mayCreate && (
            <button
              className="btn compact primary"
              title={anchor ? '从事件 #' + anchor.sequence + ' 创建沙箱分支' : '等待一个可复用的历史读取结果'}
              disabled={!anchor}
              onClick={() => {
                if (anchor) location.hash = forkUrl(kind, row.id, anchor)
              }}
            >
              <GitFork size={15} />
              创建模拟分支
            </button>
          )}
        </header>
        <Controls {...{ trace, index, seek, playing, toggle, speed, setSpeed }} />
        <div className="tm-frame">
          <Timeline trace={trace} index={index} seek={seek} pause={paused} />
          <div className="tm-stage">
            <div className="tm-scene" onClickCapture={paused}>
              {canvas}
            </div>
            <div className="tm-anchor">
              <ShieldCheck size={14} />
              {anchor
                ? (point ? '订单快照 v' + point.snapshot.version : '已记录只读结果') +
                  ' · 分支起点 #' +
                  anchor.sequence
                : '尚无可复用快照'}
              <span className="spacer" />
              <span>{clock(event.at, true)}</span>
            </div>
            <Detail event={event} delta={delta} previous={trace[index - 1]} />
          </div>
        </div>
      </section>
      <div className="tm-footnote">
        <FileClock size={15} />
        <span>
          当前画面只使用所选时刻及以前的事件，播放按事件顺序等间隔推进。
          <a className="text-button" href={sourceUrl(kind, row.id)}>
            返回实时详情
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
  if (!log.data.length) return <Empty title="还没有可回放的事件" />
  const source: Source = kind === 'order' ? { kind, row: order.data! } : { kind, row: agent.data! }
  return <Player source={source} trace={log.data} onPrepare={onPrepare} />
}

export default function Machine({ onPrepare }: { onPrepare: LabelCase }) {
  const [, path, child] = location.hash.split('?')[0].split('/')
  const alias = location.hash.startsWith('#runs/')
  const id = alias ? path : child
  const kind = alias ? 'order' : path
  if (!path) return <TimeHome />
  if (!validId(id) || (kind !== 'order' && kind !== 'session'))
    return (
      <Callout tone="warn">
        时间点链接无效。<a href="#time">返回历史记录</a>
      </Callout>
    )
  return <Loaded kind={kind} id={id} onPrepare={onPrepare} />
}
