import { counted, tr } from './i18n'
import { useRecordAddress } from './monitoring/recordAddress'
import { ExecutionRegister } from './monitoring/ExecutionRegister'
import { atUrl } from './time/model'
import { TraceGraph } from './monitoring/TraceGraph'
import { useState } from 'react'
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Bot,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Database,
  Download,
  FlaskConical,
  History,
  ListFilter,
  X,
  Network,
  ChartGantt,
  Search,
} from 'lucide-react'
import { useRunSearch, useRun, useTrace } from './api'
import {
  active,
  agentLabel,
  clock,
  duration,
  explain,
  faults,
  money,
  runTitle,
  shortId,
  statuses,
  timeLabel,
  tools,
} from './format'
import {
  CopyButton,
  Empty,
  ErrorNote,
  Fields,
  Json,
  Loading,
  Pager,
  StatusPill,
  exportJson,
  useWorkspace,
} from './ui'
import { EventIntervals } from './EventIntervals'
import { Inspector, RunActions, snapshotAt } from './trace'
import { CaseFromRun } from './SuiteLibrary'
import type { Case, Run, RunCursor } from './types'

import { AttentionQueue, useOperations, periodFrom, PeriodFilter } from './Operations'

function RunTable({
  rows,
  compact = false,
  pinned,
  setPinned,
}: {
  rows: Run[]
  compact?: boolean
  pinned?: string
  setPinned?: (id: string) => void
}) {
  if (!rows.length) return <Empty title={tr('No runs match your filters')} />
  return (
    <div className="scroll-table">
      <table className={'runs-table' + (compact ? ' compact-table' : '')}>
        <thead>
          <tr>
            <th>{tr('Task / order')}</th>
            <th>{tr('Agent')}</th>
            <th>{tr('Amount')}</th>
            <th>{tr('Status')}</th>
            {!compact && <th>{tr('Duration')}</th>}
            <th>{tr('Submitted')}</th>
            <th aria-label={tr('Action')} />
          </tr>
        </thead>
        <tbody>
          {rows.map((run) => (
            <tr
              key={run.id}
              className={run.id === pinned ? 'selected' : ''}
              data-state={run.status}
              onClick={() => (setPinned ? setPinned(run.id) : (location.hash = 'runs/' + run.id))}
            >
              <td>
                <button
                  className="table-title"
                  aria-current={compact && run.id === pinned ? 'true' : undefined}
                  onClick={(event) => {
                    event.stopPropagation()
                    if (setPinned) setPinned(run.id)
                    else location.hash = 'runs/' + run.id
                  }}
                >
                  <span
                    className={
                      'task-icon ' +
                      (run.sandbox ? 'violet' : run.intent.tool === 'payments.refund' ? 'blue' : 'gray')
                    }
                  >
                    {run.sandbox ? (
                      <FlaskConical size={17} />
                    ) : run.intent.tool === 'payments.refund' ? (
                      <ClipboardList size={17} />
                    ) : (
                      <Database size={17} />
                    )}
                  </span>
                  <span>
                    <b>
                      {tools()[run.intent.tool]}
                      {run.sandbox && <em>{tr('Sandbox')}</em>}
                    </b>
                    <code>{run.intent.order_id}</code>
                  </span>
                </button>
              </td>
              <td>
                <span className="agent-inline">
                  <Bot size={16} />
                  {agentLabel(run.intent.agent)}
                </span>
              </td>
              <td className="numeric">
                {run.intent.amount_cents ? money(run.intent.amount_cents, true) : '—'}
              </td>
              <td>
                <StatusPill status={run.status} />
              </td>
              {!compact && (
                <td className="muted">
                  {active(run) ? '—' : duration((run.finished_at ?? run.updated_at) - run.created_at)}
                </td>
              )}
              <td className="muted numeric">{timeLabel(run.created_at)}</td>
              <td>
                {!compact && (
                  <a
                    href={atUrl('order', run.id)}
                    className="icon-button table-replay"
                    aria-label={run.intent.order_id + tr(' replay')}
                    title={tr('Time Machine')}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <History size={15} />
                  </a>
                )}
                <a
                  className="icon-button"
                  title={tr('View ') + run.intent.order_id + tr(' details')}
                  aria-label={tr('View ') + run.intent.order_id + tr(' details')}
                  onClick={(event) => event.stopPropagation()}
                  href={'#runs/' + run.id}
                >
                  <ChevronRight size={16} />
                </a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Watch({
  run,
  detail = false,
  onReplay,
  onPick,
}: {
  run: Run
  detail?: boolean
  onReplay: () => void
  onPick?: (id: string) => void
}) {
  const { board } = useWorkspace()
  const trace = useTrace(run.id)
  const [intervals, showIntervals] = useState(false)
  const [eventKind, inspect] = useState<string>()
  return (
    <section className="panel watch" data-state={run.status}>
      <header className="panel-head">
        <h2>
          <Activity size={18} />
          {tr('Execution trace')}
        </h2>
        {onPick && (
          <div className="run-picker">
            <span>{runTitle(run)}</span>
            <ChevronDown size={14} />
            <select
              aria-label={tr('Switch tracked run')}
              value={run.id}
              onChange={(e) => onPick(e.target.value)}
            >
              {(board.runs.some((r) => r.id === run.id) ? board.runs : [run, ...board.runs]).map((r) => (
                <option key={r.id} value={r.id}>
                  {runTitle(r) + ' · ' + shortId(r.id) + (r.sandbox ? tr(' · Sandbox') : '')}
                </option>
              ))}
            </select>
          </div>
        )}
        {run.sandbox && <span className="badge violet">{tr('Sandbox')}</span>}
        {!detail && <StatusPill status={run.status} />}
        <code className="trace-model" title={run.model}>
          {run.model}
        </code>
        <span className="spacer" />
        <div className="segmented trace-mode" role="group" aria-label={tr('Trace view')}>
          <button
            aria-label={tr('Execution graph')}
            title={tr('Execution graph')}
            aria-pressed={!intervals}
            onClick={() => showIntervals(false)}
          >
            <Network size={16} />
            <span>{tr('Graph')}</span>
          </button>
          <button
            aria-label={tr('Event duration')}
            title={tr('Event duration')}
            aria-pressed={intervals}
            onClick={() => showIntervals(true)}
          >
            <ChartGantt size={16} />
            <span>{tr('Duration')}</span>
          </button>
        </div>
        <button className="btn compact" onClick={onReplay}>
          <History size={15} />
          {tr('Time Machine')}
        </button>
      </header>
      <div className="watch-grid">
        {intervals ? (
          <EventIntervals key={run.id} run={run} trace={trace.data ?? []} />
        ) : (
          <TraceGraph key={run.id} run={run} trace={trace.data ?? []} eventKind={eventKind} />
        )}
        <Inspector run={run} />
      </div>
      {trace.error ? (
        <ErrorNote error={trace.error} retry={() => void trace.refetch()} />
      ) : (
        <ExecutionRegister key={run.id} trace={trace.data ?? []} id={run.id} onInspect={inspect} />
      )}
    </section>
  )
}

export function OverviewPage({ pinned, setPinned }: { pinned?: string; setPinned: (id: string) => void }) {
  const { board, create, me } = useWorkspace()
  const ops = useOperations()
  const [mode, setMode] = useState<'all' | 'active' | 'sandbox'>('all')
  const newest = board.runs.find((run) => run.id === pinned)
  const byId = useRun(pinned && !newest ? pinned : undefined)
  const current = pinned ? (newest ?? byId.data) : (board.runs.find(active) ?? board.runs[0])
  const rows = board.runs.filter((run) =>
    mode === 'active' ? active(run) : mode === 'sandbox' ? run.sandbox : true,
  )
  function focus(id: string) {
    setPinned(id)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  return (
    <div className="order-station">
      {pinned && !newest && byId.error ? (
        <ErrorNote error={byId.error} retry={() => void byId.refetch()} />
      ) : pinned && !current ? (
        <Loading text={tr('Loading selected run')} />
      ) : current ? (
        <Watch
          key={current.id}
          run={current}
          onPick={focus}
          onReplay={() => {
            location.hash = 'runs/' + current.id + '/replay'
          }}
        />
      ) : (
        <section className="panel">
          <Empty title={tr('No runs yet')}>
            {(me.role === 'admin' || me.role === 'operator') && (
              <button className="btn primary" onClick={create}>
                {tr('New run')}
              </button>
            )}
          </Empty>
        </section>
      )}
      <div className="ops-grid latest-grid">
        <section className="panel recent">
          <header className="panel-head">
            <h2>{tr('Recent runs')}</h2>
            <div className="inline-filter">
              <ListFilter size={14} />
              <span>
                {mode === 'all' ? tr('All tasks') : mode === 'active' ? tr('In progress') : tr('Sandbox')}
              </span>
              <ChevronDown size={13} />
              <select
                aria-label={tr('Filter recent runs')}
                value={mode}
                onChange={(e) => setMode(e.target.value as typeof mode)}
              >
                <option value="all">{tr('All tasks')}</option>
                <option value="active">{tr('In progress')}</option>
                <option value="sandbox">{tr('Sandbox')}</option>
              </select>
            </div>
            <span className="spacer" />
            <a className="text-button" href="#runs">
              {tr('View all')}
              <ArrowRight size={14} />
            </a>
          </header>
          <RunTable rows={rows.slice(0, 6)} compact pinned={current?.id} setPinned={focus} />
        </section>
        {ops.error ? (
          <ErrorNote error={ops.error} retry={() => void ops.refetch()} />
        ) : ops.data ? (
          <AttentionQueue data={ops.data} compact />
        ) : (
          <Loading />
        )}
      </div>
    </div>
  )
}

export function RunsPage() {
  const query = new URLSearchParams(location.hash.split('?')[1])
  const initial = query.get('status') ?? ''
  const [period, setPeriod] = useState(() => periodFrom(query))
  const [status, setStatus] = useState(Object.hasOwn(statuses(), initial) ? initial : '')
  const environment = query.get('sandbox') ?? ''
  const [env, setEnv] = useState(['true', 'false'].includes(environment) ? environment : '')
  const [history, setHistory] = useState<RunCursor[]>([])
  const [filter, setFilter] = useState('')
  useRecordAddress('runs', { period, status, sandbox: env })
  const limit = 25
  const runs = useRunSearch(filter, limit, status, env ? env === 'true' : undefined, history.at(-1), period)
  const rows = runs.data?.items ?? []
  const next = runs.data?.next_cursor
  const offset = history.length * limit
  return (
    <section className="panel">
      <header className="panel-head wrap">
        <h2>{tr('All runs')}</h2>
        {rows.length > 0 && (
          <small>
            {tr('On this page · ')}
            {counted(rows.length, ' results')}
          </small>
        )}
        <span className="spacer" />
        <div className="search-field">
          <Search size={15} />
          <input
            type="search"
            value={filter}
            maxLength={128}
            aria-label={tr('Search all runs')}
            placeholder={tr('Search all orders or tasks')}
            onChange={(e) => {
              setHistory([])
              setFilter(e.target.value)
            }}
          />
        </div>
        <select
          className="compact-select"
          aria-label={tr('Run status')}
          value={status}
          onChange={(e) => {
            setHistory([])
            setStatus(e.target.value)
          }}
        >
          <option value="">{tr('All statuses')}</option>
          {Object.entries(statuses()).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <select
          className="compact-select"
          aria-label={tr('Run environment')}
          value={env}
          onChange={(e) => {
            setHistory([])
            setEnv(e.target.value)
          }}
        >
          <option value="">{tr('All environments')}</option>
          <option value="false">{tr('Live execution')}</option>
          <option value="true">{tr('Sandbox')}</option>
        </select>
        <button className="btn compact" disabled={!rows.length} onClick={() => exportJson('runs', rows)}>
          <Download size={15} />
          {tr('Export page')}
        </button>
      </header>
      {(status || env || filter.trim()) && (
        <div className="filter-rail">
          <ListFilter size={15} />
          <span>{tr('Active filters')}</span>
          {filter.trim() && (
            <button
              className="filter-token"
              onClick={() => {
                setFilter('')
                setHistory([])
              }}
              aria-label={tr('Clear search ') + filter.trim()}
            >
              <span>{filter.trim()}</span>
              <X size={13} />
            </button>
          )}
          {status && (
            <button
              className="filter-token"
              onClick={() => {
                setStatus('')
                setHistory([])
              }}
              aria-label={tr('Clear status ') + statuses()[status as keyof ReturnType<typeof statuses>]}
            >
              {statuses()[status as keyof ReturnType<typeof statuses>]}
              <X size={13} />
            </button>
          )}
          {env && (
            <button
              className="filter-token"
              onClick={() => {
                setEnv('')
                setHistory([])
              }}
            >
              {env === 'true' ? tr('Sandbox') : tr('Live execution')}
              <X size={13} />
            </button>
          )}
          <button
            className="text-button"
            onClick={() => {
              setPeriod(undefined)
              setStatus('')
              setEnv('')
              setFilter('')
              setHistory([])
            }}
          >
            {tr('Clear all filters')}
          </button>
        </div>
      )}
      {period && (
        <PeriodFilter
          period={period}
          clear={() => {
            setPeriod(undefined)
            setHistory([])
          }}
        />
      )}
      {runs.isPending ? (
        <Loading />
      ) : runs.error ? (
        <ErrorNote error={runs.error} retry={() => void runs.refetch()} />
      ) : (
        <RunTable rows={rows} />
      )}
      <Pager
        size={limit}
        count={rows.length}
        offset={offset}
        hasNext={Boolean(next)}
        onPage={(page) => {
          if (page < offset) setHistory(history.slice(0, -1))
          else if (next) setHistory([...history, next])
        }}
      />
    </section>
  )
}

export function RunPage({ id, onPrepare }: { id: string; onPrepare: (item: Case) => void }) {
  const { data: run, error, refetch } = useRun(id)
  const trace = useTrace(id)
  const point = trace.data && !trace.error ? snapshotAt(trace.data, trace.data.length - 1) : undefined
  if (error) return <ErrorNote error={error} retry={() => void refetch()} />
  if (!run) return <Loading />
  return (
    <>
      <div className="section-toolbar">
        <a className="text-button muted" href="#runs">
          <ArrowLeft size={15} />
          {tr('Every run')}
        </a>
        <h2>{runTitle(run)}</h2>
        <StatusPill status={run.status} />
        <span className="spacer" />
        <RunActions run={run} point={point} />
        <CaseFromRun run={run} point={point} onPrepare={onPrepare} />
        <button
          className="btn compact"
          disabled={!trace.data}
          onClick={() => exportJson(id, { run, events: trace.data })}
        >
          <Download size={15} />
          {tr('Export records')}
        </button>
      </div>
      <Watch
        key={run.id}
        run={run}
        detail
        onReplay={() => {
          location.hash = 'runs/' + id + '/replay'
        }}
      />
      <div className="two-up">
        <section className="panel pad">
          <h2>{tr('Task details')}</h2>
          <Fields
            rows={[
              [
                tr('Run ID'),
                <span className="copy-label">
                  <code title={run.id}>{shortId(run.id)}</code>
                  <CopyButton value={run.id} />
                </span>,
              ],
              [tr('Submitted'), clock(run.created_at, true)],
              [tr('Principal'), run.submitter],
              [tr('Task description'), run.intent.reason],
              [tr('Model'), String(run.usage?.model ?? run.model)],
              [tr('Tools'), run.intent.tool],
              [tr('Policy result'), explain(run.error ?? run.decision?.rule)],
              [tr('Fault injection'), faults()[run.fault]],
              [tr('Retries'), run.retries],
              ...(run.source_run
                ? [
                    [
                      tr('Raw record'),
                      <a className="text-button" href={'#runs/' + run.source_run}>
                        {shortId(run.source_run)}
                        <ArrowUpRight size={14} />
                      </a>,
                    ] as [string, React.ReactNode],
                  ]
                : []),
            ]}
          />
          {run.proposal && <p className="subtext">{run.proposal.rationale}</p>}
        </section>
        <section className="panel pad">
          <h2>{tr('Inputs & outputs')}</h2>
          <Json label={tr('Arguments')} value={run.intent} />
          <Json
            label={run.output ? tr('Verification result') : tr('Execution result')}
            value={run.output ?? run.receipt ?? run.simulation ?? run.decision ?? { error: run.error }}
          />
        </section>
      </div>
    </>
  )
}
