import { counted, tr } from '../i18n'
import { useState } from 'react'
import { ExecutionRegister } from '../monitoring/ExecutionRegister'
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  ChevronRight,
  Clock3,
  FileClock,
  Gauge,
  History,
  Layers3,
  Link2,
  ListChecks,
  Play,
  RefreshCcw,
  Terminal,
  Workflow,
} from 'lucide-react'
import type { AgentSession, SessionSummary } from '../../../sdk/typescript/src/runtime'
import type { SessionOperations } from '../../../sdk/typescript/src/insights'
import type { AuditEvent } from '../types'
import { useApi } from '../api'
import { canSubmit, clock, shortId, timeLabel } from '../format'
import { Callout, ErrorNote, Loading, useWorkspace } from '../ui'
import { atUrl, eventTitle, forkUrl, labError } from '../time/model'
import { useSessionSearch } from '../time/search'
import { cohort, currentWindow, inWindow } from '../Operations'
import { activeSession, controllers, sessions, symbol, title, useCatalog, useSessionEvents } from './model'
import { SessionBadge } from './Inbox'
import { ToolGraph } from './ToolGraph'
import { ToolPanel, Result } from './Agents'
import { SessionControls } from './SessionControls'
import { DispatchStatus } from './RecordChange'
import './live.css'

const here = (id: string) => inWindow('#overview/sessions?focus=' + id, currentWindow())

function NoSessions() {
  const { me, launch, board } = useWorkspace()
  const { data, error } = useCatalog()
  if (error) return <ErrorNote error={error} />
  if (!data) return <Loading />
  const active = data.profiles.filter((p) => p.grant.enabled)
  const demo =
    me.mode === 'demo' &&
    active.find((p) => p.agent === 'fulfillment' && p.grant.tools.includes('inventory.reserve'))
  return (
    <section className="panel live-intro">
      <div>
        <span>
          <Workflow size={16} /> Agent Runtime
        </span>
        <h2>{active.length ? tr('Trace a tool call') : tr('Connect your first agent')}</h2>
        <p>
          {demo
            ? tr(
                'Follow product, stock and shipping data into a reservation. Writes require separate review. You can cancel before approval.',
              )
            : active.length
              ? tr(
                  'Choose a target from the granted tools. Inspect arguments, results and review status at every step.',
                )
              : tr(
                  'Set tool permissions, planning mode and budgets in the catalog. Then start a session through the console or SDK.',
                )}
        </p>
        <div className="button-row">
          {canSubmit(me.role) && active.length > 0 && (
            <button
              className="btn primary"
              disabled={board.policy.suspended}
              onClick={() => (demo ? launch('fulfillment', 'inventory.reserve') : launch())}
            >
              <Play size={15} />
              {demo ? tr('Set up a reservation') : tr('Start session')}
            </button>
          )}
          <a className="btn" href="#tools?tab=agents">
            {tr('Inspect grants')}
            <ArrowRight size={14} />
          </a>
        </div>
      </div>
      <aside>
        <h3>
          <Layers3 size={17} />
          {tr('Workspace capabilities')}
        </h3>
        <dl>
          {[
            [tr('Active agents'), active.length],
            [tr('Read-only tools'), data.tools.filter((t) => t.manifest.effect === 'read').length],
            [tr('Write tools'), data.tools.filter((t) => t.manifest.effect === 'write').length],
            [tr('Remote model'), data.remote_model ?? tr('Not enabled')],
          ].map(([key, value]) => (
            <div key={String(key)}>
              <dt>{key}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </aside>
    </section>
  )
}

function LiveCard({ row, trail, error }: { row: AgentSession; trail?: AuditEvent[]; error: unknown }) {
  const [tool, inspect] = useState('')
  const [highlight, light] = useState<string>()
  const focused =
    row.pending?.tool ?? row.candidates[0]?.tool ?? row.history.at(-1)?.tool ?? row.binding.tools[0].name
  const pending = ['awaiting_approval', 'awaiting_input', 'needs_reconciliation'].includes(row.status)
  const { limits } = row.binding
  const { me } = useWorkspace()
  const last = trail?.at(-1)
  const recorded = row.history.some((h) =>
    row.binding.tools.some((t) => t.name === h.tool && t.effect === 'read'),
  )
  return (
    <section className="live-card panel" aria-label={tr('Session monitor')}>
      <header className="panel-head wrap">
        <h2>
          <Activity size={18} />
          {tr('Live monitor')}
        </h2>
        <span className="live-target">
          <b>{row.agent}</b>
          <ChevronRight size={14} />
          {title(row.target)}
        </span>
        <SessionBadge status={row.status} />
        <span className="spacer" />
        <div className="button-row">
          <a href={atUrl('session', row.id)} className="btn compact">
            <History size={15} />
            {tr('Time Machine')}
          </a>
          <a href={'#agents/' + row.id} className="btn compact">
            {tr('Full session ')}
            <ArrowUpRight size={15} />
          </a>
        </div>
      </header>
      <div className="live-deck">
        <div className="live-visual">
          <div className="live-caption">
            <Bot size={18} />
            <span title={row.objective}>{row.objective}</span>
            <code>{shortId(row.id)}</code>
          </div>
          <ToolGraph row={row} selected={tool || focused} onSelect={inspect} highlight={highlight} />
        </div>
        <aside className="live-aside" aria-label={tr('Session inspector')}>
          {tool ? (
            <>
              <button className="text-button" onClick={() => inspect('')}>
                <RefreshCcw size={14} />
                {tr('Follow execution')}
              </button>
              <ToolPanel key={tool} row={row} selected={tool} />
            </>
          ) : (
            <>
              <SessionControls row={row} />
              <DispatchStatus row={row} trail={trail} />
              <Result row={row} />
              {row.error &&
                row.status !== 'needs_reconciliation' &&
                row.error !== 'runtime.action_declined' && (
                  <Callout tone="warn">{labError(row.error)}</Callout>
                )}
              {!pending && row.status !== 'succeeded' && row.step !== 'verify' && (
                <div className="live-stage">
                  <h3>
                    <Terminal size={16} />
                    {activeSession(row.status) ? tr('Current step') : tr('Last step')}
                  </h3>
                  <b>{title(focused)}</b>
                  <p>
                    {row.pending?.rationale ??
                      (last ? eventTitle(last) : tr('Waiting for worker to claim task'))}
                  </p>
                </div>
              )}
              <section className="live-budget">
                <h3>
                  <Gauge size={17} />
                  {tr('Execution budget')}
                  <small>{controllers()[row.model]}</small>
                </h3>
                {(
                  [
                    [tr('Tool calls'), row.count, limits.steps],
                    [tr('Execution units'), row.spent, limits.units],
                  ] as const
                ).map(([label, value, max]) => (
                  <div className="rt-meter" key={label} data-limit={value >= max || undefined}>
                    <div>
                      {label}
                      <span className="spacer" />
                      <b>{value}</b> / {max}
                    </div>
                    <progress value={value} max={max} aria-label={label} />
                  </div>
                ))}
                <p>
                  {tr('Model requests ')}
                  {row.model_calls}
                  {tr(' · Retries ')}
                  {row.retries}
                  {tr(' · Takeovers ')}
                  {row.recoveries}
                </p>
              </section>
              {canSubmit(me.role) && last && recorded && (
                <a className="text-button live-fork" href={forkUrl('session', row.id, last)}>
                  <Link2 size={15} />
                  {tr('Simulate from latest event ')}
                  <ArrowRight size={14} />
                </a>
              )}
            </>
          )}
        </aside>
      </div>
      {error != null ? (
        <ErrorNote error={error} />
      ) : trail ? (
        <ExecutionRegister id={row.id} trace={trail} session onInspect={light} />
      ) : (
        <div className="live-sync">{tr('Syncing latest events')}</div>
      )}
    </section>
  )
}

function Monitor({ id }: { id: string }) {
  const path = sessions + '/' + id
  const current = useApi<AgentSession>(path, true, 5000)
  const row = current.data
  const events = useSessionEvents(path, row?.sandbox ? undefined : row)
  if (current.error) return <ErrorNote error={current.error} retry={() => void current.refetch()} />
  if (!row) return <Loading text={tr('Connecting to session')} />
  if (row.sandbox)
    return (
      <Callout>
        {tr('This is a sandbox branch.')}
        <a className="text-button" href={'#agents/' + row.id}>
          {tr('Open branch session')}
        </a>
      </Callout>
    )
  return (
    <LiveCard key={row.id} row={row} trail={events.synced ? events.data : undefined} error={events.error} />
  )
}

function SessionList({ rows, current }: { rows: SessionSummary[]; current: string }) {
  return (
    <section className="panel live-list">
      <header className="panel-head">
        <h2>
          <FileClock size={17} />
          {tr('Recent sessions')}
        </h2>
        <span className="spacer" />
        <a className="text-button" href={cohort(false)}>
          {tr('View all')}
          <ArrowRight size={14} />
        </a>
      </header>
      {rows.slice(0, 6).map((row) => {
        const Icon = symbol(row.target)
        return (
          <a
            key={row.id}
            className="live-entry"
            href={here(row.id)}
            aria-current={current === row.id ? 'true' : undefined}
          >
            <span className="icon-tile violet">
              <Icon size={17} />
            </span>
            <span>
              <b>{title(row.target)}</b>
              <small>
                {row.agent} · {shortId(row.id)}
              </small>
            </span>
            <span>
              <b>{counted(row.spent, ' units')}</b>
              <small>{counted(row.count, ' calls')}</small>
            </span>
            <SessionBadge status={row.status} />
            <small>{timeLabel(row.created_at)}</small>
            <ChevronRight size={15} />
          </a>
        )
      })}
    </section>
  )
}

function Pending({ data }: { data: SessionOperations }) {
  return (
    <section className="panel attention live-queue">
      <header className="panel-head">
        <h2>
          <ListChecks size={17} />
          {tr('Pending')}
          <span className="queue-total">{data.open_count}</span>
        </h2>
        <span className="spacer" />
        <a className="text-button" href="#operations/sessions">
          {tr('Run insights')}
          <ArrowRight size={14} />
        </a>
      </header>
      {data.attention.slice(0, 6).map((item) => (
        <a key={item.id} className="attention-item" href={here(item.id)}>
          <div>
            <SessionBadge status={item.status} />
            <b>{title(item.target)}</b>
          </div>
          <small>
            {item.agent} ·{' '}
            {item.status === 'needs_reconciliation'
              ? tr('Receipt only')
              : item.status === 'retrying'
                ? tr('Next retry ') + clock(item.due_at)
                : tr('Due ') + clock(Math.min(item.due_at, item.deadline), true)}
          </small>
          <ChevronRight size={15} />
        </a>
      ))}
      {!data.attention.length && (
        <div className="clear-queue">
          <CheckCircle2 size={23} />
          <b>{tr('No pending sessions')}</b>
          <span>{tr('Approvals, controller proposals, retries and receipt checks appear here.')}</span>
        </div>
      )}
    </section>
  )
}

function Workplace({
  data,
  rows,
  focus,
}: {
  data: SessionOperations
  rows: SessionSummary[]
  focus?: string
}) {
  // Keep focus stable through SSE updates and state changes during an approval.
  const [initial] = useState(
    () => focus ?? data.attention[0]?.id ?? rows.find((r) => activeSession(r.status))?.id ?? rows[0]?.id,
  )
  const current = focus ?? initial ?? rows[0]?.id
  return (
    <>
      <div className={rows.length ? 'order-station session-station' : 'session-start'}>
        {current ? <Monitor id={current} key={current} /> : <NoSessions />}
        {rows.length > 0 && (
          <div className="latest-grid live-bottom">
            <SessionList rows={rows} current={current} />
            <Pending data={data} />
          </div>
        )}
      </div>
      <p className="ops-scope">
        <Clock3 size={13} />
        {tr(' Live sessions by submission time. Pending items cover all time.')}
        <a className="text-button" href="#operations/sandbox">
          {tr('View sandbox sessions')}
        </a>
      </p>
    </>
  )
}

export default function LiveBoard({ query }: { query: string }) {
  const data = useApi<SessionOperations>('/v1/runtime/operations?window=24h&sandbox=false', true, 15000)
  const recent = useSessionSearch('', 10, { sandbox: false }, 15000)
  const focus = new URLSearchParams(query).get('focus')
  if (focus !== null && !/^ses_[a-f0-9]{32}$/.test(focus))
    return (
      <Callout tone="warn">
        {tr('Invalid session ID.')}
        <a href="#overview/sessions" className="text-button">
          {tr('Back to latest session')}
        </a>
      </Callout>
    )
  if (data.error || recent.error)
    return (
      <ErrorNote
        error={data.error || recent.error}
        retry={() => {
          void data.refetch()
          void recent.refetch()
        }}
      />
    )
  if (!data.data || !recent.data) return <Loading text={tr('Loading live sessions')} />
  return (
    <Workplace
      key={focus ?? (recent.data.items.length || data.data.attention.length ? 'ready' : 'empty')}
      data={data.data}
      rows={recent.data.items}
      focus={focus ?? undefined}
    />
  )
}
