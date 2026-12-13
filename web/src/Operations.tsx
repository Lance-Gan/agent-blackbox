import { useState } from 'react'
import {
  ArrowRight,
  Cpu,
  ArrowUpRight,
  Bot,
  ChartNoAxesCombined,
  ChevronRight,
  CircleCheck,
  Clock3,
  Inbox,
  ShieldX,
  TimerReset,
  X,
} from 'lucide-react'
import { useApi } from './api'
import { agentLabel, clock, duration, explain, statuses, timeLabel, tones } from './format'
import { Empty, ErrorNote, Loading, StatusPill, useWorkspace } from './ui'
import type { Counts, Operations, OpsWindow, Period, Status, Traffic } from './types'

const windows: Record<OpsWindow, string> = { '1h': '近 1 小时', '24h': '近 24 小时', '7d': '近 7 天' }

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

function records({ start, end }: Period, status?: Status) {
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

function total(counts: Counts) {
  return Object.values(counts).reduce((sum, n) => sum + n, 0)
}
const order = Object.keys(statuses) as Status[]
function Sparkbars({ buckets }: { buckets: Traffic[] }) {
  const amounts = buckets.map((b) => total(b.counts))
  const max = Math.max(1, ...amounts)
  return (
    <span className="sparkbars" aria-hidden>
      {amounts.map((v, i) => (
        <i key={i} style={{ height: Math.max(2, (v / max) * 32) + 'px' }} className={v ? 'filled' : ''} />
      ))}
    </span>
  )
}

export function OperationsStrip({ data }: { data?: Operations }) {
  const { board } = useWorkspace()
  const counts = data?.counts ?? board.stats
  const range = data ?? { start: board.now - 86400000, end: board.now + 1 }
  return (
    <section className="ops-strip panel" aria-label="运行统计">
      <a className="ops-main" href="#operations">
        <span>
          <ChartNoAxesCombined size={16} />
          订单任务 <small>24h</small>
        </span>
        <strong>{total(counts).toLocaleString()}</strong>
        {data && <Sparkbars buckets={data.buckets} />}
        <ArrowUpRight size={15} />
      </a>
      <a href={records(range, 'succeeded')}>
        <span>
          <CircleCheck size={16} />
          执行成功 <small>24h</small>
        </span>
        <strong>{(counts.succeeded ?? 0).toLocaleString()}</strong>
        <ArrowUpRight size={15} />
      </a>
      <a href={records(range, 'blocked')}>
        <span>
          <ShieldX size={16} />
          策略拦截 <small>24h</small>
        </span>
        <strong>{(counts.blocked ?? 0).toLocaleString()}</strong>
        <ArrowUpRight size={15} />
      </a>
      <a className="ops-agents" href="#agents">
        <span>
          <Cpu size={16} />
          Agent 会话 <small>24h</small>
        </span>
        <strong>{board.session_count.toLocaleString()}</strong>
        <ArrowUpRight size={15} />
      </a>
      <a href="#approvals">
        <span>
          <Clock3 size={16} />
          等待审批 <small>当前</small>
        </span>
        <strong>{(board.pending_count + board.session_pending).toLocaleString()}</strong>
        <ArrowUpRight size={15} />
      </a>
    </section>
  )
}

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
            <b>{board.session_pending} 笔库存预留</b>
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

function TrafficChart({ data }: { data: Operations }) {
  const [selected, select] = useState<number>()
  const peak = Math.max(1, ...data.buckets.map((b) => total(b.counts)))
  const active = selected === undefined ? data : data.buckets[selected]
  const visible = order.filter((s) => data.counts[s])
  function describe(b: Traffic) {
    return (
      timeLabel(b.start) +
      ' – ' +
      timeLabel(b.end) +
      '，' +
      total(b.counts) +
      ' 次运行' +
      visible
        .filter((s) => b.counts[s])
        .map((s) => '，' + statuses[s] + ' ' + b.counts[s])
        .join('')
    )
  }
  return (
    <section className="panel traffic-chart">
      <header className="panel-head wrap">
        <h2>提交分布</h2>
        <small>按任务当前状态分组</small>
        <span className="spacer" />
        <a href={records(data)} className="text-button">
          查看明细 <ArrowRight size={14} />
        </a>
      </header>
      <div className="traffic-body">
        <div className="traffic-caption">
          <strong>{total(active.counts).toLocaleString()} 次运行</strong>
          <span>
            {timeLabel(active.start)} – {timeLabel(active.end)}
          </span>
        </div>
        <div className="traffic-columns" onMouseLeave={() => select(undefined)}>
          <span className="high-mark">{peak}</span>
          <span className="low-mark">0</span>
          {data.buckets.map((b, i) => (
            <a
              key={i}
              href={records(b)}
              onFocus={() => select(i)}
              onBlur={() => select(undefined)}
              onMouseEnter={() => select(i)}
              title={describe(b)}
              aria-label={describe(b) + '，查看区间明细'}
              className={selected === i ? 'selected' : ''}
            >
              {visible.map((s) =>
                b.counts[s] ? (
                  <i
                    key={s}
                    className={'histogram-part color-' + tones[s]}
                    style={{ height: ((b.counts[s] ?? 0) / peak) * 100 + '%' }}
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
              </span>
            )
          })}
        </div>
        <div className="traffic-key">
          {visible.length ? (
            visible.map((s) => (
              <a href={records(active, s)} key={s}>
                <i className={'color-' + tones[s]} />
                {statuses[s]} <b>{active.counts[s] ?? 0}</b>
              </a>
            ))
          ) : (
            <span>此时间范围内暂无业务提交</span>
          )}
        </div>
      </div>
    </section>
  )
}

export function OperationsPage() {
  const [window, change] = useState<OpsWindow>('24h')
  const { data, error, refetch } = useOperations(window)
  return (
    <>
      <div className="section-toolbar ops-toolbar">
        <span className="subtext">趋势仅统计非沙箱订单任务。待处理队列包含所有时间的订单与会话审批。</span>
        <span className="spacer" />
        <div className="segmented" role="group" aria-label="洞察时间范围">
          {(Object.keys(windows) as OpsWindow[]).map((key) => (
            <button key={key} aria-pressed={window === key} onClick={() => change(key)}>
              {windows[key]}
            </button>
          ))}
        </div>
      </div>
      {error ? (
        <ErrorNote error={error} retry={() => void refetch()} />
      ) : !data ? (
        <Loading />
      ) : (
        <>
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
            <AttentionQueue data={data} />
          </div>
        </>
      )}
    </>
  )
}
