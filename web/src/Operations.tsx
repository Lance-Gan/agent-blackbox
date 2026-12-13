import { counted, countSuffix, byLocale, tr, locale } from './i18n'
import { useState, type CSSProperties } from 'react'
import {
  ArrowRight,
  Cpu,
  ArrowUpRight,
  Bot,
  ChevronRight,
  CircleCheck,
  Clock3,
  Inbox,
  Layers3,
  FlaskConical,
  Boxes,
  Network,
  ChartPie,
  Activity,
  TimerReset,
  X,
} from 'lucide-react'
import { ApiError, useApi } from './api'
import { agentLabel, clock, duration, explain, statuses, timeLabel, tones } from './format'
import { Empty, ErrorNote, Loading, StatusPill, useWorkspace } from './ui'
import type { Counts, Operations, OpsWindow, Period, Status } from './types'
import type { SessionOperations } from '../../sdk/typescript/src/insights'
import type { SessionStatus } from '../../sdk/typescript/src/runtime'
import { controllers, title } from './runtime/model'
import { SessionBadge } from './runtime/Inbox'

export const windows = byLocale<Record<OpsWindow, string>>(() => ({
  '1h': tr('Last hour'),
  '24h': tr('Last 24h'),
  '7d': tr('Last 7 days'),
}))

export function useOperations(window: OpsWindow = '24h') {
  return useApi<Operations>('/v1/operations?window=' + window, true, 30_000)
}

export function periodFrom(query: URLSearchParams): Period | undefined {
  if (!query.has('from') || !query.has('before')) return
  const start = Number(query.get('from')),
    end = Number(query.get('before'))
  if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && start < end && end <= 8.64e15)
    return { start, end }
}

export function records({ start, end }: Period, status?: Status) {
  return '#runs?from=' + start + '&before=' + end + '&sandbox=false' + (status ? '&status=' + status : '')
}

export function PeriodFilter({ period, clear }: { period: Period; clear: () => void }) {
  return (
    <div className="period-filter">
      <Clock3 size={14} />
      <span>
        {tr('Submitted ')}
        {clock(period.start, true)}
        {tr(' to ')}
        {clock(period.end, true)}
        {tr(' (end excluded)')}
      </span>
      <button className="icon-button tiny" aria-label={tr('Clear time range')} onClick={clear}>
        <X size={15} />
      </button>
    </div>
  )
}

type Label = Status | SessionStatus
type DisplayCounts = Partial<Record<Label, number>>
const names = byLocale<Record<Label, string>>(() => ({
  ...statuses(),
  awaiting_input: tr('Awaiting proposal'),
}))
const palette: Record<Label, string> = { ...tones, awaiting_input: 'violet' }
function total(counts: Counts | DisplayCounts) {
  return Object.values(counts).reduce((sum, n) => sum + n, 0)
}
const order = Object.keys(names()) as Label[]
export function AttentionQueue({ data, compact = false }: { data: Operations; compact?: boolean }) {
  const { board } = useWorkspace()
  return (
    <section className="panel attention">
      <header className="panel-head">
        <h2>
          <Inbox size={18} />
          {tr('Pending · ')}
          <span className="queue-total">{data.open_count + board.session_pending}</span>
        </h2>
        <span className="spacer" />
        {compact ? (
          <a href="#operations" className="text-button">
            {tr('Run insights')}
            <ArrowRight size={14} />
          </a>
        ) : (
          <small>{tr('All time · Up to 12')}</small>
        )}
      </header>
      {board.session_pending > 0 && (
        <a className="attention-item" href="#approvals">
          <div>
            <span className="badge amber">{tr('Pending review')}</span>
            <b>
              {board.session_pending}
              {tr(' tool requests')}
            </b>
          </div>
          <small>{tr('Open agent review queue')}</small>
          <ChevronRight size={16} />
        </a>
      )}
      {!data.attention.length && !board.session_pending && (
        <div className="clear-queue">
          <CircleCheck size={25} />
          <b>{tr('All clear')}</b>
          <span>{tr('No pending checks, approvals or retries')}</span>
        </div>
      )}
      {data.attention.slice(0, compact ? 4 : 12).map((item) => {
        const left = (item.expires_at ?? 0) - board.now
        return (
          <a className="attention-item" href={'#runs/' + item.run_id} key={item.run_id}>
            <div>
              <StatusPill status={item.status} />
              <code>{item.order_id}</code>
            </div>
            <small>
              {item.expires_at
                ? left <= 0
                  ? tr('Expired, awaiting worker confirmation')
                  : duration(left) + tr(' until expiry')
                : item.reason
                  ? explain(item.reason)
                  : timeLabel(item.updated_at)}
            </small>
            <ChevronRight size={16} />
          </a>
        )
      })}
      {!compact && (
        <div className="queue-links">
          {(['needs_reconciliation', 'awaiting_approval', 'retrying'] as Status[]).map((state) => (
            <a className="text-button" key={state} href={'#runs?sandbox=false&status=' + state}>
              {statuses()[state]}
              <ArrowUpRight size={13} />
            </a>
          ))}
        </div>
      )}
    </section>
  )
}

export function cohort(sandbox: boolean, period?: Period, fields: Record<string, string> = {}) {
  const params = new URLSearchParams({ view: 'records', sandbox: String(sandbox), ...fields })
  if (period) {
    params.set('from', String(period.start))
    params.set('before', String(period.end))
  }
  return '#agents?' + params
}
type ActivityReport = Operations | SessionOperations
function detailUrl(data: ActivityReport, period: Period, status?: Label) {
  if ('sandbox' in data) return cohort(data.sandbox, period, status ? { status } : {})
  return records(period, status === 'awaiting_input' ? undefined : status)
}

function Distribution({ data }: { data: ActivityReport }) {
  const counts: DisplayCounts = data.counts
  const n = total(counts)
  const [selected, select] = useState<Label>()
  let offset = 0
  const arcs = order.flatMap((key) => {
    const count = counts[key] ?? 0
    if (!count) return []
    const start = offset
    const percent = (count / n) * 100
    offset += percent
    return [{ key, count, start, percent }]
  })
  const active = arcs.find((arc) => arc.key === selected)
  if (!n) return null
  return (
    <section className="panel distribution">
      <header className="panel-head wrap">
        <h2>
          <ChartPie size={17} />
          {tr('Status mix')}
        </h2>
        <span className="spacer" />
        <small>{windows()[data.window]}</small>
      </header>
      <div className="distribution-body">
        <div className="distribution-ring" aria-hidden="true">
          <svg viewBox="0 0 100 100">
            {arcs.map(({ key, percent, start }) => (
              <circle
                key={key}
                cx="50"
                cy="50"
                r="42"
                pathLength="100"
                transform="rotate(-90 50 50)"
                strokeDasharray={percent + ' 100'}
                strokeDashoffset={-start}
                className={'color-' + palette[key]}
                data-muted={(!!active && active.key !== key) || undefined}
              />
            ))}
          </svg>
          <div>
            <b>{(active?.count ?? n).toLocaleString(locale())}</b>
            <small>{active ? names()[active.key] : tr('Total submitted')}</small>
          </div>
        </div>
        <div className="distribution-legend">
          {arcs.map(({ key, count, percent }) => (
            <a
              key={key}
              onMouseEnter={() => select(key)}
              onMouseLeave={() => select(undefined)}
              onFocus={() => select(key)}
              onBlur={() => select(undefined)}
              href={detailUrl(data, data, key)}
            >
              <i className={'color-' + palette[key]} />
              <span>{names()[key]}</span>
              <b>{count.toLocaleString(locale())}</b>
              <span>
                {percent < 0.1 ? '<0.1' : percent > 99.9 && count < n ? '>99.9' : Number(percent.toFixed(1))}%
              </span>
              <ChevronRight size={13} />
            </a>
          ))}
        </div>
      </div>
    </section>
  )
}

function TrafficChart({ data }: { data: ActivityReport }) {
  const toRows = (period: Period, status?: Label) => detailUrl(data, period, status)
  const series: { counts: DisplayCounts; buckets: (Period & { counts: DisplayCounts })[] } & Period = data
  const noun = 'sandbox' in data ? ' sessions' : ' runs'
  const [selected, select] = useState<number>()
  const peak = Math.max(1, ...data.buckets.map((b) => total(b.counts)))
  const active = selected === undefined ? series : series.buckets[selected]
  const visible = order.filter((s) => series.counts[s])
  function describe(b: Period & { counts: DisplayCounts }) {
    return (
      timeLabel(b.start) +
      ' – ' +
      timeLabel(b.end) +
      tr(', ') +
      counted(total(b.counts), noun) +
      visible
        .filter((s) => b.counts[s])
        .map((s) => tr(', ') + names()[s] + ' ' + b.counts[s])
        .join('')
    )
  }
  return (
    <section className="panel traffic-chart">
      <header className="panel-head wrap">
        <h2>{tr('Submissions')}</h2>
        <small>{tr('Grouped by current status')}</small>
        <span className="spacer" />
        <a href={toRows(data)} className="text-button">
          {tr('View details ')}
          <ArrowRight size={14} />
        </a>
      </header>
      <div className="traffic-body">
        <div className="traffic-caption">
          <strong>
            {total(active.counts).toLocaleString(locale())}
            {countSuffix(total(active.counts), noun)}
          </strong>
          <span>
            {timeLabel(active.start)} – {timeLabel(active.end)}
          </span>
        </div>
        <div className="traffic-interval">
          {tr('Bucket size · ')}
          {data.window === '1h' ? tr('2 min 30 s') : data.window === '7d' ? tr('7 hours') : tr('1 hour')}
          {tr(' · By volume')}
        </div>
        <div className="traffic-columns" onMouseLeave={() => select(undefined)}>
          <span className="high-mark">{peak}</span>
          <span className="low-mark">0</span>
          {series.buckets.map((b, i) => (
            <a
              key={i}
              href={toRows(b)}
              onFocus={() => select(i)}
              onBlur={() => select(undefined)}
              onMouseEnter={() => select(i)}
              title={describe(b)}
              data-amount={total(b.counts).toLocaleString(locale(), {
                notation: 'compact',
                maximumFractionDigits: 1,
              })}
              aria-label={describe(b) + tr(', view interval')}
              className={selected === i ? 'selected' : ''}
            >
              {visible.map((s) =>
                b.counts[s] ? (
                  <i
                    key={s}
                    className={'histogram-part color-' + palette[s]}
                    style={
                      {
                        '--height': ((b.counts[s] ?? 0) / peak) * 100 + '%',
                        '--share': ((b.counts[s] ?? 0) / total(b.counts)) * 100 + '%',
                      } as CSSProperties
                    }
                  />
                ) : null,
              )}
            </a>
          ))}
        </div>
        <div className="traffic-ticks">
          {[0, 6, 12, 18, 24].map((i) => {
            const t = i === 24 ? data.end : data.buckets[i].start
            return (
              <span key={i}>
                {data.window === '7d'
                  ? new Date(t).toLocaleDateString(locale(), { month: 'numeric', day: 'numeric' })
                  : clock(t).slice(0, 5)}
                {data.window === '7d' && <span className="traffic-hour">{clock(t).slice(0, 5)}</span>}
              </span>
            )
          })}
        </div>
        <div className="traffic-key">
          {visible.length ? (
            visible.map((s) => (
              <a href={toRows(active, s)} key={s}>
                <i className={'color-' + palette[s]} />
                {names()[s]} <b>{active.counts[s] ?? 0}</b>
              </a>
            ))
          ) : (
            <span>{tr('No submissions in this window')}</span>
          )}
        </div>
      </div>
    </section>
  )
}

export function currentWindow(): OpsWindow {
  const value = new URLSearchParams(location.hash.split('?')[1]).get('window')
  return value === '1h' || value === '7d' ? value : '24h'
}

export function inWindow(link: string, period: OpsWindow) {
  const [page, query] = link.split('?')
  const params = new URLSearchParams(query)
  if (period === '24h') params.delete('window')
  else params.set('window', period)
  return page + (params.size ? '?' + params : '')
}

export function OperationsPage({ scope }: { scope?: string }) {
  const window = currentWindow()
  const kind = scope === 'sessions' || scope === 'sandbox' ? scope : 'orders'
  const options = [
    { key: 'orders', label: tr('Orders'), Icon: Boxes, href: '#operations' },
    { key: 'sessions', label: tr('Live sessions'), Icon: Cpu, href: '#operations/sessions' },
    { key: 'sandbox', label: tr('Sandbox sessions'), Icon: FlaskConical, href: '#operations/sandbox' },
  ]
  return (
    <>
      <div className="section-toolbar ops-toolbar">
        <div className="ops-switch" role="group" aria-label={tr('Insight scope')}>
          {options.map(({ key, label, Icon, href }) => (
            <a key={key} href={inWindow(href, window)} aria-current={kind === key ? 'page' : undefined}>
              <Icon size={16} />
              {label}
            </a>
          ))}
        </div>
        <span className="spacer" />
        <div className="segmented" role="group" aria-label={tr('Time window')}>
          {(Object.keys(windows()) as OpsWindow[]).map((key) => (
            <button
              key={key}
              aria-pressed={window === key}
              onClick={() => {
                location.hash = inWindow(location.hash, key)
              }}
            >
              {windows()[key]}
            </button>
          ))}
        </div>
      </div>
      {kind === 'orders' ? (
        <OrderView window={window} />
      ) : (
        <SessionView sandbox={kind === 'sandbox'} window={window} />
      )}
    </>
  )
}

// Only same-scope, read-only statistics may remain visible during a
// temporary outage. Authentication, permission and input errors clear the view.
function temporary(error: unknown) {
  return error instanceof ApiError ? error.status === 429 || error.status >= 500 : error instanceof TypeError
}
function OrderView({ window }: { window: OpsWindow }) {
  const { data, error, refetch, dataUpdatedAt } = useOperations(window)
  if (error && (!data || !temporary(error))) return <ErrorNote error={error} retry={() => void refetch()} />
  if (!data) return <Loading />
  return (
    <>
      {error && <ErrorNote error={error} retry={() => void refetch()} previous={dataUpdatedAt} />}
      <section className="ops-measures panel">
        <a href={records(data)}>
          <small>
            {tr('Submitted · ')}
            <ArrowUpRight size={14} />
          </small>
          <strong>{total(data.counts)}</strong>
        </a>
        <a href={records(data, 'succeeded')}>
          <small>
            {tr('Verified · ')}
            <ArrowUpRight size={14} />
          </small>
          <strong>{data.counts.succeeded ?? 0}</strong>
        </a>
        <div>
          <small>{tr('Mean duration incl. waits')}</small>
          <strong>{data.mean_completion_ms === null ? '—' : duration(data.mean_completion_ms)}</strong>
        </div>
        <div>
          <small>
            <TimerReset size={14} />
            {tr('Total retries')}
          </small>
          <strong>{data.retries}</strong>
        </div>
      </section>
      <div className="ops-grid">
        <div className="ops-stack">
          <TrafficChart data={data} key={window} />
          <section className="panel">
            <header className="panel-head">
              <h2>
                <Bot size={18} />
                {tr('Agent volume')}
              </h2>
              <span className="spacer" />
              <small>{tr('Top 12 by submissions')}</small>
            </header>
            {data.agents.length ? (
              <div className="scroll-table" role="region" tabIndex={0} aria-label={tr('Agent volume')}>
                <table>
                  <thead>
                    <tr>
                      <th>{tr('Agent')}</th>
                      <th>{tr('Volume')}</th>
                      <th>{tr('Succeeded')}</th>
                      <th>{tr('Blocks')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.agents.map((item) => (
                      <tr key={item.agent}>
                        <td>
                          <b>{agentLabel(item.agent)}</b>
                          <div className="usage-meter">
                            <div style={{ width: (item.count / data.agents[0].count) * 100 + '%' }} />
                          </div>
                        </td>
                        <td>{item.count}</td>
                        <td>{item.succeeded}</td>
                        <td>{item.blocked}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty title={tr('No agent activity')} />
            )}
          </section>
        </div>
        <div className="ops-stack">
          <Distribution data={data} />
          <AttentionQueue data={data} />
        </div>
      </div>
      <p className="ops-scope">
        {tr(
          'Trends use submission time for live orders. The queue includes order and session reviews from all time.',
        )}
      </p>
    </>
  )
}

function SessionView({ window, sandbox }: { window: OpsWindow; sandbox: boolean }) {
  const { board } = useWorkspace()
  const { data, error, refetch, dataUpdatedAt } = useApi<SessionOperations>(
    '/v1/runtime/operations?window=' + window + '&sandbox=' + sandbox,
    true,
    15000,
  )
  if (error && (!data || !temporary(error))) return <ErrorNote error={error} retry={() => void refetch()} />
  if (!data) return <Loading />
  const records = (fields?: Record<string, string>) => cohort(sandbox, data, fields)
  const filter = (status: SessionStatus) => cohort(sandbox, undefined, { status })
  return (
    <>
      {error && <ErrorNote error={error} retry={() => void refetch()} previous={dataUpdatedAt} />}
      <section className="ops-measures panel session-measures" aria-label={tr('Session metrics')}>
        <a href={records()}>
          <small>
            {sandbox ? tr('Sandbox sessions') : tr('Live sessions')}
            <ArrowUpRight size={14} />
          </small>
          <strong>{total(data.counts).toLocaleString(locale())}</strong>
        </a>
        <a href={records({ status: 'succeeded' })}>
          <small>
            {tr('Goal reached · ')}
            <ArrowUpRight size={14} />
          </small>
          <strong>{data.counts.succeeded ?? 0}</strong>
        </a>
        <div>
          <small>{tr('Mean duration incl. waits')}</small>
          <strong>{data.mean_completion_ms === null ? '—' : duration(data.mean_completion_ms)}</strong>
        </div>
        <div>
          <small>{tr('Tool units')}</small>
          <strong>{data.spent.toLocaleString(locale())}</strong>
        </div>
      </section>
      <div className="ops-grid">
        <div className="ops-stack">
          <TrafficChart data={data} key={window + String(sandbox)} />
          <section className="panel ops-targets">
            <header className="panel-head wrap">
              <h2>
                <Layers3 size={17} />
                {tr('Target tools & agents')}
              </h2>
              <span className="spacer" />
              <small>{tr('Top 12 pairs by volume')}</small>
            </header>
            {data.targets.length ? (
              <>
                <div className="ops-target-head">
                  <span>{tr('Tool / agent')}</span>
                  <span>{tr('Volume')}</span>
                  <span>{tr('Succeeded')}</span>
                  <span>{tr('Blocks')}</span>
                  <span>{tr('Units')}</span>
                  <span />
                </div>
                {data.targets.map((row) => {
                  const display = title(row.target)
                  return (
                    <a
                      className="ops-target"
                      key={row.agent + '/' + row.target}
                      href={records({ agent: row.agent, target: row.target })}
                    >
                      <div>
                        <b>{display}</b>
                        <small>{row.agent}</small>
                      </div>
                      <span>
                        <small>{tr('Volume')}</small>
                        {row.count}
                      </span>
                      <span>
                        <small>{tr('Succeeded')}</small>
                        {row.succeeded}
                      </span>
                      <span>
                        <small>{tr('Blocks')}</small>
                        {row.blocked}
                      </span>
                      <span>
                        <small>{tr('Units')}</small>
                        {row.spent.toLocaleString(locale())}
                      </span>
                      <ChevronRight size={15} />
                    </a>
                  )
                })}
              </>
            ) : (
              <Empty title={sandbox ? tr('No sandbox sessions yet') : tr('No live sessions yet')}>
                <a href={sandbox ? '#simulation/new' : '#agents'} className="text-button">
                  {sandbox ? tr('Set up branch experiment') : tr('View agent')}
                  <ArrowRight size={14} />
                </a>
              </Empty>
            )}
          </section>
          <section className="panel ops-planner">
            <header className="panel-head">
              <h2>
                <Network size={17} />
                {tr('Planner mix')}
              </h2>
              <span className="spacer" />
              <small>{tr('By session count')}</small>
            </header>
            {data.controllers.length ? (
              data.controllers.map((row) => (
                <a key={row.model} href={records({ model: row.model })}>
                  <div>
                    <b>{controllers()[row.model]}</b>
                    <small>
                      {counted(row.count, ' calls · ')}
                      {counted(row.spent.toLocaleString(locale()), ' units')}
                    </small>
                  </div>
                  <div>
                    <span className="ops-planner-bar">
                      <i style={{ width: (100 * row.count) / total(data.counts) + '%' }} />
                    </span>
                    <small>
                      {tr('Completed ')}
                      {row.succeeded}
                      {tr(' · Blocked ')}
                      {row.blocked}
                      {tr(' · Failed ')}
                      {row.failed}
                    </small>
                  </div>
                  <strong>{Math.round((100 * row.count) / total(data.counts))}%</strong>
                  <ArrowUpRight size={15} />
                </a>
              ))
            ) : (
              <Empty title={tr('No planning records in this window')} />
            )}
          </section>
        </div>
        <div className="ops-stack">
          <Distribution data={data} />
          <section className="panel ops-queue">
            <header className="panel-head">
              <h2>
                <Activity size={17} />
                {tr('Execution queue')}
              </h2>
              <span className="spacer" />
              <small>{tr('Now')}</small>
            </header>
            <div className="ops-health">
              <div>
                <small>{tr('Claimable steps')}</small>
                <strong>{data.due_count}</strong>
              </div>
              <div>
                <small>{tr('Oldest wait')}</small>
                <strong className={data.queue_lag_ms > 30000 ? 'delayed' : ''}>
                  {data.due_count ? duration(data.queue_lag_ms) : '—'}
                </strong>
              </div>
            </div>
            <div className="ops-rates">
              <small>
                {windows()[window]}
                {tr(' submissions')}
              </small>
              <div>
                {tr('Retries')}
                <b>{data.retries}</b>
              </div>
              <div>
                {tr('Lease takeovers')}
                <b>{data.recoveries}</b>
              </div>
              {!sandbox && (
                <div title={tr('Counted before sending. Includes interrupted turns.')}>
                  {tr('Remote turns reserved')}
                  <b>{data.model_calls}</b>
                </div>
              )}
            </div>
          </section>
          <section className="panel attention ops-waits">
            <header className="panel-head wrap">
              <h2>
                <Inbox size={17} />
                {tr('Pending · ')}
                <span className="queue-total">{data.open_count}</span>
              </h2>
              <span className="spacer" />
              <small>{tr('All time')}</small>
            </header>
            {data.attention.map((item) => {
              const left = Math.min(item.due_at, item.deadline) - board.now
              const waiting = item.status === 'retrying' && item.due_at < item.deadline
              return (
                <a className="attention-item" key={item.id} href={'#agents/' + item.id}>
                  <div>
                    <SessionBadge status={item.status} />
                    <code>{item.agent}</code>
                  </div>
                  <small>
                    {title(item.target)} ·{' '}
                    {item.status === 'needs_reconciliation'
                      ? tr('Check original receipt only')
                      : left > 0
                        ? duration(left) + (waiting ? tr(' to retry') : tr(' until expiry'))
                        : waiting
                          ? tr('Retry pending')
                          : tr(' expired, awaiting confirmation')}
                  </small>
                  <ChevronRight size={15} />
                </a>
              )
            })}
            {!data.attention.length && (
              <div className="clear-queue">
                <CircleCheck size={23} />
                <b>{tr('No pending sessions')}</b>
                <span>
                  {sandbox
                    ? tr('No sandbox retries pending')
                    : tr('No proposals, approvals or retries pending')}
                </span>
              </div>
            )}
            <div className="queue-links">
              {!sandbox && (
                <>
                  <a className="text-button" href={filter('needs_reconciliation')}>
                    {tr('Reconcile')}
                    <ArrowUpRight size={12} />
                  </a>
                  <a className="text-button" href={filter('awaiting_input')}>
                    {tr('Awaiting proposal')}
                    <ArrowUpRight size={12} />
                  </a>
                  <a className="text-button" href={filter('awaiting_approval')}>
                    {tr('Pending review')}
                    <ArrowUpRight size={12} />
                  </a>
                </>
              )}
              <a className="text-button" href={filter('retrying')}>
                {tr('Retrying')}
                <ArrowUpRight size={12} />
              </a>
            </div>
          </section>
        </div>
      </div>
      <p className="ops-scope">
        {sandbox
          ? tr('Session branches and regression tests only. Order sandboxes are excluded.')
          : tr('Live sessions only. Orders and sandbox branches are excluded.')}
        {tr(
          'Grouped by submission time and current status. Up to 12 items. Reconciliation comes first, then approvals, SDK proposals and retries.',
        )}
      </p>
    </>
  )
}
