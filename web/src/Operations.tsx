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

export const windows: Record<OpsWindow, string> = { '1h': '近 1 小时', '24h': '近 24 小时', '7d': '近 7 天' }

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
        提交时间　{clock(period.start, true)} 至 {clock(period.end, true)}（不含结束时间）
      </span>
      <button className="icon-button tiny" aria-label="清除时间范围" onClick={clear}>
        <X size={15} />
      </button>
    </div>
  )
}

type Label = Status | SessionStatus
type DisplayCounts = Partial<Record<Label, number>>
const names: Record<Label, string> = { ...statuses, awaiting_input: '等待提议' }
const palette: Record<Label, string> = { ...tones, awaiting_input: 'violet' }
function total(counts: Counts | DisplayCounts) {
  return Object.values(counts).reduce((sum, n) => sum + n, 0)
}
const order = Object.keys(names) as Label[]
export function AttentionQueue({ data, compact = false }: { data: Operations; compact?: boolean }) {
  const { board } = useWorkspace()
  return (
    <section className="panel attention">
      <header className="panel-head">
        <h2>
          <Inbox size={18} />
          待处理 <span className="queue-total">{data.open_count + board.session_pending}</span>
        </h2>
        <span className="spacer" />
        {compact ? (
          <a href="#operations" className="text-button">
            运行洞察
            <ArrowRight size={14} />
          </a>
        ) : (
          <small>所有时间 · 最多 12 条</small>
        )}
      </header>
      {board.session_pending > 0 && (
        <a className="attention-item" href="#approvals">
          <div>
            <span className="badge amber">待审批</span>
            <b>{board.session_pending} 次工具写入</b>
          </div>
          <small>打开 Agent 审批队列</small>
          <ChevronRight size={16} />
        </a>
      )}
      {!data.attention.length && !board.session_pending && (
        <div className="clear-queue">
          <CircleCheck size={25} />
          <b>已处理完毕</b>
          <span>暂无待核对、待审批或重试中的业务</span>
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
                  ? '已到期，等待执行器确认'
                  : duration(left) + ' 后到期'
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
              {statuses[state]}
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
          状态构成
        </h2>
        <span className="spacer" />
        <small>{windows[data.window]}</small>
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
            <b>{(active?.count ?? n).toLocaleString()}</b>
            <small>{active ? names[active.key] : '全部提交'}</small>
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
              <span>{names[key]}</span>
              <b>{count.toLocaleString()}</b>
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
  const noun = 'sandbox' in data ? '次会话' : '次运行'
  const [selected, select] = useState<number>()
  const peak = Math.max(1, ...data.buckets.map((b) => total(b.counts)))
  const active = selected === undefined ? series : series.buckets[selected]
  const visible = order.filter((s) => series.counts[s])
  function describe(b: Period & { counts: DisplayCounts }) {
    return (
      timeLabel(b.start) +
      ' – ' +
      timeLabel(b.end) +
      '，' +
      total(b.counts) +
      ' ' +
      noun +
      visible
        .filter((s) => b.counts[s])
        .map((s) => '，' + names[s] + ' ' + b.counts[s])
        .join('')
    )
  }
  return (
    <section className="panel traffic-chart">
      <header className="panel-head wrap">
        <h2>提交分布</h2>
        <small>按任务当前状态分组</small>
        <span className="spacer" />
        <a href={toRows(data)} className="text-button">
          查看明细 <ArrowRight size={14} />
        </a>
      </header>
      <div className="traffic-body">
        <div className="traffic-caption">
          <strong>
            {total(active.counts).toLocaleString()} {noun}
          </strong>
          <span>
            {timeLabel(active.start)} – {timeLabel(active.end)}
          </span>
        </div>
        <div className="traffic-interval">
          每格 {data.window === '1h' ? '2 分 30 秒' : data.window === '7d' ? '7 小时' : '1 小时'} ·
          按提交量显示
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
              data-amount={total(b.counts).toLocaleString('zh-CN', {
                notation: 'compact',
                maximumFractionDigits: 1,
              })}
              aria-label={describe(b) + '，查看区间明细'}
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
                  ? new Date(t).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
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
                {names[s]} <b>{active.counts[s] ?? 0}</b>
              </a>
            ))
          ) : (
            <span>此时间范围内暂无提交</span>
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
    { key: 'orders', label: '订单任务', Icon: Boxes, href: '#operations' },
    { key: 'sessions', label: '业务会话', Icon: Cpu, href: '#operations/sessions' },
    { key: 'sandbox', label: '沙箱会话', Icon: FlaskConical, href: '#operations/sandbox' },
  ]
  return (
    <>
      <div className="section-toolbar ops-toolbar">
        <div className="ops-switch" role="group" aria-label="洞察对象">
          {options.map(({ key, label, Icon, href }) => (
            <a key={key} href={inWindow(href, window)} aria-current={kind === key ? 'page' : undefined}>
              <Icon size={16} />
              {label}
            </a>
          ))}
        </div>
        <span className="spacer" />
        <div className="segmented" role="group" aria-label="洞察时间范围">
          {(Object.keys(windows) as OpsWindow[]).map((key) => (
            <button
              key={key}
              aria-pressed={window === key}
              onClick={() => {
                location.hash = inWindow(location.hash, key)
              }}
            >
              {windows[key]}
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
            提交总数 <ArrowUpRight size={14} />
          </small>
          <strong>{total(data.counts)}</strong>
        </a>
        <a href={records(data, 'succeeded')}>
          <small>
            已核验完成 <ArrowUpRight size={14} />
          </small>
          <strong>{data.counts.succeeded ?? 0}</strong>
        </a>
        <div>
          <small>完成平均耗时 · 含等待</small>
          <strong>{data.mean_completion_ms === null ? '—' : duration(data.mean_completion_ms)}</strong>
        </div>
        <div>
          <small>
            <TimerReset size={14} />
            累计重试次数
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
                Agent 运行量
              </h2>
              <span className="spacer" />
              <small>按提交量显示前 12 名</small>
            </header>
            {data.agents.length ? (
              <div className="scroll-table">
                <table>
                  <thead>
                    <tr>
                      <th>执行主体</th>
                      <th>提交</th>
                      <th>成功</th>
                      <th>拦截</th>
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
              <Empty title="暂无 Agent 活动" />
            )}
          </section>
        </div>
        <div className="ops-stack">
          <Distribution data={data} />
          <AttentionQueue data={data} />
        </div>
      </div>
      <p className="ops-scope">趋势按非沙箱订单的提交时间统计。待处理队列包含所有时间的订单与会话审批。</p>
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
      <section className="ops-measures panel session-measures" aria-label="会话统计">
        <a href={records()}>
          <small>
            {sandbox ? '沙箱' : '业务'}会话 <ArrowUpRight size={14} />
          </small>
          <strong>{total(data.counts).toLocaleString()}</strong>
        </a>
        <a href={records({ status: 'succeeded' })}>
          <small>
            目标已完成 <ArrowUpRight size={14} />
          </small>
          <strong>{data.counts.succeeded ?? 0}</strong>
        </a>
        <div>
          <small>完成平均耗时 · 含等待</small>
          <strong>{data.mean_completion_ms === null ? '—' : duration(data.mean_completion_ms)}</strong>
        </div>
        <div>
          <small>工具消耗 · 单位</small>
          <strong>{data.spent.toLocaleString()}</strong>
        </div>
      </section>
      <div className="ops-grid">
        <div className="ops-stack">
          <TrafficChart data={data} key={window + String(sandbox)} />
          <section className="panel ops-targets">
            <header className="panel-head wrap">
              <h2>
                <Layers3 size={17} />
                目标工具与 Agent
              </h2>
              <span className="spacer" />
              <small>按提交量显示前 12 组</small>
            </header>
            {data.targets.length ? (
              <>
                <div className="ops-target-head">
                  <span>工具 / Agent</span>
                  <span>提交</span>
                  <span>成功</span>
                  <span>拦截</span>
                  <span>单位</span>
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
                        <small>提交</small>
                        {row.count}
                      </span>
                      <span>
                        <small>成功</small>
                        {row.succeeded}
                      </span>
                      <span>
                        <small>拦截</small>
                        {row.blocked}
                      </span>
                      <span>
                        <small>单位</small>
                        {row.spent.toLocaleString()}
                      </span>
                      <ChevronRight size={15} />
                    </a>
                  )
                })}
              </>
            ) : (
              <Empty title={sandbox ? '尚无沙箱会话' : '尚无业务会话'}>
                <a href={sandbox ? '#simulation/new' : '#agents'} className="text-button">
                  {sandbox ? '设置分支实验' : '查看 Agent'}
                  <ArrowRight size={14} />
                </a>
              </Empty>
            )}
          </section>
          <section className="panel ops-planner">
            <header className="panel-head">
              <h2>
                <Network size={17} />
                规划方式
              </h2>
              <span className="spacer" />
              <small>按会话量分布</small>
            </header>
            {data.controllers.length ? (
              data.controllers.map((row) => (
                <a key={row.model} href={records({ model: row.model })}>
                  <div>
                    <b>{controllers[row.model]}</b>
                    <small>
                      {row.count} 次 · {row.spent.toLocaleString()} 单位
                    </small>
                  </div>
                  <div>
                    <span className="ops-planner-bar">
                      <i style={{ width: (100 * row.count) / total(data.counts) + '%' }} />
                    </span>
                    <small>
                      完成 {row.succeeded} · 拦截 {row.blocked} · 失败 {row.failed}
                    </small>
                  </div>
                  <strong>{Math.round((100 * row.count) / total(data.counts))}%</strong>
                  <ArrowUpRight size={15} />
                </a>
              ))
            ) : (
              <Empty title="此时段暂无规划记录" />
            )}
          </section>
        </div>
        <div className="ops-stack">
          <Distribution data={data} />
          <section className="panel ops-queue">
            <header className="panel-head">
              <h2>
                <Activity size={17} />
                执行队列
              </h2>
              <span className="spacer" />
              <small>当前</small>
            </header>
            <div className="ops-health">
              <div>
                <small>可领取步骤</small>
                <strong>{data.due_count}</strong>
              </div>
              <div>
                <small>最长排队时长</small>
                <strong className={data.queue_lag_ms > 30000 ? 'delayed' : ''}>
                  {data.due_count ? duration(data.queue_lag_ms) : '—'}
                </strong>
              </div>
            </div>
            <div className="ops-rates">
              <small>{windows[window]}的提交累计</small>
              <div>
                重试次数<b>{data.retries}</b>
              </div>
              <div>
                租约接管<b>{data.recoveries}</b>
              </div>
              {!sandbox && (
                <div title="调用发出前计入，包含可能中断的轮次">
                  远程规划预留轮次<b>{data.model_calls}</b>
                </div>
              )}
            </div>
          </section>
          <section className="panel attention ops-waits">
            <header className="panel-head wrap">
              <h2>
                <Inbox size={17} />
                待处理 <span className="queue-total">{data.open_count}</span>
              </h2>
              <span className="spacer" />
              <small>所有时间</small>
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
                      ? '仅核对原回执'
                      : left > 0
                        ? duration(left) + (waiting ? ' 后重试' : ' 后到期')
                        : waiting
                          ? '等待重试'
                          : '到期，等待确认'}
                  </small>
                  <ChevronRight size={15} />
                </a>
              )
            })}
            {!data.attention.length && (
              <div className="clear-queue">
                <CircleCheck size={23} />
                <b>暂无待处理会话</b>
                <span>{sandbox ? '暂无等待重试的沙箱分支' : '没有待提议、待审批或等待重试的会话'}</span>
              </div>
            )}
            <div className="queue-links">
              {!sandbox && (
                <>
                  <a className="text-button" href={filter('needs_reconciliation')}>
                    待核对
                    <ArrowUpRight size={12} />
                  </a>
                  <a className="text-button" href={filter('awaiting_input')}>
                    等待提议
                    <ArrowUpRight size={12} />
                  </a>
                  <a className="text-button" href={filter('awaiting_approval')}>
                    待审批
                    <ArrowUpRight size={12} />
                  </a>
                </>
              )}
              <a className="text-button" href={filter('retrying')}>
                重试中
                <ArrowUpRight size={12} />
              </a>
            </div>
          </section>
        </div>
      </div>
      <p className="ops-scope">
        {sandbox ? '仅含会话分支与会话回归评估，不含订单沙箱。' : '仅含业务会话，不含订单与模拟分支。'}
        按提交时间和当前状态统计。优先显示待核对变更，再列出审批、SDK 提议和重试，最多 12 条。
      </p>
    </>
  )
}
