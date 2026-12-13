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
    const hint = order ? row.intent.agent : controllers[row.model]
    const activity = order
      ? row.intent.amount_cents
        ? money(row.intent.amount_cents)
        : '—'
      : row.count + ' 次调用'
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
            {row.sandbox && <span className="badge violet">沙箱</span>}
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
          {fork && (present && canSubmit(me.role) ? '配置分支' : '查看历史')}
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
          {fork ? '选择实验来源' : '历史记录'}
        </h2>
        <div className="segmented" role="group" aria-label="记录类型">
          <button
            aria-pressed={kind === 'order'}
            onClick={() => {
              choose('order')
              reset()
              search('')
            }}
          >
            订单任务
          </button>
          <button
            aria-pressed={kind === 'session'}
            onClick={() => {
              choose('session')
              reset()
              search('')
            }}
          >
            Agent 会话
          </button>
        </div>
        <span className="spacer" />
        <div className="search-field">
          <Search size={15} />
          <input
            type="search"
            maxLength={128}
            value={query}
            aria-label="搜索历史记录"
            placeholder={kind === 'order' ? '订单号、Agent 或运行 ID' : '会话、工具、SKU 或任务目标'}
            onChange={(e) => {
              search(e.target.value)
              reset()
            }}
          />
        </div>
        <label className="tm-scope">
          <ListFilter size={15} />
          <select
            aria-label="记录环境"
            value={scope}
            onChange={(e) => {
              filter(e.target.value)
              reset()
            }}
          >
            <option value="all">全部环境</option>
            <option value="live">业务执行</option>
            <option value="sim">沙箱</option>
          </select>
        </label>
      </header>
      {page.error ? (
        <ErrorNote error={page.error} retry={() => void page.refetch()} />
      ) : page.isPending || !page.data ? (
        <Loading />
      ) : !page.data.items.length ? (
        <Empty title={query ? '没有匹配的记录' : '当前条件下暂无执行记录'}>
          {!!canSubmit(me.role) && (
            <button className="btn" onClick={() => (kind === 'order' ? create() : launch())}>
              {kind === 'order' ? '创建订单任务' : '发起 Agent 会话'}
            </button>
          )}
        </Empty>
      ) : (
        <>
          <div className="tm-record headings">
            <span />
            <span>执行对象</span>
            <span>{kind === 'order' ? 'Agent' : '规划方式'} / 提交人</span>
            <span>{kind === 'order' ? '金额' : '进度'}</span>
            <span>当前状态</span>
            <span>发起时间</span>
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
  if (!trace.data) return <Loading text="正在读取事件索引" />
  const entries = trace.data.slice(-6)
  if (!entries.length) return null
  return (
    <section className="recording-strip" aria-label="快速定位历史事件">
      <header>
        <b>{run.intent.order_id}</b>
        <span>
          {trace.data.length > entries.length ? '最近 ' : ''}
          {entries.length} 条事件
        </span>
        <span className="spacer" />
        <span>按记录顺序</span>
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
          <h2>回到一次决策发生的时刻</h2>
          <p>按事件查看当时的输入、权限判断和工具结果，选定快照后可以创建隔离分支。</p>
          <div className="instrument-actions">
            {interesting && (
              <a className="btn primary" href={atUrl('order', interesting.id)}>
                <Play size={14} />
                回放 {interesting.intent.order_id}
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
              <b>回看工具调用</b>
              <small>过去 24 小时 · {board.session_count} 次业务会话</small>
            </div>
            <ArrowRight size={16} />
          </a>
          {branch ? (
            <a href={branchUrl(branch.id)}>
              <span className="icon-tile blue">
                <RotateCcw size={18} />
              </span>
              <div>
                <b>最近分支 · {branch.label}</b>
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
                <b>试验另一条路径</b>
                <small>调整额度、预算或注入故障</small>
              </div>
              <ArrowRight size={16} />
            </a>
          )}
          <a href="#lab">
            <span className="icon-tile green">
              <FlaskConical size={18} />
            </span>
            <div>
              <b>评估实验室</b>
              <small>把订单快照加入模型回归测试</small>
            </div>
            <ChartNoAxesCombined size={17} />
          </a>
        </div>
      </div>
      <RecordingPicker />
    </>
  )
}
