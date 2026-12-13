import { toolDescription } from '../i18n/native'
import { counted, byLocale, tr } from '../i18n'
import { useRecordAddress } from '../monitoring/recordAddress'
import { useState } from 'react'
import { DispatchStatus, isRecordChange } from './RecordChange'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Blocks,
  Bot,
  Boxes,
  Braces,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  ClipboardList,
  FileDown,
  Gauge,
  History,
  Search,
  ChartNoAxesCombined,
  KeyRound,
  ListChecks,
  Orbit,
  Play,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Workflow,
} from 'lucide-react'
import { useApi } from '../api'
import { canSubmit, clock, duration, events, shortId, statuses, timeLabel } from '../format'
import {
  Callout,
  CopyButton,
  Empty,
  ErrorNote,
  Fields,
  Json,
  Loading,
  Pager,
  exportJson,
  useWorkspace,
} from '../ui'
import type { AuditEvent, RunCursor } from '../types'
import { periodFrom, PeriodFilter } from '../Operations'
import { useSessionSearch } from '../time/search'
import type { AgentSession, SessionStatus } from '../../../sdk/typescript/src/runtime'
import { SessionBadge } from './Inbox'
import { atUrl, branchUrl, labError } from '../time/model'
import { CancelSession, SessionControls, ValuesList } from './SessionControls'
import { ToolGraph } from './ToolGraph'
import {
  sessions,
  title,
  controllers,
  fields,
  symbol,
  tone,
  useCatalog,
  activeSession,
  useSessionEvents,
  formatValue,
} from './model'

const states = byLocale<Record<SessionStatus, string>>(() => ({
  queued: statuses().queued,
  running: statuses().running,
  retrying: statuses().retrying,
  awaiting_input: tr('Awaiting proposal'),
  awaiting_approval: statuses().awaiting_approval,
  needs_reconciliation: statuses().needs_reconciliation,
  succeeded: statuses().succeeded,
  blocked: statuses().blocked,
  failed: statuses().failed,
  rejected: statuses().rejected,
  expired: statuses().expired,
  cancelled: statuses().cancelled,
}))
const stepName = byLocale(() => ({
  plan: tr('Propose'),
  invoke: tr('Read tools'),
  approval: tr('Human review'),
  apply: tr('Commit'),
  verify: tr('Verify result fields'),
  done: tr('Finish'),
}))

function SessionList({ standalone = false }: { standalone?: boolean }) {
  const { launch, me, board } = useWorkspace()
  const initial = new URLSearchParams(location.hash.split('?')[1])
  const fromQuery = (name: string, options: object) => {
    const input = initial.get(name) ?? ''
    return Object.hasOwn(options, input) ? input : ''
  }
  const [status, setStatus] = useState(() => fromQuery('status', states()))
  const [agent, setAgent] = useState(initial.get('agent') ?? '')
  const [env, setEnv] = useState(() => fromQuery('sandbox', { true: 1, false: 1 }))
  const [target, setTarget] = useState(initial.get('target') ?? '')
  const [model, setModel] = useState(() => fromQuery('model', controllers()))
  const [period, setPeriod] = useState(() => periodFrom(initial))
  const [text, search] = useState('')
  const [history, page] = useState<RunCursor[]>([])
  useRecordAddress(standalone ? 'agents' : undefined, { period, status, sandbox: env, agent, target, model })
  const limit = 12
  const catalog = useCatalog()
  const list = useSessionSearch(
    text,
    limit,
    {
      before: history.at(-1),
      agent: agent || undefined,
      status: status || undefined,
      target: target || undefined,
      model: model || undefined,
      sandbox: env ? env === 'true' : undefined,
      created_from: period?.start,
      created_before: period?.end,
    },
    10000,
  )
  const rows = list.data?.items ?? []
  const next = list.data?.next_cursor
  function change(fn: (v: string) => void, value: string) {
    page([])
    fn(value)
  }
  function clear() {
    search('')
    setStatus('')
    setAgent('')
    setTarget('')
    setModel('')
    setEnv('')
    setPeriod(undefined)
    page([])
  }
  const active = !!(agent || status || env || target || model || text || period)
  const agents = new Set(catalog.data?.profiles.map((p) => p.agent))
  if (agent) agents.add(agent)
  const known = new Set(catalog.data?.tools.map((t) => t.manifest.name))
  if (target) known.add(target)
  return (
    <section className="panel rt-sessions">
      <header className="panel-head wrap">
        <h2>
          <History size={17} />
          {tr('Session history')}
        </h2>
        <span className="spacer" />
        <div className="search-field">
          <Search size={15} />
          <input
            type="search"
            maxLength={128}
            aria-label={tr('Search session history')}
            placeholder={tr('Target, session, SKU or requester')}
            value={text}
            onChange={(e) => change(search, e.target.value)}
          />
        </div>
        {active && (
          <button className="text-button" onClick={clear}>
            {tr('Clear filters')}
          </button>
        )}
      </header>
      <div className="rt-filters">
        <select
          aria-label={tr('Session environment')}
          value={env}
          onChange={(e) => change(setEnv, e.target.value)}
        >
          <option value="">{tr('Any environment')}</option>
          <option value="false">{tr('Live sessions')}</option>
          <option value="true">{tr('Sandbox sessions')}</option>
        </select>
        <select
          aria-label={tr('Filter by agent')}
          value={agent}
          onChange={(e) => change(setAgent, e.target.value)}
        >
          <option value="">{tr('All agents')}</option>
          {[...agents].map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
        <select
          aria-label={tr('Filter target tool')}
          value={target}
          onChange={(e) => change(setTarget, e.target.value)}
        >
          <option value="">{tr('All tools')}</option>
          {[...known].map((value) => (
            <option key={value} value={value}>
              {title(value)}
            </option>
          ))}
        </select>
        <select
          aria-label={tr('Filter planner')}
          value={model}
          onChange={(e) => change(setModel, e.target.value)}
        >
          <option value="">{tr('All planners')}</option>
          {Object.entries(controllers()).map(([value, name]) => (
            <option value={value} key={value}>
              {name}
            </option>
          ))}
        </select>
        <select
          aria-label={tr('Session status')}
          value={status}
          onChange={(e) => change(setStatus, e.target.value)}
        >
          <option value="">{tr('Any status')}</option>
          {Object.entries(states()).map(([value, name]) => (
            <option value={value} key={value}>
              {name}
            </option>
          ))}
        </select>
      </div>
      {period && (
        <PeriodFilter
          period={period}
          clear={() => {
            page([])
            setPeriod(undefined)
          }}
        />
      )}
      {list.error ? (
        <ErrorNote error={list.error} retry={() => void list.refetch()} />
      ) : !list.data ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Empty
          title={active || history.length ? tr('No sessions match these filters') : tr('No executions yet')}
        >
          {!active && !history.length && canSubmit(me.role) && (
            <button className="btn" disabled={board.policy.suspended} onClick={() => launch()}>
              {tr('Start session')}
            </button>
          )}
          {active && (
            <button className="btn compact" onClick={clear}>
              {tr('Show all sessions')}
            </button>
          )}
        </Empty>
      ) : (
        <>
          <div className="rt-table-head">
            <span>{tr('Target & session')}</span>
            <span>{tr('Agent / planner')}</span>
            <span>{tr('Progress / usage')}</span>
            <span>{tr('Status')}</span>
            <span>{tr('Submitted')}</span>
          </div>
          {rows.map((row) => {
            const Icon = symbol(row.target)
            return (
              <a key={row.id} href={'#agents/' + row.id} className="rt-table-row" title={row.objective}>
                <div>
                  <span className={'icon-tile ' + tone(row.target)}>
                    <Icon size={18} />
                  </span>
                  <div>
                    <b>
                      {title(row.target)}
                      {row.sandbox && <span className="badge violet">{tr('Simulate')}</span>}
                    </b>
                    <code>{shortId(row.id)}</code>
                  </div>
                </div>
                <div>
                  <b>{row.agent}</b>
                  <small>{controllers()[row.model]}</small>
                </div>
                <div>
                  <b>{counted(row.count, ' calls')}</b>
                  <small>{counted(row.spent, ' units')}</small>
                </div>
                <SessionBadge status={row.status} />
                <div>
                  <b>{timeLabel(row.created_at)}</b>
                  <small>{row.submitter}</small>
                </div>
                <ChevronRight size={15} />
              </a>
            )
          })}
        </>
      )}
      {list.data && (
        <Pager
          size={limit}
          count={rows.length}
          hasNext={!!next}
          offset={history.length * limit}
          onPage={(n) => {
            if (n < history.length * limit) page(history.slice(0, -1))
            else if (next) page([...history, next])
          }}
        />
      )}
    </section>
  )
}

function Overview() {
  const { me, launch, board } = useWorkspace()
  const catalog = useCatalog()
  const profiles = catalog.data?.profiles.filter((p) => p.grant.enabled) ?? []
  return (
    <>
      <div className="section-toolbar rt-hub-heading">
        <h2>{tr('Start an agent')}</h2>
        <span className="badge gray">
          {tr('Last 24h · ')}
          {counted(board.session_count, ' sessions total')}
        </span>
        <span className="spacer" />
        {me.mode === 'demo' && canSubmit(me.role) && (
          <a href="#simulation/drill" className="btn compact">
            <Orbit size={15} />
            {tr(' Recovery drill')}
          </a>
        )}
        <a href="#operations/sessions" className="btn compact">
          <ChartNoAxesCombined size={15} />
          {tr('Session insights')}
        </a>
        <a href="#tools" className="btn compact">
          <Blocks size={15} />
          {tr('Browse tools')}
        </a>
        <a href="#tools?tab=agents" className="btn compact">
          <KeyRound size={15} />
          {tr('Manage grants')}
        </a>
      </div>
      {catalog.error ? (
        <ErrorNote error={catalog.error} />
      ) : !catalog.data ? (
        <Loading />
      ) : profiles.length === 0 ? (
        <section className="panel">
          <Empty title={tr('No agent grants enabled')}>
            <a href="#tools?tab=agents" className="btn compact">
              {tr('Set tools and budget')}
            </a>
          </Empty>
        </section>
      ) : (
        <div className="rt-profiles">
          <div className="rt-profile-index" aria-hidden>
            <span>{tr('Agents & grants')}</span>
            <span>{tr('Granted tools')}</span>
            <span>{tr('Execution limits')}</span>
          </div>
          {profiles.slice(0, 3).map((p) => {
            const change = Object.keys(p.grant.action_pins ?? {})[0]
            const write = p.grant.max_reservation > 0
            const Icon = write || change ? Orbit : Bot
            const target = change
              ? change
              : write
                ? 'inventory.reserve'
                : p.grant.tools.includes('inventory.check')
                  ? 'inventory.check'
                  : p.grant.tools.at(-1)
            return (
              <article className="panel rt-profile" key={p.agent}>
                <header>
                  <span className={'icon-tile ' + (write || change ? 'violet' : 'green')}>
                    <Icon size={22} />
                  </span>
                  <div>
                    <h3>{p.agent}</h3>
                    <small>
                      {change
                        ? tr('External change · Independent review')
                        : write
                          ? tr('Independent review · Per action up to ') +
                            p.grant.max_reservation +
                            tr(' pcs')
                          : tr('Read-only access')}{' '}
                      · {counted(p.grant.tools.length, ' tools')}
                    </small>
                  </div>
                  <span className="spacer" />
                  <a
                    href="#tools?tab=agents"
                    aria-label={tr('View grant ') + p.agent}
                    className="icon-button"
                  >
                    <SlidersHorizontal size={16} />
                  </a>
                </header>
                <div className="grant-pills">
                  {p.grant.tools.map((tool) => (
                    <a
                      key={tool}
                      href={'#tools/' + tool}
                      title={tool}
                      data-write={
                        p.grant.action_pins?.[tool] || tool === 'inventory.reserve' ? true : undefined
                      }
                    >
                      {title(tool)}
                      <ArrowUpRight size={12} />
                    </a>
                  ))}
                </div>
                <footer>
                  <Gauge size={15} />
                  <span>
                    {counted(p.grant.max_steps, ' steps · ')}
                    {counted(p.grant.max_units, ' units · ')}
                    {p.grant.timeout_seconds}
                    {tr(' s')}
                  </span>
                  <span className="spacer" />
                  {canSubmit(me.role) && (
                    <button
                      className="btn compact primary"
                      aria-label={tr('Run ') + p.agent}
                      disabled={catalog.data.suspended}
                      onClick={() => launch(p.agent, target)}
                    >
                      <Play size={14} />
                      {tr('Run')}
                    </button>
                  )}
                </footer>
              </article>
            )
          })}
        </div>
      )}
      {profiles.length > 3 && (
        <a className="text-button" href="#tools?tab=agents">
          {tr('View all ')}
          {profiles.length}
          {tr(' enabled agents ')}
          <ArrowRight size={15} />
        </a>
      )}
      {!!board.session_pending && (
        <a href="#approvals" className="alert warn">
          <ShieldCheck size={17} />
          {board.session_pending}
          {tr(' writes awaiting independent review')}
          <span className="spacer" />
          <ArrowRight size={16} />
        </a>
      )}
      <SessionList />
    </>
  )
}

export function ToolPanel({ row, selected }: { row: AgentSession; selected: string }) {
  const tool = row.binding.tools.find((t) => t.name === selected)
  const call = row.history.find((c) => c.tool === selected)
  const pending = row.pending?.tool === selected ? row.pending : null
  const proposal = call ?? pending
  const candidate = row.candidates.find((t) => t.tool === selected)
  const args = proposal?.arguments ?? candidate?.arguments
  const [tab, change] = useState<'evidence' | 'json'>('evidence')
  if (!tool) return null
  const Icon = symbol(tool.name)
  return (
    <section className="panel rt-node-detail">
      <header className="panel-head wrap">
        <h2>
          <Icon size={17} />
          {title(tool.name)}
        </h2>
        <span className="badge gray">v{tool.version}</span>
        <span className="spacer" />
        <div className="segmented" role="group" aria-label={tr('Inspect node')}>
          <button aria-pressed={tab === 'evidence'} onClick={() => change('evidence')}>
            {tr('Call details')}
          </button>
          <button aria-pressed={tab === 'json'} onClick={() => change('json')}>
            JSON
          </button>
        </div>
      </header>
      {tab === 'json' ? (
        <div className="rt-pad">
          <Json
            label={tr('Bound manifest & observations')}
            value={{ manifest: tool, call: proposal ?? null, candidate: candidate ?? null }}
          />
        </div>
      ) : (
        <div className="rt-pad">
          <p className="rt-why">{proposal?.rationale ?? toolDescription(tool)}</p>
          <div className="rt-io">
            <div>
              <h3>
                {proposal ? tr('Bound inputs') : candidate ? tr('Candidate arguments') : tr('Input source')}
                <span className="spacer" />
                <span>{counted(tool.units, ' units')}</span>
              </h3>
              {Object.entries(tool.inputs).map(([name, port]) => {
                const value =
                  args?.[name] ??
                  (!port.source
                    ? row.request.inputs[name]
                    : row.history.find((c) => c.tool === port.source)?.output[port.field ?? name])
                return (
                  <div key={name}>
                    <span>
                      {tool.driver === 'native' ? (fields()[name] ?? name) : name}
                      <small>{port.source ? title(port.source) : tr('Task input')}</small>
                    </span>
                    <b>
                      {value != null
                        ? tool.driver === 'native'
                          ? formatValue(name, value)
                          : String(value)
                        : tr('Not yet read')}
                    </b>
                  </div>
                )
              })}
              {!Object.keys(tool.inputs).length && <small>{tr('No input fields needed')}</small>}
            </div>
            <div>
              <h3>
                {tr('Tool output')}
                <span className="spacer" />
                {call && <span>{duration(call.finished_at - call.created_at)}</span>}
              </h3>
              {call ? (
                <ValuesList values={call.output} native={tool.driver === 'native'} />
              ) : (
                <p>
                  {pending && row.status === 'needs_reconciliation'
                    ? tr('Business outcome unknown. Check the original receipt.')
                    : pending && row.error === 'runtime.action_declined'
                      ? tr('The external system explicitly rejected this change.')
                      : pending && row.status === 'awaiting_approval'
                        ? tr('Writes require approval and revalidation.')
                        : activeSession(row.status)
                          ? tr('Waiting for the tool result.')
                          : tr('This node did not complete a call.')}
                </p>
              )}
            </div>
          </div>
          {proposal?.usage && (
            <p className="rt-model">
              {proposal.usage.model}
              {tr(' · Input ')}
              {proposal.usage.input_tokens ?? '—'}
              {tr(' tokens · Output')} {proposal.usage.output_tokens ?? '—'}
              {tr(' tokens · Est. USD')} {proposal.usage.estimated_cost_usd ?? '—'}
            </p>
          )}
        </div>
      )}
    </section>
  )
}

export function SessionGraph({ row }: { row: AgentSession }) {
  const [choice, select] = useState('')
  const selected =
    choice ||
    row.pending?.tool ||
    row.candidates[0]?.tool ||
    row.history.at(-1)?.tool ||
    row.binding.tools[0]?.name
  return (
    <>
      <section className="panel rt-map">
        <header className="panel-head wrap">
          <h2>
            <Workflow size={17} />
            {tr('Execution graph')}
          </h2>
          <span className="spacer" />
          {choice && (
            <button className="text-button" onClick={() => select('')}>
              <RotateCcw size={14} />
              {tr('Follow execution')}
            </button>
          )}
          <span className="badge gray">{stepName()[row.step]}</span>
        </header>
        <ToolGraph row={row} selected={selected} onSelect={select} />
      </section>
      <ToolPanel row={row} selected={selected} />
    </>
  )
}

function Budget({ row }: { row: AgentSession }) {
  const { limits } = row.binding
  return (
    <section className="panel rt-budget">
      <header className="panel-head">
        <h2>
          <Gauge size={17} />
          {tr('Execution budget')}
        </h2>
        <span className="spacer" />
        <small>{controllers()[row.model]}</small>
      </header>
      <div className="rt-pad">
        {(
          [
            [tr('Tool calls'), row.count, limits.steps],
            [tr('Execution units'), row.spent, limits.units],
          ] as const
        ).map(([name, used, total]) => (
          <div key={name} className="rt-meter">
            <div>
              {name}
              <span className="spacer" />
              <b>{used}</b> / {total}
            </div>
            <progress value={used} max={total} aria-label={name} />
          </div>
        ))}
        <Fields
          rows={[
            [tr('Requester'), row.submitter],
            [tr('Submitted'), timeLabel(row.created_at)],
            row.finished_at
              ? [tr('Elapsed'), duration(row.finished_at - row.created_at)]
              : [tr('Deadline'), timeLabel(row.deadline)],
            [tr('Model requests'), counted(row.model_calls, ' times')],
            [tr('Retries / recoveries'), row.retries + ' / ' + counted(row.recoveries, ' times')],
          ]}
        />
      </div>
    </section>
  )
}

function Evidence({ row, trail }: { row: AgentSession; trail: AuditEvent[] | undefined }) {
  return (
    <section className="panel rt-events">
      <header className="panel-head">
        <h2>
          <ClipboardList size={17} />
          {tr('Event evidence')}
        </h2>
        <span className="spacer" />
        <small>{counted(row.events.length, ' results')}</small>
      </header>
      {trail?.map((item) => (
        <details key={item.sequence}>
          <summary>
            <CircleDot size={13} />
            <span>
              {events()[item.kind] ?? item.kind}
              <small>
                #{item.sequence} · {item.actor}
              </small>
            </span>
            <time>{clock(item.at)}</time>
          </summary>
          <Json label={tr('Event #') + item.sequence} value={item} />
        </details>
      ))}
    </section>
  )
}

export function Result({ row }: { row: AgentSession }) {
  if (!row.result || row.status !== 'succeeded') return null
  return (
    <section className="panel rt-result">
      <h3>
        <CheckCircle2 size={17} />
        {row.sandbox
          ? tr('Simulation verified')
          : isRecordChange(row)
            ? tr('External change verified')
            : row.target === 'inventory.reserve'
              ? tr('Reservation verified')
              : tr('Target result obtained')}
      </h3>
      <ValuesList
        values={row.result}
        native={row.binding.tools.find((t) => t.name === row.target)?.driver === 'native'}
      />
      {!row.sandbox && row.target === 'inventory.reserve' && (
        <a className="text-button" href="#tools?tab=inventory">
          <Boxes size={15} />
          {tr('Check inventory ledger')}
          <ArrowRight size={14} />
        </a>
      )}
    </section>
  )
}

function SessionView({ id }: { id: string }) {
  const { me, board, launch } = useWorkspace()
  const path = sessions + '/' + id
  const { data: row, error, refetch } = useApi<AgentSession>(path, true, 5000)
  const trail = useSessionEvents(path, row)
  if (error) return <ErrorNote error={error} retry={() => void refetch()} />
  if (!row) return <Loading />
  const synced = trail.synced
  return (
    <>
      <div className="section-toolbar rt-toolbar">
        <a className="text-button muted" href="#agents">
          <ArrowLeft size={15} />
          {tr('Session history')}
        </a>
        <span className="copy-label">
          <code>{shortId(row.id)}</code>
          <CopyButton value={row.id} label={tr('Copy session ID')} />
        </span>
        <span className="spacer" />
        <CancelSession row={row} />
        {canSubmit(me.role) && synced && trail.data?.some((e) => e.kind === 'runtime.proposed') && (
          <a className="btn compact" href={'#lab/decisions/new/' + row.id}>
            <Bot size={15} />
            {tr('Model comparison')}
          </a>
        )}
        <a className="btn compact" href={atUrl('session', row.id)}>
          <History size={15} />
          {tr('Time Machine')}
        </a>
        <button
          className="btn compact"
          disabled={!synced}
          onClick={() => exportJson(row.id, { session: row, events: trail.data })}
        >
          <FileDown size={15} />
          {tr('Export evidence')}
        </button>
        {!row.sandbox &&
          row.status !== 'needs_reconciliation' &&
          !activeSession(row.status) &&
          canSubmit(me.role) && (
            <button
              className="btn compact"
              disabled={board.policy.suspended}
              onClick={() => launch(row.agent, row.target)}
            >
              <Play size={14} />
              {tr('New similar task')}
            </button>
          )}
      </div>
      <div className="rt-objective">
        <span className="icon-tile violet">
          <Bot size={21} />
        </span>
        <div>
          <h2>
            {row.agent}
            <ChevronRight size={15} />
            {title(row.target)} <SessionBadge status={row.status} />
          </h2>
          <p>{row.objective}</p>
        </div>
      </div>
      {row.sandbox && (
        <Callout>
          {tr('This session uses recorded facts only. It cannot change business records.')}
          <a className="text-button" href={branchUrl(row.id)}>
            {tr('View simulation branch')}
            <ArrowRight size={15} />
          </a>
        </Callout>
      )}
      {row.error && (
        <Callout tone={row.status === 'cancelled' ? 'soft' : 'warn'}>
          {labError(row.error)} <code>{row.error}</code>
        </Callout>
      )}
      <div className="rt-inspect">
        <div className="rt-main">
          <SessionGraph row={row} />
          <details className="panel rt-config">
            <summary>
              <Braces size={16} />
              {tr('Original request, pinned grant and route fingerprint')}
            </summary>
            <div className="rt-pad">
              <Json
                label={tr('Pinned session configuration')}
                value={{ request: row.request, binding: row.binding, fingerprint: row.fingerprint }}
              />
            </div>
          </details>
        </div>
        <aside className="rt-side">
          <SessionControls row={row} />
          <DispatchStatus row={row} trail={synced ? trail.data : undefined} />
          <Result row={row} />
          {row.review && row.review.state !== 'pending' && (
            <section className="panel rt-review-record">
              <h3>
                <ListChecks size={17} />
                {tr('Review history')}
              </h3>
              <Fields
                rows={[
                  [
                    tr('Decision record'),
                    (
                      {
                        approved: tr('Approve'),
                        rejected: tr('Deny'),
                        cancelled: tr('Cancel'),
                        expired: tr('Expiry'),
                        invalidated: tr('Invalid'),
                      } as const
                    )[row.review.state],
                  ],
                  [tr('Reviewer'), row.review.reviewer ?? '—'],
                  [tr('Note'), row.review.comment || tr('Not provided')],
                ]}
              />
            </section>
          )}
          <Budget row={row} />
          {trail.error ? (
            <ErrorNote error={trail.error} retry={() => void trail.refetch()} />
          ) : (
            <Evidence row={row} trail={trail.data} />
          )}
        </aside>
      </div>
    </>
  )
}

export default function Agents({ id }: { id?: string }) {
  if (id) return <SessionView id={id} />
  const params = new URLSearchParams(location.hash.split('?')[1])
  if (params.get('view') === 'records' || params.has('status'))
    return (
      <>
        <div className="section-toolbar sl-top">
          <a
            className="text-button muted"
            href={params.get('sandbox') === 'true' ? '#operations/sandbox' : '#operations/sessions'}
          >
            <ArrowLeft size={14} />
            {tr('Session insights')}
          </a>
          <h2>{tr('Session details')}</h2>
          <span className="spacer" />
          <a className="btn compact" href="#agents">
            <Bot size={14} />
            {tr('Agent launcher')}
          </a>
        </div>
        <SessionList standalone />
      </>
    )
  return <Overview />
}
