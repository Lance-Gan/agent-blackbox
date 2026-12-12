import { useState } from 'react'
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Bot,
  ChevronDown,
  ChevronRight,
  CircleCheckBig,
  ClipboardList,
  Clock3,
  Database,
  Download,
  FlaskConical,
  History,
  Layers,
  ListFilter,
  Network,
  Search,
  ShieldX,
} from 'lucide-react'
import { useRunSearch, useRun, useTrace } from './api'
import {
  active,
  agentLabel,
  clock,
  duration,
  events,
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
import { Inspector, Replay, RunActions, TraceGraph, snapshotAt } from './trace'
import { CaseFromRun } from './SuiteLibrary'
import type { Case, Run, RunCursor } from './types'

function Metrics() {
  const { board } = useWorkspace()
  const counts = board.stats
  const total = Object.values(counts).reduce((sum, v) => sum + v, 0)
  const items = [
    { label: '任务总数', icon: Layers, value: total, color: 'violet', href: '#runs', caption: '近 24 小时' },
    {
      label: '执行成功',
      icon: CircleCheckBig,
      value: counts.succeeded ?? 0,
      color: 'green',
      href: '#runs?status=succeeded',
      caption: '近 24 小时',
    },
    {
      label: '等待审批',
      icon: Clock3,
      value: board.pending_count,
      color: 'amber',
      href: '#approvals',
      caption: '当前待办',
    },
    {
      label: '策略拦截',
      icon: ShieldX,
      value: counts.blocked ?? 0,
      color: 'red',
      href: '#runs?status=blocked',
      caption: '近 24 小时',
    },
  ]
  return (
    <section className="metrics" aria-label="运行统计">
      {items.map(({ label, icon: Icon, value, color, href, caption }) => (
        <a key={label} className="metric" href={href} title={label + ' · ' + caption + '，不含沙箱'}>
          <span className={'icon-tile ' + color}>
            <Icon size={20} />
          </span>
          <span className="metric-copy">
            <span>{label}</span>
            <b>{value.toLocaleString()}</b>
          </span>
          <small>{caption}</small>
          <ArrowUpRight size={15} className="metric-arrow" />
        </a>
      ))}
    </section>
  )
}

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
  if (!rows.length) return <Empty title="没有符合条件的运行记录" />
  return (
    <div className="scroll-table">
      <table className={'runs-table' + (compact ? ' compact-table' : '')}>
        <thead>
          <tr>
            <th>任务 / 订单</th>
            <th>执行主体</th>
            <th>金额</th>
            <th>状态</th>
            {!compact && <th>耗时</th>}
            <th>发起时间</th>
            <th aria-label="操作" />
          </tr>
        </thead>
        <tbody>
          {rows.map((run) => (
            <tr
              key={run.id}
              className={run.id === pinned ? 'selected' : ''}
              onClick={() => (setPinned ? setPinned(run.id) : (location.hash = 'runs/' + run.id))}
            >
              <td>
                <button
                  className="table-title"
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
                      {tools[run.intent.tool]}
                      {run.sandbox && <em>沙箱</em>}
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
                <a
                  className="icon-button"
                  aria-label={'查看 ' + run.intent.order_id + ' 详情'}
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
  const recent = trace.data?.at(-1)
  return (
    <section className="panel watch">
      <header className="panel-head">
        <h2>
          <Network size={18} />
          执行追踪
        </h2>
        {onPick && (
          <div className="run-picker">
            <span>{runTitle(run)}</span>
            <ChevronDown size={14} />
            <select aria-label="切换追踪任务" value={run.id} onChange={(e) => onPick(e.target.value)}>
              {(board.runs.some((r) => r.id === run.id) ? board.runs : [run, ...board.runs]).map((r) => (
                <option key={r.id} value={r.id}>
                  {runTitle(r) + ' · ' + shortId(r.id) + (r.sandbox ? ' · 沙箱' : '')}
                </option>
              ))}
            </select>
          </div>
        )}
        {run.sandbox && <span className="badge violet">沙箱</span>}
        {!detail && <StatusPill status={run.status} />}
        <span className="spacer" />
        <button className="btn compact" onClick={onReplay}>
          <History size={15} />
          时间回放
        </button>
      </header>
      <div className="watch-grid">
        <TraceGraph key={run.id} run={run} trace={trace.data ?? []} />
        <Inspector run={run} />
      </div>
      {trace.error ? (
        <ErrorNote error={trace.error} retry={() => void trace.refetch()} />
      ) : (
        <footer className="pulse-line">
          <Activity size={15} />
          <code>{recent ? clock(recent.at) : clock(run.created_at)}</code>
          <span>{recent ? events[recent.kind] || recent.kind : '接收任务'}</span>
          <span className="event-key">{recent?.kind ?? 'run.queued'}</span>
          <span className="spacer" />
          <a href={'#runs/' + run.id + '/replay'}>
            {trace.data?.length ?? 0} 条事件
            <ChevronRight size={14} />
          </a>
        </footer>
      )}
    </section>
  )
}

export function OverviewPage({ pinned, setPinned }: { pinned?: string; setPinned: (id: string) => void }) {
  const { board, create, me } = useWorkspace()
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
    <>
      <Metrics />
      {pinned && !newest && byId.error ? (
        <ErrorNote error={byId.error} retry={() => void byId.refetch()} />
      ) : pinned && !current ? (
        <Loading text="正在获取所选任务" />
      ) : current ? (
        <Watch
          run={current}
          onPick={focus}
          onReplay={() => {
            location.hash = 'runs/' + current.id + '/replay'
          }}
        />
      ) : (
        <section className="panel">
          <Empty title="还没有运行任务">
            {(me.role === 'admin' || me.role === 'operator') && (
              <button className="btn primary" onClick={create}>
                新建任务
              </button>
            )}
          </Empty>
        </section>
      )}
      <section className="panel">
        <header className="panel-head">
          <h2>最近运行</h2>
          <div className="inline-filter">
            <ListFilter size={14} />
            <span>{mode === 'all' ? '全部任务' : mode === 'active' ? '进行中' : '沙箱'}</span>
            <ChevronDown size={13} />
            <select
              aria-label="筛选最近运行"
              value={mode}
              onChange={(e) => setMode(e.target.value as typeof mode)}
            >
              <option value="all">全部任务</option>
              <option value="active">进行中</option>
              <option value="sandbox">沙箱</option>
            </select>
          </div>
          <span className="spacer" />
          <a className="text-button" href="#runs">
            查看全部
            <ArrowRight size={14} />
          </a>
        </header>
        <RunTable rows={rows.slice(0, 6)} compact pinned={current?.id} setPinned={focus} />
      </section>
    </>
  )
}

export function RunsPage() {
  const initial = new URLSearchParams(location.hash.split('?')[1]).get('status') ?? ''
  const [status, setStatus] = useState(initial)
  const [env, setEnv] = useState('')
  const [history, setHistory] = useState<RunCursor[]>([])
  const [filter, setFilter] = useState('')
  const limit = 25
  const runs = useRunSearch(filter, limit, status, env ? env === 'true' : undefined, history.at(-1))
  const rows = runs.data?.items ?? []
  const next = runs.data?.next_cursor
  const offset = history.length * limit
  return (
    <section className="panel">
      <header className="panel-head wrap">
        <h2>全部运行</h2>
        <span className="spacer" />
        <div className="search-field">
          <Search size={15} />
          <input
            type="search"
            value={filter}
            maxLength={128}
            aria-label="搜索全部运行"
            placeholder="搜索全部订单或任务"
            onChange={(e) => {
              setHistory([])
              setFilter(e.target.value)
            }}
          />
        </div>
        <select
          className="compact-select"
          aria-label="运行状态"
          value={status}
          onChange={(e) => {
            setHistory([])
            setStatus(e.target.value)
          }}
        >
          <option value="">所有状态</option>
          {Object.entries(statuses).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <select
          className="compact-select"
          aria-label="执行环境"
          value={env}
          onChange={(e) => {
            setHistory([])
            setEnv(e.target.value)
          }}
        >
          <option value="">所有环境</option>
          <option value="false">业务执行</option>
          <option value="true">沙箱</option>
        </select>
        <button className="btn compact" disabled={!rows.length} onClick={() => exportJson('runs', rows)}>
          <Download size={15} />
          导出本页
        </button>
      </header>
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
  const replay = location.hash.endsWith('/replay')
  const [index, setIndex] = useState(0)
  const point =
    trace.data && !trace.error ? snapshotAt(trace.data, replay ? index : trace.data.length - 1) : undefined
  if (error) return <ErrorNote error={error} retry={() => void refetch()} />
  if (!run) return <Loading />
  return (
    <>
      <div className="section-toolbar">
        <a className="text-button muted" href={replay ? '#runs/' + id : '#runs'}>
          <ArrowLeft size={15} />
          {replay ? '实时详情' : '所有运行'}
        </a>
        <h2>{runTitle(run)}</h2>
        {!replay && <StatusPill status={run.status} />}
        <span className="spacer" />
        {!replay && <RunActions run={run} point={point} />}
        <CaseFromRun run={run} point={point} onPrepare={onPrepare} />
        <button
          className="btn compact"
          disabled={!trace.data}
          onClick={() => exportJson(id, { run, events: trace.data })}
        >
          <Download size={15} />
          导出记录
        </button>
      </div>
      {replay ? (
        trace.error ? (
          <ErrorNote error={trace.error} />
        ) : (
          <Replay run={run} trace={trace.data ?? []} index={index} setIndex={setIndex} point={point} />
        )
      ) : (
        <>
          <Watch
            run={run}
            detail
            onReplay={() => {
              location.hash = 'runs/' + id + '/replay'
            }}
          />
          <div className="two-up">
            <section className="panel pad">
              <h2>任务信息</h2>
              <Fields
                rows={[
                  [
                    '运行 ID',
                    <span className="copy-label">
                      <code title={run.id}>{shortId(run.id)}</code>
                      <CopyButton value={run.id} />
                    </span>,
                  ],
                  ['发起时间', clock(run.created_at, true)],
                  ['主体', run.submitter],
                  ['任务说明', run.intent.reason],
                  ['模型', String(run.usage?.model ?? run.model)],
                  ['工具', run.intent.tool],
                  ['策略结果', explain(run.error ?? run.decision?.rule)],
                  ['故障注入', faults[run.fault]],
                  ['重试次数', run.retries],
                  ...(run.source_run
                    ? [
                        [
                          '原始记录',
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
              <h2>输入与输出</h2>
              <Json label="输入参数" value={run.intent} />
              <Json
                label={run.output ? '核验结果' : '当前执行结果'}
                value={run.output ?? run.receipt ?? run.simulation ?? run.decision ?? { error: run.error }}
              />
            </section>
          </div>
        </>
      )}
    </>
  )
}
