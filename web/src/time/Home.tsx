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
import { useApi, useRunSearch } from '../api'
import { canSubmit, money, runTitle, shortId, timeLabel } from '../format'
import { SessionBadge } from '../runtime/Inbox'
import { controllers, title } from '../runtime/model'
import { Empty, ErrorNote, Loading, Pager, StatusPill, useWorkspace } from '../ui'
import type { Run, RunCursor } from '../types'
import type { Branch } from '../../../sdk/typescript/src/simulation'
import type { SessionSummary } from '../../../sdk/typescript/src/runtime'
import { atUrl, branchUrl, forkUrl, simulations } from './model'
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

export function Trajectory({ fork = false }: { fork?: boolean }) {
  // Decorative cover only. Actual timelines below always come from the selected recording.
  return (
    <svg className="tm-motif" viewBox="0 0 268 190" fill="none" aria-hidden="true">
      {fork ? (
        <>
          {[46, 95, 144].map((y, i) => (
            <g key={y} stroke={['#9ef3de', '#aaa8fc', '#ffc39d'][i]}>
              <path
                d={`M0 95H93C144 95 140 ${y} 190 ${y}H270`}
                strokeWidth={1.6}
                strokeDasharray={i === 2 ? '5 5' : undefined}
              />
              <circle cx="206" cy={y} r="12" opacity=".35" />
              <circle cx="206" cy={y} r="5.5" fill="currentColor" />
            </g>
          ))}
          <path d="M93 25v142" stroke="#b5bdf6" strokeDasharray="3 5" />
          <rect
            x="82"
            y="84"
            width="22"
            height="22"
            rx="5"
            fill="#6059d6"
            stroke="#e3e3ff"
            transform="rotate(45 93 95)"
          />
          <circle cx="93" cy="95" r="4" fill="white" />
        </>
      ) : (
        <>
          <g transform="rotate(-22 149 90)" stroke="#969cfe">
            {[106, 83, 63, 51].map((r, i) => (
              <circle
                key={r}
                cx="149"
                cy="90"
                r={r}
                strokeWidth={i === 1 ? 6 : 1}
                opacity={i === 1 ? 0.7 : 0.44}
                strokeDasharray={i === 1 ? '1.5 6.5' : undefined}
              />
            ))}
            <path d="M96 27A83 83 0 0 1 224 55" strokeWidth={2.4} stroke="#d8c6ff" />
            <path d="M186 25H80" strokeWidth={1} strokeDasharray="2 4" />
            <circle cx="224" cy="55" r="5" fill="#e6e1ff" />
          </g>
          <path d="M30 91H262" stroke="#bfc7ff" strokeWidth={1.6} />
          {[66, 98, 149, 200, 232].map((x, i) => (
            <circle
              key={x}
              cx={x}
              cy="91"
              r={i === 2 ? 8 : 4.5}
              stroke="#e5e8ff"
              fill={i === 2 ? '#6655ea' : '#313455'}
              strokeWidth="2"
            />
          ))}
          <path d="M149 38V79M149 103v38" stroke="#bfc7ff" strokeDasharray="3 4" />
          <path d="M143 35H155L149 43Z" fill="#e4ddff" />
        </>
      )}
    </svg>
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
          <Trajectory />
          <span className="tm-kicker">
            <History size={16} />
            TIME MACHINE
          </span>
          <h2>回到一次决策发生的时刻</h2>
          <p>按事件查看当时的输入、权限判断和工具结果，选定快照后可以创建隔离分支。</p>
          <div>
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
        <div className="panel tm-paths">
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
