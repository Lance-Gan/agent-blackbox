import { useState } from 'react'
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Bot,
  ChartNoAxesCombined,
  CheckCircle2,
  ChevronRight,
  Clock3,
  FileClock,
  Gauge,
  History,
  Inbox,
  Layers3,
  Link2,
  ListChecks,
  Play,
  RefreshCcw,
  ShieldX,
  Terminal,
  Workflow,
  Zap,
} from 'lucide-react'
import type { AgentSession, SessionSummary } from '../../../sdk/typescript/src/runtime'
import type { SessionOperations } from '../../../sdk/typescript/src/insights'
import type { AuditEvent } from '../types'
import { useApi } from '../api'
import { canSubmit, clock, shortId, timeLabel } from '../format'
import { Callout, ErrorNote, Loading, useWorkspace } from '../ui'
import { atUrl, eventTitle, forkUrl, labError, phase } from '../time/model'
import { useSessionSearch } from '../time/search'
import { cohort, Sparkbars } from '../Operations'
import { activeSession, controllers, sessions, symbol, title, useCatalog, useSessionEvents } from './model'
import { SessionBadge } from './Inbox'
import { ToolGraph } from './ToolGraph'
import { ToolPanel, Result } from './Agents'
import { SessionControls } from './SessionControls'
import { DispatchStatus } from './RecordChange'
import './live.css'

const here = (id: string) => '#overview/sessions?focus=' + id

function Measures({ data }: { data: SessionOperations }) {
  const count = Object.values(data.counts).reduce((sum, n) => sum + n, 0)
  return (
    <section className="ops-strip panel live-numbers" aria-label="业务会话统计">
      <a href={cohort(false, data)} className="ops-main">
        <span>
          <ChartNoAxesCombined size={16} />
          业务会话 <small>24h</small>
        </span>
        <strong>{count.toLocaleString()}</strong>
        <Sparkbars buckets={data.buckets} />
        <ArrowUpRight size={15} />
      </a>
      <a href={cohort(false, data, { status: 'succeeded' })}>
        <span>
          <CheckCircle2 size={16} />
          执行成功 <small>24h</small>
        </span>
        <strong>{(data.counts.succeeded ?? 0).toLocaleString()}</strong>
        <ArrowUpRight size={15} />
      </a>
      <a href={cohort(false, data, { status: 'blocked' })}>
        <span>
          <ShieldX size={16} />
          策略拦截 <small>24h</small>
        </span>
        <strong>{(data.counts.blocked ?? 0).toLocaleString()}</strong>
        <ArrowUpRight size={15} />
      </a>
      <a href="#operations/sessions">
        <span>
          <Zap size={16} />
          执行单位 <small>24h</small>
        </span>
        <strong>{data.spent.toLocaleString()}</strong>
        <ArrowUpRight size={15} />
      </a>
      <a href="#operations/sessions">
        <span>
          <Inbox size={16} />
          待处理 <small>当前</small>
        </span>
        <strong>{data.open_count.toLocaleString()}</strong>
        <ArrowUpRight size={15} />
      </a>
    </section>
  )
}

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
        <h2>{active.length ? '跟踪一次工具调用' : '接入你的第一个 Agent'}</h2>
        <p>
          {demo
            ? '从商品查询开始，跟踪库存和运费如何成为预留依据。写入需要单独审批，可以在审批前取消。'
            : active.length
              ? '从已授权的工具选择目标。开始后可查看每一步的参数、结果与审批状态。'
              : '先在工具中心登记工具权限、规划方式和执行预算。授权后即可通过控制台或 SDK 发起会话。'}
        </p>
        <div className="button-row">
          {canSubmit(me.role) && active.length > 0 && (
            <button
              className="btn primary"
              disabled={board.policy.suspended}
              onClick={() => (demo ? launch('fulfillment', 'inventory.reserve') : launch())}
            >
              <Play size={15} />
              {demo ? '配置库存预留' : '发起会话'}
            </button>
          )}
          <a className="btn" href="#tools?tab=agents">
            查看授权
            <ArrowRight size={14} />
          </a>
        </div>
      </div>
      <aside>
        <h3>
          <Layers3 size={17} />
          工作区能力
        </h3>
        <dl>
          {[
            ['已启用 Agent', active.length],
            ['只读工具', data.tools.filter((t) => t.manifest.effect === 'read').length],
            ['写入工具', data.tools.filter((t) => t.manifest.effect === 'write').length],
            ['远程模型', data.remote_model ?? '未启用'],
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

function EventRail({ row, trail }: { row: AgentSession; trail: AuditEvent[] }) {
  const tail = trail.slice(-4)
  return (
    <nav className="live-rail" aria-label="最近会话事件">
      {tail.map((e) => (
        <a key={e.sequence} href={atUrl('session', row.id, e)} data-phase={phase(e)}>
          <span>
            <i />
            {clock(e.at)}
            <small>#{e.sequence}</small>
          </span>
          <b>{eventTitle(e)}</b>
        </a>
      ))}
    </nav>
  )
}

function LiveCard({ row, trail, error }: { row: AgentSession; trail?: AuditEvent[]; error: unknown }) {
  const [tool, inspect] = useState('')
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
    <section className="live-card panel" aria-label="会话执行监控">
      <header className="panel-head wrap">
        <h2>
          <Activity size={18} />
          实时执行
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
            时间回放
          </a>
          <a href={'#agents/' + row.id} className="btn compact">
            完整会话 <ArrowUpRight size={15} />
          </a>
        </div>
      </header>
      <div className="live-deck">
        <div className="live-visual">
          <div className="live-caption">
            <Bot size={18} />
            <span>{row.objective}</span>
            <code>{shortId(row.id)}</code>
          </div>
          <ToolGraph row={row} selected={tool || focused} onSelect={inspect} />
          {error != null ? (
            <ErrorNote error={error} />
          ) : trail ? (
            <EventRail row={row} trail={trail} />
          ) : (
            <div className="live-sync">正在同步最新事件</div>
          )}
        </div>
        <aside className="live-aside" aria-label="会话检查器">
          {tool ? (
            <>
              <button className="text-button" onClick={() => inspect('')}>
                <RefreshCcw size={14} />
                跟随执行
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
                    {activeSession(row.status) ? '当前步骤' : '最后一步'}
                  </h3>
                  <b>{title(focused)}</b>
                  <p>{row.pending?.rationale ?? (last ? eventTitle(last) : '等待执行器领取任务')}</p>
                </div>
              )}
              <section className="live-budget">
                <h3>
                  <Gauge size={17} />
                  执行预算<small>{controllers[row.model]}</small>
                </h3>
                {(
                  [
                    ['工具调用', row.count, limits.steps],
                    ['执行单位', row.spent, limits.units],
                  ] as const
                ).map(([label, value, max]) => (
                  <div className="rt-meter" key={label}>
                    <div>
                      {label}
                      <span className="spacer" />
                      <b>{value}</b> / {max}
                    </div>
                    <progress value={value} max={max} aria-label={label} />
                  </div>
                ))}
                <p>
                  模型请求 {row.model_calls} · 重试 {row.retries} · 接管 {row.recoveries}
                </p>
              </section>
              {canSubmit(me.role) && last && recorded && (
                <a className="text-button live-fork" href={forkUrl('session', row.id, last)}>
                  <Link2 size={15} />
                  从最新事件模拟 <ArrowRight size={14} />
                </a>
              )}
            </>
          )}
        </aside>
      </div>
    </section>
  )
}

function Monitor({ id }: { id: string }) {
  const path = sessions + '/' + id
  const current = useApi<AgentSession>(path, true, 5000)
  const row = current.data
  const events = useSessionEvents(path, row?.sandbox ? undefined : row)
  if (current.error) return <ErrorNote error={current.error} retry={() => void current.refetch()} />
  if (!row) return <Loading text="正在连接会话" />
  if (row.sandbox)
    return (
      <Callout>
        该会话属于沙箱分支。
        <a className="text-button" href={'#agents/' + row.id}>
          打开分支会话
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
          最近会话
        </h2>
        <span className="spacer" />
        <a className="text-button" href={cohort(false)}>
          查看全部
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
              <b>{row.spent} 单位</b>
              <small>{row.count} 次调用</small>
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
          待处理<span className="queue-total">{data.open_count}</span>
        </h2>
        <span className="spacer" />
        <a className="text-button" href="#operations/sessions">
          运行洞察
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
              ? '仅查回执'
              : item.status === 'retrying'
                ? '预计重试 ' + clock(item.due_at)
                : '截止 ' + clock(Math.min(item.due_at, item.deadline), true)}
          </small>
          <ChevronRight size={15} />
        </a>
      ))}
      {!data.attention.length && (
        <div className="clear-queue">
          <CheckCircle2 size={23} />
          <b>暂无待处理会话</b>
          <span>审批、控制器提议、重试和回执核对会显示在这里。</span>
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
      <Measures data={data} />
      {current ? <Monitor id={current} key={current} /> : <NoSessions />}
      {rows.length > 0 && (
        <div className="live-bottom">
          <SessionList rows={rows} current={current} />
          <Pending data={data} />
        </div>
      )}
      <p className="ops-scope">
        <Clock3 size={13} /> 仅统计业务会话，按近 24 小时提交时间归组。待处理包含全部时间。
        <a className="text-button" href="#operations/sandbox">
          查看沙箱会话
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
        会话标识无效。
        <a href="#overview/sessions" className="text-button">
          返回最新会话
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
  if (!data.data || !recent.data) return <Loading text="正在加载业务会话" />
  return (
    <Workplace
      key={focus ?? (recent.data.items.length || data.data.attention.length ? 'ready' : 'empty')}
      data={data.data}
      rows={recent.data.items}
      focus={focus ?? undefined}
    />
  )
}
