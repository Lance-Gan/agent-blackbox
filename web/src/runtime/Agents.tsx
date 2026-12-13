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

const states: Record<SessionStatus, string> = {
  queued: statuses.queued,
  running: statuses.running,
  retrying: statuses.retrying,
  awaiting_input: '等待提议',
  awaiting_approval: statuses.awaiting_approval,
  needs_reconciliation: statuses.needs_reconciliation,
  succeeded: statuses.succeeded,
  blocked: statuses.blocked,
  failed: statuses.failed,
  rejected: statuses.rejected,
  expired: statuses.expired,
  cancelled: statuses.cancelled,
}
const stepName = {
  plan: '制定提议',
  invoke: '读取工具',
  approval: '人工审批',
  apply: '事务提交',
  verify: '核对结果',
  done: '结束',
}

function SessionList({ standalone = false }: { standalone?: boolean }) {
  const { launch, me, board } = useWorkspace()
  const initial = new URLSearchParams(location.hash.split('?')[1])
  const fromQuery = (name: string, options: object) => {
    const input = initial.get(name) ?? ''
    return Object.hasOwn(options, input) ? input : ''
  }
  const [status, setStatus] = useState(() => fromQuery('status', states))
  const [agent, setAgent] = useState(initial.get('agent') ?? '')
  const [env, setEnv] = useState(() => fromQuery('sandbox', { true: 1, false: 1 }))
  const [target, setTarget] = useState(initial.get('target') ?? '')
  const [model, setModel] = useState(() => fromQuery('model', controllers))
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
          会话记录
        </h2>
        <span className="spacer" />
        <div className="search-field">
          <Search size={15} />
          <input
            type="search"
            maxLength={128}
            aria-label="搜索会话记录"
            placeholder="目标、会话、SKU 或提交人"
            value={text}
            onChange={(e) => change(search, e.target.value)}
          />
        </div>
        {active && (
          <button className="text-button" onClick={clear}>
            清除筛选
          </button>
        )}
      </header>
      <div className="rt-filters">
        <select aria-label="会话环境" value={env} onChange={(e) => change(setEnv, e.target.value)}>
          <option value="">全部环境</option>
          <option value="false">业务会话</option>
          <option value="true">沙箱会话</option>
        </select>
        <select aria-label="筛选 Agent" value={agent} onChange={(e) => change(setAgent, e.target.value)}>
          <option value="">全部 Agent</option>
          {[...agents].map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
        <select aria-label="筛选目标工具" value={target} onChange={(e) => change(setTarget, e.target.value)}>
          <option value="">全部工具</option>
          {[...known].map((value) => (
            <option key={value} value={value}>
              {title(value)}
            </option>
          ))}
        </select>
        <select aria-label="筛选规划方式" value={model} onChange={(e) => change(setModel, e.target.value)}>
          <option value="">全部规划方式</option>
          {Object.entries(controllers).map(([value, name]) => (
            <option value={value} key={value}>
              {name}
            </option>
          ))}
        </select>
        <select aria-label="会话状态" value={status} onChange={(e) => change(setStatus, e.target.value)}>
          <option value="">全部状态</option>
          {Object.entries(states).map(([value, name]) => (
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
        <Empty title={active || history.length ? '没有符合筛选条件的会话' : '暂无执行记录'}>
          {!active && !history.length && canSubmit(me.role) && (
            <button className="btn" disabled={board.policy.suspended} onClick={() => launch()}>
              发起会话
            </button>
          )}
          {active && (
            <button className="btn compact" onClick={clear}>
              显示所有会话
            </button>
          )}
        </Empty>
      ) : (
        <>
          <div className="rt-table-head">
            <span>目标与会话</span>
            <span>Agent / 规划方式</span>
            <span>进度 / 消耗</span>
            <span>状态</span>
            <span>发起时间</span>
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
                      {row.sandbox && <span className="badge violet">模拟</span>}
                    </b>
                    <code>{shortId(row.id)}</code>
                  </div>
                </div>
                <div>
                  <b>{row.agent}</b>
                  <small>{controllers[row.model]}</small>
                </div>
                <div>
                  <b>{row.count} 次调用</b>
                  <small>{row.spent} 单位</small>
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
        <h2>运行入口</h2>
        <span className="badge gray">近 24 小时 · {board.session_count} 次会话</span>
        <span className="spacer" />
        {me.mode === 'demo' && canSubmit(me.role) && (
          <a href="#simulation/drill" className="btn compact">
            <Orbit size={15} /> 恢复演练
          </a>
        )}
        <a href="#operations/sessions" className="btn compact">
          <ChartNoAxesCombined size={15} />
          会话洞察
        </a>
        <a href="#tools" className="btn compact">
          <Blocks size={15} />
          工具目录
        </a>
        <a href="#tools?tab=agents" className="btn compact">
          <KeyRound size={15} />
          管理授权
        </a>
      </div>
      {catalog.error ? (
        <ErrorNote error={catalog.error} />
      ) : !catalog.data ? (
        <Loading />
      ) : profiles.length === 0 ? (
        <section className="panel">
          <Empty title="尚未启用 Agent 授权">
            <a href="#tools?tab=agents" className="btn compact">
              配置工具和执行预算
            </a>
          </Empty>
        </section>
      ) : (
        <div className="rt-profiles">
          <div className="rt-profile-index" aria-hidden>
            <span>Agent 与授权</span>
            <span>可调用工具</span>
            <span>执行上限</span>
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
                        ? '外部变更 · 需独立审批'
                        : write
                          ? '独立审批 · 单次最多 ' + p.grant.max_reservation + ' 件'
                          : '只读权限'}{' '}
                      · {p.grant.tools.length} 个工具
                    </small>
                  </div>
                  <span className="spacer" />
                  <a href="#tools?tab=agents" aria-label={'查看授权 ' + p.agent} className="icon-button">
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
                    {p.grant.max_steps} 步 · {p.grant.max_units} 单位 · {p.grant.timeout_seconds} 秒
                  </span>
                  <span className="spacer" />
                  {canSubmit(me.role) && (
                    <button
                      className="btn compact primary"
                      aria-label={'运行 ' + p.agent}
                      disabled={catalog.data.suspended}
                      onClick={() => launch(p.agent, target)}
                    >
                      <Play size={14} />
                      运行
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
          查看全部 {profiles.length} 个已启用 Agent <ArrowRight size={15} />
        </a>
      )}
      {!!board.session_pending && (
        <a href="#approvals" className="alert warn">
          <ShieldCheck size={17} />
          {board.session_pending} 次工具写入正在等待独立审批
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
        <div className="segmented" role="group" aria-label="查看节点信息">
          <button aria-pressed={tab === 'evidence'} onClick={() => change('evidence')}>
            调用详情
          </button>
          <button aria-pressed={tab === 'json'} onClick={() => change('json')}>
            JSON
          </button>
        </div>
      </header>
      {tab === 'json' ? (
        <div className="rt-pad">
          <Json
            label="绑定清单与本次观察"
            value={{ manifest: tool, call: proposal ?? null, candidate: candidate ?? null }}
          />
        </div>
      ) : (
        <div className="rt-pad">
          <p className="rt-why">{proposal?.rationale ?? tool.description}</p>
          <div className="rt-io">
            <div>
              <h3>
                {proposal ? '已绑定输入' : candidate ? '候选参数' : '输入来源'}
                <span className="spacer" />
                <span>{tool.units} 单位</span>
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
                      {tool.driver === 'native' ? (fields[name] ?? name) : name}
                      <small>{port.source ? title(port.source) : '任务输入'}</small>
                    </span>
                    <b>
                      {value != null
                        ? tool.driver === 'native'
                          ? formatValue(name, value)
                          : String(value)
                        : '待获取'}
                    </b>
                  </div>
                )
              })}
              {!Object.keys(tool.inputs).length && <small>无需输入字段</small>}
            </div>
            <div>
              <h3>
                工具输出
                <span className="spacer" />
                {call && <span>{duration(call.finished_at - call.created_at)}</span>}
              </h3>
              {call ? (
                <ValuesList values={call.output} native={tool.driver === 'native'} />
              ) : (
                <p>
                  {pending && row.status === 'needs_reconciliation'
                    ? '业务结果尚未确认，请核对原操作回执。'
                    : pending && row.error === 'runtime.action_declined'
                      ? '业务系统已明确拒绝本次变更。'
                      : pending && row.status === 'awaiting_approval'
                        ? '审批通过并复核后才会写入。'
                        : activeSession(row.status)
                          ? '等待调用结果。'
                          : '此节点没有完成调用。'}
                </p>
              )}
            </div>
          </div>
          {proposal?.usage && (
            <p className="rt-model">
              {proposal.usage.model} · 输入 {proposal.usage.input_tokens ?? '—'} tokens · 输出{' '}
              {proposal.usage.output_tokens ?? '—'} tokens · 估算 USD{' '}
              {proposal.usage.estimated_cost_usd ?? '—'}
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
            执行拓扑
          </h2>
          <span className="spacer" />
          {choice && (
            <button className="text-button" onClick={() => select('')}>
              <RotateCcw size={14} />
              跟随执行
            </button>
          )}
          <span className="badge gray">{stepName[row.step]}</span>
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
          执行预算
        </h2>
        <span className="spacer" />
        <small>{controllers[row.model]}</small>
      </header>
      <div className="rt-pad">
        {(
          [
            ['工具调用', row.count, limits.steps],
            ['执行单位', row.spent, limits.units],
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
            ['提交人', row.submitter],
            ['发起时间', timeLabel(row.created_at)],
            row.finished_at
              ? ['总耗时', duration(row.finished_at - row.created_at)]
              : ['执行截止', timeLabel(row.deadline)],
            ['模型请求', row.model_calls + ' 次'],
            ['重试 / 恢复', row.retries + ' / ' + row.recoveries + ' 次'],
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
          事件证据
        </h2>
        <span className="spacer" />
        <small>{row.events.length} 条</small>
      </header>
      {trail?.map((item) => (
        <details key={item.sequence}>
          <summary>
            <CircleDot size={13} />
            <span>
              {events[item.kind] ?? item.kind}
              <small>
                #{item.sequence} · {item.actor}
              </small>
            </span>
            <time>{clock(item.at)}</time>
          </summary>
          <Json label={'事件 #' + item.sequence} value={item} />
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
          ? '模拟结果已核验'
          : isRecordChange(row)
            ? '外部变更已核验'
            : row.target === 'inventory.reserve'
              ? '库存预留已核验'
              : '已取得目标结果'}
      </h3>
      <ValuesList
        values={row.result}
        native={row.binding.tools.find((t) => t.name === row.target)?.driver === 'native'}
      />
      {!row.sandbox && row.target === 'inventory.reserve' && (
        <a className="text-button" href="#tools?tab=inventory">
          <Boxes size={15} />
          核对库存账本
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
          会话记录
        </a>
        <span className="copy-label">
          <code>{shortId(row.id)}</code>
          <CopyButton value={row.id} label="复制会话 ID" />
        </span>
        <span className="spacer" />
        <CancelSession row={row} />
        {canSubmit(me.role) && synced && trail.data?.some((e) => e.kind === 'runtime.proposed') && (
          <a className="btn compact" href={'#lab/decisions/new/' + row.id}>
            <Bot size={15} />
            模型对照
          </a>
        )}
        <a className="btn compact" href={atUrl('session', row.id)}>
          <History size={15} />
          时间回放
        </a>
        <button
          className="btn compact"
          disabled={!synced}
          onClick={() => exportJson(row.id, { session: row, events: trail.data })}
        >
          <FileDown size={15} />
          导出证据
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
              新建同类任务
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
          此会话仅使用历史事实，不会更改业务记录。
          <a className="text-button" href={branchUrl(row.id)}>
            查看模拟分支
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
              原始任务、绑定授权与路由指纹
            </summary>
            <div className="rt-pad">
              <Json
                label="冻结的会话配置"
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
                审批记录
              </h3>
              <Fields
                rows={[
                  [
                    '决定',
                    (
                      {
                        approved: '批准',
                        rejected: '拒绝',
                        cancelled: '取消',
                        expired: '过期',
                        invalidated: '失效',
                      } as const
                    )[row.review.state],
                  ],
                  ['审批人', row.review.reviewer ?? '—'],
                  ['意见', row.review.comment || '未填写'],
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
            会话洞察
          </a>
          <h2>会话明细</h2>
          <span className="spacer" />
          <a className="btn compact" href="#agents">
            <Bot size={14} />
            Agent 入口
          </a>
        </div>
        <SessionList standalone />
      </>
    )
  return <Overview />
}
