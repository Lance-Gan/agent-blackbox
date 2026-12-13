import { counted, tr } from '../i18n'
import { useState } from 'react'
import {
  ArrowRight,
  Bot,
  Box,
  ChartNoAxesCombined,
  ChevronRight,
  FileClock,
  FlaskConical,
  GitFork,
  History,
  Layers3,
  ListFilter,
  Play,
  RotateCcw,
  Search,
  StepForward,
} from 'lucide-react'
import { useApi, useRunSearch, useTrace } from '../api'
import { canSubmit, clock, money, runTitle, shortId, timeLabel } from '../format'
import { SessionBadge } from '../runtime/Inbox'
import { controllers, title } from '../runtime/model'
import { Empty, ErrorNote, Loading, Pager, StatusPill, useWorkspace } from '../ui'
import type { Run, RunCursor } from '../types'
import type { Branch } from '../../../sdk/typescript/src/simulation'
import type { SessionSummary } from '../../../sdk/typescript/src/runtime'
import { atUrl, branchUrl, eventTitle, phase, forkUrl, simulations } from './model'
import { useSessionSearch } from './search'

export function RecordingPicker({ fork = false }: { fork?: boolean }) {
  const [kind, choose] = useState<'order' | 'session'>(
    location.hash.includes('kind=session') ? 'session' : 'order',
  )
  const [query, search] = useState('')
  const [scope, filter] = useState(fork ? 'live' : 'all')
  const [history, setHistory] = useState<RunCursor[]>([])
  const pageSize = 9
  const before = history.at(-1)
  const sandbox = scope === 'all' ? undefined : scope === 'sim'
  const orders = useRunSearch(
    kind === 'order' ? query : '',
    pageSize,
    undefined,
    sandbox,
    kind === 'order' ? before : undefined,
  )
  const sessions = useSessionSearch(kind === 'session' ? query : '', pageSize, {
    sandbox,
    before: kind === 'session' ? before : undefined,
  })
  const page = kind === 'order' ? orders : sessions
  const link = fork ? forkUrl : atUrl
  const { me, launch, create } = useWorkspace()
  function reset() {
    setHistory([])
  }
  function entry(row: Run | SessionSummary) {
    const order = 'intent' in row
    const name = order ? runTitle(row) : title(row.target) + ' · ' + row.agent
    const Icon = order ? Box : Bot
    const hint = order ? row.intent.agent : controllers()[row.model]
    const activity = order
      ? row.intent.amount_cents
        ? money(row.intent.amount_cents)
        : '—'
      : counted(row.count, ' calls')
    const present = order ? !!row.snapshot : row.count > 0
    const target = order ? 'order' : 'session'
    return (
      <a
        className="tm-record"
        key={row.id}
        href={fork && !present ? atUrl(target, row.id) : link(target, row.id)}
      >
        <span className={'icon-tile ' + (order ? 'blue' : 'violet')}>
          <Icon size={17} />
        </span>
        <div>
          <b>
            {name}
            {row.sandbox && <span className="badge violet">{tr('Sandbox')}</span>}
          </b>
          <code>{shortId(row.id)}</code>
        </div>
        <div>
          <b>{hint}</b>
          <small>{row.submitter}</small>
        </div>
        <span>{activity}</span>
        {order ? <StatusPill status={row.status} /> : <SessionBadge status={row.status} />}
        <span>{timeLabel(row.created_at)}</span>
        <span className="tm-go">
          {fork && (present && canSubmit(me.role) ? tr('Configure branch') : tr('View history'))}
          <ChevronRight size={16} />
        </span>
      </a>
    )
  }
  const next = page.data?.next_cursor
  return (
    <section className="panel tm-recordings">
      <header className="panel-head wrap">
        <h2>
          <FileClock size={17} />
          {fork ? tr('Choose experiment source') : tr('History')}
        </h2>
        <div className="segmented" role="group" aria-label={tr('Record type')}>
          <button
            aria-pressed={kind === 'order'}
            onClick={() => {
              choose('order')
              reset()
              search('')
            }}
          >
            {tr('Orders')}
          </button>
          <button
            aria-pressed={kind === 'session'}
            onClick={() => {
              choose('session')
              reset()
              search('')
            }}
          >
            {tr('Agent sessions')}
          </button>
        </div>
        <span className="spacer" />
        <div className="search-field">
          <Search size={15} />
          <input
            type="search"
            maxLength={128}
            value={query}
            aria-label={tr('Search history')}
            placeholder={
              kind === 'order' ? tr('Order, agent or run ID') : tr('Session, tool, SKU or objective')
            }
            onChange={(e) => {
              search(e.target.value)
              reset()
            }}
          />
        </div>
        <label className="tm-scope">
          <ListFilter size={15} />
          <select
            aria-label={tr('Record environment')}
            value={scope}
            onChange={(e) => {
              filter(e.target.value)
              reset()
            }}
          >
            <option value="all">{tr('Any environment')}</option>
            <option value="live">{tr('Live execution')}</option>
            <option value="sim">{tr('Sandbox')}</option>
          </select>
        </label>
      </header>
      {page.error ? (
        <ErrorNote error={page.error} retry={() => void page.refetch()} />
      ) : page.isPending || !page.data ? (
        <Loading />
      ) : !page.data.items.length ? (
        <Empty title={query ? tr('No matching records') : tr('No executions for these filters')}>
          {!!canSubmit(me.role) && (
            <button className="btn" onClick={() => (kind === 'order' ? create() : launch())}>
              {kind === 'order' ? tr('Create order task') : tr('Start agent session')}
            </button>
          )}
        </Empty>
      ) : (
        <>
          <div className="tm-record headings">
            <span />
            <span>{tr('Execution target ID')}</span>
            <span>
              {kind === 'order' ? 'Agent' : tr('Planner mix')}
              {tr(' / Requester')}
            </span>
            <span>{kind === 'order' ? tr('Amount') : tr('Progress')}</span>
            <span>{tr('Current state')}</span>
            <span>{tr('Submitted')}</span>
            <span />
          </div>
          {page.data.items.map(entry)}
        </>
      )}
      <Pager
        count={page.data?.items.length ?? 0}
        size={pageSize}
        offset={history.length * pageSize}
        hasNext={!!next}
        onPage={(n) => {
          if (n < history.length * pageSize) setHistory(history.slice(0, -1))
          else if (next) setHistory([...history, next])
        }}
      />
    </section>
  )
}

// A short index of real events. Spacing represents order, not duration.
// The link pins both sequence and hash, just like a frame in the full player.
function RecordingStrip({ run }: { run: Run }) {
  const trace = useTrace(run.id)
  if (trace.error) return <ErrorNote error={trace.error} retry={() => void trace.refetch()} />
  if (!trace.data) return <Loading text={tr('Loading event index')} />
  const entries = trace.data.slice(-6)
  if (!entries.length) return null
  return (
    <section className="recording-strip" aria-label={tr('Find a past event')}>
      <header>
        <b>{run.intent.order_id}</b>
        <span>
          {trace.data.length > entries.length ? tr('Latest ') : ''}
          {counted(entries.length, ' events')}
        </span>
        <span className="spacer" />
        <span>{tr('Recorded order')}</span>
      </header>
      <div>
        {entries.map((event) => (
          <a
            key={event.sequence}
            className={phase(event)}
            href={atUrl('order', run.id, event)}
            title={event.kind + ' · ' + clock(event.at, true)}
          >
            <code>#{event.sequence}</code>
            <span aria-hidden="true" />
            <b>{eventTitle(event)}</b>
            <time dateTime={new Date(event.at).toISOString()}>{clock(event.at)}</time>
          </a>
        ))}
      </div>
    </section>
  )
}

export function TimeHome() {
  const recent = useApi<Branch[]>(simulations + '?limit=1')
  const branch = recent.data?.[0]
  const { board } = useWorkspace()
  const orders = board.runs.filter((row) => !row.sandbox)
  const interesting =
    orders.find((row) => row.retries > 0 || row.error) ?? orders.find((row) => row.decision) ?? orders[0]
  return (
    <>
      <div className="tm-feature">
        <div className="tm-cover">
          <span className="tm-kicker">
            <History size={16} />
            TIME MACHINE
          </span>
          <h2>{tr('Revisit the moment of a decision')}</h2>
          <p>
            {tr(
              'Inspect inputs, permission checks and tool results at each event. Choose a snapshot to start an isolated branch.',
            )}
          </p>
          <div className="instrument-actions">
            {interesting && (
              <a className="btn primary" href={atUrl('order', interesting.id)}>
                <Play size={14} />
                {tr('Replay ')}
                {interesting.intent.order_id}
              </a>
            )}
            <a className="btn" href="#simulation">
              <GitFork size={15} />
              Simulation Lab
            </a>
          </div>
        </div>
        {interesting && <RecordingStrip run={interesting} />}
        <div className="tm-paths">
          <a href="#time?kind=session">
            <span className="icon-tile violet">
              <Layers3 size={18} />
            </span>
            <div>
              <b>{tr('Replay tool calls')}</b>
              <small>
                {tr('Past 24 hours · ')}
                {board.session_count}
                {tr(' live sessions')}
              </small>
            </div>
            <ArrowRight size={16} />
          </a>
          {branch ? (
            <a href={branchUrl(branch.id)}>
              <span className="icon-tile blue">
                <RotateCcw size={18} />
              </span>
              <div>
                <b>
                  {tr('Latest branches · ')}
                  {branch.label}
                </b>
                <small>
                  {branch.model} · {timeLabel(branch.created_at)}
                </small>
              </div>
              <ArrowRight size={16} />
            </a>
          ) : (
            <a href="#simulation/new">
              <span className="icon-tile blue">
                <StepForward size={18} />
              </span>
              <div>
                <b>{tr('Test another path')}</b>
                <small>{tr('Change limits, budgets or inject faults')}</small>
              </div>
              <ArrowRight size={16} />
            </a>
          )}
          <a href="#lab">
            <span className="icon-tile green">
              <FlaskConical size={18} />
            </span>
            <div>
              <b>{tr('Evaluation Lab')}</b>
              <small>{tr('Add an order snapshot to model regression tests')}</small>
            </div>
            <ChartNoAxesCombined size={17} />
          </a>
        </div>
      </div>
      <RecordingPicker />
    </>
  )
}
