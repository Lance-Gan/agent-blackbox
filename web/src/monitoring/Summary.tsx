import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  CalendarDays,
  ChevronDown,
  ClipboardList,
  Cpu,
  FlaskConical,
  Inbox,
  ShieldX,
  Zap,
  type LucideIcon,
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
        <i key={i} style={{ height: v ? Math.max(3, (v / max) * 28) : 2 }} className={v ? 'filled' : ''} />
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
        : ratio.toLocaleString('zh-CN', { style: 'percent', maximumFractionDigits: 1 })
  return (
    <span className="summary-ratio" title="占同一时段提交总数的比例">
      <svg viewBox="0 0 24 24" aria-hidden>
        <circle cx="12" cy="12" r="9.5" />
        <circle
          cx="12"
          cy="12"
          r="9.5"
          pathLength={100}
          strokeDasharray={ratio * 100 + ' 100'}
          transform="rotate(-90 12 12)"
        />
      </svg>
      <span>
        <span className="sr-only">占提交总数 </span>
        {value}
      </span>
    </span>
  )
}

type MetricProps = {
  icon: LucideIcon
  title: string
  tone: 'volume' | 'completed' | 'restricted' | 'session' | 'pending'
  count?: number
  href: string
  series?: Traffic
  all?: number
  current?: boolean
}

function Metric({ icon: Icon, title, tone, count, href, series, all, current }: MetricProps) {
  return (
    <a href={href} className={'summary-cell ' + tone}>
      <span className="summary-label">
        <span className="metric-symbol">
          <Icon size={15} />
        </span>
        {title}
        {current && <small>当前</small>}
        <ArrowUpRight size={13} />
      </span>
      <span className="summary-value">
        <strong>{count?.toLocaleString('zh-CN') ?? '—'}</strong>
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
  const suffix = period === '24h' ? '' : '?window=' + period
  const insights = '#operations' + (sessions ? '/sessions' : '') + suffix
  const sessionLink = '#operations/sessions' + suffix
  const destination = (state?: 'succeeded' | 'blocked') =>
    !data ? insights : sessions ? cohort(false, data, state ? { status: state } : {}) : records(data, state)
  return (
    <>
      <section
        className={'summary-grid ' + (sessions ? 'live-numbers' : '')}
        aria-label={sessions ? '业务会话统计' : '运行统计'}
      >
        <Metric
          tone="volume"
          icon={Activity}
          title={sessions ? '业务会话' : '订单任务'}
          href={sessions ? destination() : insights}
          series={data}
          count={all}
        />
        <Metric
          tone="completed"
          icon={CheckCircle2}
          title="执行成功"
          href={destination('succeeded')}
          count={data ? (data.counts.succeeded ?? 0) : undefined}
          all={all}
        />
        <Metric
          tone="restricted"
          icon={ShieldX}
          title="策略拦截"
          href={destination('blocked')}
          count={data ? (data.counts.blocked ?? 0) : undefined}
          all={all}
        />
        {sessions ? (
          <Metric tone="session" icon={Zap} title="执行单位" href={sessionLink} count={agents.data?.spent} />
        ) : (
          <Metric
            tone="session"
            icon={Cpu}
            title="Agent 会话"
            href={sessionLink}
            series={agents.data}
            count={agents.data ? total(agents.data.counts) : undefined}
          />
        )}
        {sessions ? (
          <Metric
            tone="pending"
            icon={Inbox}
            title="待处理"
            current
            href={sessionLink}
            count={agents.data?.open_count}
          />
        ) : (
          <Metric
            tone="pending"
            icon={Inbox}
            title="等待审批"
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
        <nav aria-label="总览范围">
          <a href={inWindow('#overview', period)} aria-current={!sessions ? 'page' : undefined}>
            <ClipboardList size={16} />
            订单任务
          </a>
          <a href={inWindow('#overview/sessions', period)} aria-current={sessions ? 'page' : undefined}>
            <Bot size={17} />
            Agent 会话
          </a>
        </nav>
        <span className="spacer" />
        <div className="inline-filter period-choice">
          <CalendarDays size={14} />
          <span>{windows[period]}</span>
          <ChevronDown size={14} />
          <select
            aria-label="统计时间范围"
            value={period}
            onChange={(event) => {
              location.hash = inWindow(location.hash || '#overview', event.target.value as OpsWindow)
            }}
          >
            {Object.entries(windows).map(([k, name]) => (
              <option key={k} value={k}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <a
          className="btn compact experiment-link"
          aria-label={me.mode === 'demo' ? '恢复演练' : '运行洞察'}
          href={
            me.mode === 'demo'
              ? '#simulation/drill'
              : inWindow(sessions ? '#operations/sessions' : '#operations', period)
          }
        >
          {me.mode === 'demo' ? <FlaskConical size={15} /> : <Activity size={15} />}
          <span>{me.mode === 'demo' ? '恢复演练' : '运行洞察'}</span>
          <ArrowRight size={14} />
        </a>
      </div>
      <ActivitySummary sessions={sessions} period={period} />
    </>
  )
}
