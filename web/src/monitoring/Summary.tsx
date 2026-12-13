import { tr, locale } from '../i18n'
import {
  Activity,
  ArrowRight,
  Bot,
  CalendarDays,
  ChevronDown,
  ClipboardList,
  FlaskConical,
} from 'lucide-react'
import { useApi } from '../api'
import { ErrorNote, useWorkspace } from '../ui'
import { currentWindow, inWindow, cohort, records, windows } from '../Operations'
import type { Operations, OpsWindow } from '../types'
import type { SessionOperations } from '../../../sdk/typescript/src/insights'

type Traffic = Pick<SessionOperations, 'counts' | 'buckets'>

const total = (counts: Traffic['counts']) => Object.values(counts).reduce((sum, n) => sum + n, 0)

// Each bar is one server bucket. An empty period has no synthetic activity.
function Bars({ series }: { series: Traffic }) {
  const amounts = series.buckets.map((bucket) => total(bucket.counts))
  const max = Math.max(1, ...amounts)
  return (
    <span className="summary-bars" aria-hidden>
      {amounts.map((v, i) => (
        <i key={i} style={{ height: v ? Math.max(4, (v / max) * 16) : 2 }} className={v ? 'filled' : ''} />
      ))}
    </span>
  )
}

function Share({ count, all }: { count: number; all: number }) {
  const ratio = count / all
  const value =
    ratio > 0 && ratio < 0.001
      ? '<0.1%'
      : ratio < 1 && ratio > 0.999
        ? '>99.9%'
        : ratio.toLocaleString(locale(), { style: 'percent', maximumFractionDigits: 1 })
  return (
    <span className="summary-ratio" title={tr('Share of all submissions in this time window')}>
      <span>
        <span className="sr-only">{tr('Share of submissions ')}</span>
        {value}
      </span>
    </span>
  )
}

type MetricProps = {
  compact: string
  title: string
  tone: 'volume' | 'completed' | 'restricted' | 'session' | 'pending'
  count?: number
  href: string
  series?: Traffic
  all?: number
  current?: boolean
}

function Metric({ title, compact, tone, count, href, series, all, current }: MetricProps) {
  return (
    <a href={href} className={'summary-cell ' + tone} title={title}>
      <span className="summary-label">
        <span className="metric-long">{title}</span>
        <span className="metric-short">{locale() === 'en' ? compact : title}</span>
        {current && <small>{tr('Now')}</small>}
      </span>
      <span className="summary-value">
        <strong>{count?.toLocaleString(locale()) ?? '—'}</strong>
        {series && <Bars series={series} />}
        {count !== undefined && !!all && <Share all={all} count={count} />}
      </span>
    </a>
  )
}

function ActivitySummary({ sessions, period }: { sessions: boolean; period: OpsWindow }) {
  const { board } = useWorkspace()
  const orders = useApi<Operations>('/v1/operations?window=' + period, !sessions, 30_000)
  const agents = useApi<SessionOperations>(
    '/v1/runtime/operations?window=' + period + '&sandbox=false',
    true,
    15_000,
  )
  const data = sessions ? agents.data : orders.data
  const all = data ? total(data.counts) : undefined
  const insights = inWindow(sessions ? '#operations/sessions' : '#operations', period)
  const sessionLink = inWindow('#operations/sessions', period)
  const destination = (state?: 'succeeded' | 'blocked') =>
    !data ? insights : sessions ? cohort(false, data, state ? { status: state } : {}) : records(data, state)
  return (
    <>
      <section
        className={'summary-grid ' + (sessions ? 'live-numbers' : '')}
        aria-label={sessions ? tr('Live session metrics') : tr('Run metrics')}
      >
        <Metric
          tone="volume"
          compact={sessions ? 'Sessions' : 'Orders'}
          title={sessions ? tr('Live sessions') : tr('Live orders')}
          href={sessions ? destination() : insights}
          series={data}
          count={all}
        />
        <Metric
          tone="completed"
          compact={'Verified'}
          title={tr('Verified runs')}
          href={destination('succeeded')}
          count={data ? (data.counts.succeeded ?? 0) : undefined}
          all={all}
        />
        <Metric
          tone="restricted"
          compact={'Blocked'}
          title={tr('Policy block')}
          href={destination('blocked')}
          count={data ? (data.counts.blocked ?? 0) : undefined}
          all={all}
        />
        {sessions ? (
          <Metric
            tone="session"
            compact={sessions ? 'Units' : 'Sessions'}
            title={tr('Execution units')}
            href={sessionLink}
            count={agents.data?.spent}
          />
        ) : (
          <Metric
            tone="session"
            compact={sessions ? 'Units' : 'Sessions'}
            title={tr('Agent sessions')}
            href={sessionLink}
            series={agents.data}
            count={agents.data ? total(agents.data.counts) : undefined}
          />
        )}
        {sessions ? (
          <Metric
            tone="pending"
            compact={'Pending'}
            title={tr('Pending')}
            current
            href={sessionLink}
            count={agents.data?.open_count}
          />
        ) : (
          <Metric
            tone="pending"
            compact={'Pending'}
            title={tr('Awaiting review')}
            current
            href="#approvals"
            count={board.pending_count + board.session_pending}
          />
        )}
      </section>
      {!sessions && orders.error && <ErrorNote error={orders.error} retry={() => void orders.refetch()} />}
      {agents.error && <ErrorNote error={agents.error} retry={() => void agents.refetch()} />}
    </>
  )
}

export function OverviewSwitch({ sessions }: { sessions: boolean }) {
  const { me } = useWorkspace()
  const period = currentWindow()
  return (
    <>
      <div className="overview-choose">
        <nav aria-label={tr('Overview scope')}>
          <a href={inWindow('#overview', period)} aria-current={!sessions ? 'page' : undefined}>
            <ClipboardList size={16} />
            {tr('Orders')}
          </a>
          <a href={inWindow('#overview/sessions', period)} aria-current={sessions ? 'page' : undefined}>
            <Bot size={17} />
            {locale() === 'en' ? 'Sessions' : tr('Agent sessions')}
          </a>
        </nav>

        <div className="inline-filter period-choice">
          <CalendarDays size={14} />
          <span>{windows()[period]}</span>
          <ChevronDown size={14} />
          <select
            aria-label={tr('Reporting window')}
            value={period}
            onChange={(event) => {
              location.hash = inWindow(location.hash || '#overview', event.target.value as OpsWindow)
            }}
          >
            {Object.entries(windows()).map(([k, name]) => (
              <option key={k} value={k}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <ActivitySummary sessions={sessions} period={period} />
        <a
          className="btn compact experiment-link"
          aria-label={me.mode === 'demo' ? tr('Recovery drill') : tr('Run insights')}
          href={
            me.mode === 'demo'
              ? '#simulation/drill'
              : inWindow(sessions ? '#operations/sessions' : '#operations', period)
          }
        >
          {me.mode === 'demo' ? <FlaskConical size={15} /> : <Activity size={15} />}
          <span>{me.mode === 'demo' ? tr('Recovery drill') : tr('Run insights')}</span>
          <ArrowRight size={14} />
        </a>
      </div>
    </>
  )
}
