import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Boxes,
  CheckCircle2,
  CircleDashed,
  Cpu,
  FileClock,
  Fingerprint,
  GitFork,
  Loader2,
  LockKeyhole,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react'
import type { AgentSession, RuntimeProfile } from '../../../sdk/typescript/src/runtime'
import type {
  BranchDetail,
  BranchKind,
  LocalModel,
  OrderPreview,
  OrderScenario,
  SessionScenario,
  SimulationFault,
} from '../../../sdk/typescript/src/simulation'
import { refresh, request, useApi, useRun, useTrace } from '../api'
import { cents, clock, faults, money, runTitle, shortId, tools, verdicts } from '../format'
import { controllers, sessions, title, useCatalog } from '../runtime/model'
import { snapshotAt } from '../trace'
import { Callout, CopyButton, Empty, ErrorNote, Fields, Loading, useAction, useWorkspace } from '../ui'
import type { AuditEvent, Fault, Order, Run, Tool } from '../types'
import {
  atUrl,
  branchUrl,
  compareUrl,
  eventTitle,
  labError,
  requestedIndex,
  sessionAt,
  simulations,
} from './model'

type Source =
  | { kind: 'order'; row: Run; snapshot: Order }
  | { kind: 'session'; row: AgentSession; profile: RuntimeProfile }
type Plan = OrderScenario | SessionScenario
type Pair = 'single' | 'control' | 'planner'

function useForecast(source: Source, scenario: OrderScenario, valid: boolean) {
  const signature = JSON.stringify(scenario)
  const [settled, update] = useState(signature)
  useEffect(() => {
    if (settled === signature) return
    const timer = window.setTimeout(() => update(signature), 280)
    return () => clearTimeout(timer)
  }, [signature, settled])
  const url = simulations + '/orders/' + source.row.id + '/preview'
  return useQuery<OrderPreview>({
    queryKey: [url, signature],
    queryFn: ({ signal }) => request(url, 'POST', scenario, undefined, signal),
    enabled: source.kind === 'order' && valid && settled === signature,
    gcTime: 0,
    staleTime: 45000,
    retry: false,
  })
}

function Forecast({ result }: { result: OrderPreview }) {
  return (
    <div className="sl-forecast">
      <header>
        <ShieldCheck size={16} />
        <h3>策略预演</h3>
        <span className="spacer" />
        <small>策略 v{result.baseline.revision}</small>
      </header>
      {(['baseline', 'candidate'] as const).map((key) => {
        const row = result[key]
        return (
          <div key={key}>
            <header>
              <b>{key === 'baseline' ? '当前策略 · 规划器 v2' : '候选方案'}</b>
              <span
                className={
                  'badge ' + (row.verdict === 'deny' ? 'red' : row.verdict === 'allow' ? 'green' : 'amber')
                }
              >
                {verdicts[row.verdict]}
              </span>
            </header>
            <p>{labError(row.rule)}</p>
            <small>
              {tools[row.proposal as Tool]} · 自动 {money(row.limits.auto_limit_cents, true)} · 硬上限{' '}
              {money(row.limits.hard_limit_cents, true)}
            </small>
            {row.impact && (
              <strong>
                {money(row.impact.before_cents)} <ArrowRight size={14} /> {money(row.impact.after_cents)}
              </strong>
            )}
          </div>
        )
      })}
      <small>基线使用当前工作区策略与本地 v2。预演只计算判定，故障恢复和最终核验要运行分支后才能观察。</small>
    </div>
  )
}

function Observations({
  source,
  available,
  steps,
  units,
}: {
  source: Extract<Source, { kind: 'session' }>
  available: string
  steps: number
  units: number
}) {
  const row = source.row
  const observed = new Set(row.history.map((h) => h.tool))
  const required = new Set<string>()
  const add = (name: string) => {
    if (required.has(name)) return
    required.add(name)
    const spec = row.binding.tools.find((t) => t.name === name)
    for (const port of Object.values(spec?.inputs ?? {})) if (port.source) add(port.source)
  }
  add(row.target)
  const minimum = row.binding.tools.filter((s) => required.has(s.name)).reduce((n, s) => n + s.units, 0)
  const missing = row.binding.tools.some(
    (s) => s.effect === 'read' && required.has(s.name) && !observed.has(s.name),
  )
  return (
    <div className="sl-observations">
      <header>
        <Boxes size={17} />
        <h3>可复用的观察</h3>
        <span className="spacer" />
        <small>#{row.events.at(-1)}</small>
      </header>
      {row.binding.tools.map((t) => {
        const captured = observed.has(t.name) && t.effect === 'read'
        return (
          <div key={t.name}>
            {captured ? <CheckCircle2 size={15} /> : <CircleDashed size={15} />}
            <b>{title(t.name)}</b>
            <span className="spacer" />
            <small>
              {t.effect === 'write'
                ? '仅合成回执'
                : captured
                  ? t.name === 'inventory.check' && available !== ''
                    ? '设为 ' + available + ' 件'
                    : '使用历史值'
                  : '尚未记录'}
            </small>
          </div>
        )
      })}
      {missing && <Callout tone="warn">缺少必要读取结果，运行到该工具时会停止。</Callout>}
      {(minimum > units || required.size > steps) && (
        <Callout tone="warn">
          完成目标至少需要 {required.size} 步和 {minimum} 单位。当前限制会触发拦截。
        </Callout>
      )}
      <small>
        v1 优先试算运费。v2
        优先查询库存，在商品不足时提前停止。只使用当时已知的值，参数不匹配时不会调用在线工具补全。
      </small>
    </div>
  )
}

function Configure({ source, event }: { source: Source; event: AuditEvent }) {
  const { board, notify } = useWorkspace()
  const { policy } = board
  const isOrder = source.kind === 'order'
  const { row } = source
  const revision = isOrder ? board.revision : source.profile.revision
  const [pin] = useState(revision)
  const stale = revision !== pin
  const [name, setName] = useState(isOrder ? '订单权限实验' : '工具选择实验')
  const [mode, changeMode] = useState<Pair>(isOrder ? 'control' : 'planner')
  const [model, setModel] = useState<LocalModel>('local-v2')
  const [fault, setFault] = useState<Fault>('none')
  const [auto, changeAuto] = useState(String(policy.auto_limit_cents / 100))
  const [hard, changeHard] = useState(String(policy.hard_limit_cents / 100))
  const [agent, setAgent] = useState<'inherit' | 'readonly'>('inherit')
  const [quantity, setQuantity] = useState('')
  const grant = !isOrder ? source.profile.grant : undefined
  const [steps, setSteps] = useState(
    isOrder ? '' : String(Math.min(source.row.binding.limits.steps, source.profile.grant.max_steps)),
  )
  const [units, setUnits] = useState(
    isOrder ? '' : String(Math.min(source.row.binding.limits.units, source.profile.grant.max_units)),
  )
  const stock = !isOrder
    ? source.row.history.find((h) => h.tool === 'inventory.check')?.output.available
    : undefined
  const needsReceipt = isOrder
    ? source.row.intent.tool === 'payments.refund'
    : source.row.binding.tools.some((t) => t.effect === 'write' && t.name === source.row.target)
  const total = isOrder ? source.snapshot.refunded_cents + source.row.intent.amount_cents : 0
  const invalidLimits = isOrder
    ? !Number.isFinite(cents(auto)) ||
      !Number.isFinite(cents(hard)) ||
      cents(hard) > 1_000_000_000 ||
      cents(auto) > cents(hard)
    : !Number.isInteger(+steps) ||
      +steps < 1 ||
      +steps > grant!.max_steps ||
      !Number.isInteger(+units) ||
      +units < 1 ||
      +units > grant!.max_units ||
      (quantity !== '' && (!Number.isInteger(+quantity) || +quantity < 0 || +quantity > 1000000))
  const common = { label: name.trim(), event: { sequence: event.sequence, hash: event.hash }, revision: pin }
  const orderPlan: OrderScenario = {
    ...common,
    model,
    fault,
    thresholds: { auto_limit_cents: cents(auto), hard_limit_cents: cents(hard) },
    ...(agent === 'readonly' ? { agent_grant: { allow_refunds: false } } : {}),
  }
  const sessionPlan: SessionScenario = {
    ...common,
    model,
    fault: fault as SimulationFault,
    max_steps: +steps,
    max_units: +units,
    ...(quantity !== '' ? { available: +quantity } : {}),
  }
  const candidate = isOrder ? orderPlan : sessionPlan
  const valid = !!common.label && !stale && !invalidLimits && !board.policy.suspended
  const preview = useForecast(source, orderPlan, valid)
  const { act, busy, error } = useAction()
  const [done, setDone] = useState<BranchDetail[]>([])
  const keys = useRef(new Map<string, string>())
  const base = {
    ...common,
    label: '基线 · ' + common.label,
    model: 'local-v2' as const,
    fault: 'none' as const,
  }
  const plans: Plan[] =
    mode === 'control'
      ? [base, candidate]
      : mode === 'planner'
        ? [
            { ...candidate, model: 'local-v1', label: 'v1 · ' + common.label },
            { ...candidate, model: 'local-v2', label: 'v2 · ' + common.label },
          ]
        : [candidate]
  const identical =
    mode === 'control' &&
    model === 'local-v2' &&
    fault === 'none' &&
    (isOrder
      ? agent === 'inherit' &&
        cents(auto) === policy.auto_limit_cents &&
        cents(hard) === policy.hard_limit_cents
      : quantity === '' &&
        +steps === source.row.binding.limits.steps &&
        +units === source.row.binding.limits.units)
  const ready = valid && (!isOrder || (!!preview.data && !preview.error))
  function create() {
    if (!ready) return
    void act(async () => {
      const created: BranchDetail[] = []
      setDone([])
      const original = location.hash
      for (const plan of plans) {
        const signature = JSON.stringify(plan)
        const key = keys.current.get(signature) ?? crypto.randomUUID()
        keys.current.set(signature, key)
        const item = await request<BranchDetail>(
          simulations + '/' + (isOrder ? 'orders' : 'sessions') + '/' + row.id,
          'POST',
          plan,
          key,
        )
        created.push(item)
        setDone([...created])
      }
      if (location.hash === original)
        location.hash =
          created.length === 1 ? branchUrl(created[0].id) : compareUrl(created.map((item) => item.id))
      notify('已提交 ' + created.length + ' 个隔离分支')
      void refresh()
    })
  }
  return (
    <form
      className="sl-form"
      onSubmit={(e) => {
        e.preventDefault()
        create()
      }}
    >
      <section className="panel sl-editor">
        <header className="panel-head">
          <h2>
            <SlidersHorizontal size={17} />
            实验配置
          </h2>
          <span className="spacer" />
          <span className="badge violet">
            <LockKeyhole size={12} />
            隔离运行
          </span>
        </header>
        <fieldset className="sl-fields" disabled={busy}>
          <label>
            实验名称
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={54} required />
          </label>
          <fieldset className="sl-mode">
            <legend>对比方式</legend>
            {(
              [
                ['single', '单一分支', '只运行下方配置'],
                ['control', '对照实验', '当前配置与候选方案'],
                ['planner', '版本对比', '同一配置对比 v1 和 v2'],
              ] as const
            ).map(([value, label, hint]) => (
              <label key={value} className={mode === value ? 'selected' : ''}>
                <input
                  type="radio"
                  name="comparison"
                  checked={mode === value}
                  onChange={() => {
                    changeMode(value)
                    if (value === 'planner') setModel('local-v2')
                  }}
                />
                <span>
                  <b>{label}</b>
                  <small>{hint}</small>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="form-row">
            {mode !== 'planner' ? (
              <label>
                规划版本
                <select value={model} onChange={(e) => setModel(e.target.value as LocalModel)}>
                  <option value="local-v2">{controllers['local-v2']}</option>
                  <option value="local-v1">{controllers['local-v1']}</option>
                </select>
              </label>
            ) : (
              <div className="sl-versions">
                <Cpu size={16} />
                local-v1 <ArrowRight size={13} /> local-v2
              </div>
            )}
            <label>
              故障注入
              <select value={fault} onChange={(e) => setFault(e.target.value as Fault)}>
                {Object.entries(faults)
                  .filter(
                    ([key]) =>
                      (isOrder || key !== 'order_frozen') && (needsReceipt || key !== 'verify_mismatch'),
                  )
                  .map(([key, label]) => (
                    <option key={key} value={key}>
                      {key === 'verify_mismatch' ? '模拟回执不一致' : label}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          {fault === 'lease_loss' && (
            <Callout>首次领取计划步骤后中止处理。短租约到期时，队列会重新领取任务并记录恢复证据。</Callout>
          )}
          <div className="sl-subtitle">
            <h3>{isOrder ? '假设策略' : '执行预算与观察值'}</h3>
            <span>
              {isOrder ? '策略' : '授权'} v{pin}
            </span>
          </div>
          {isOrder ? (
            <>
              <div className="sl-presets">
                <button
                  type="button"
                  className="btn compact"
                  onClick={() => {
                    changeAuto(String(policy.auto_limit_cents / 100))
                    changeHard(String(policy.hard_limit_cents / 100))
                    setAgent('inherit')
                  }}
                >
                  恢复当前策略
                </button>
                {needsReceipt && (
                  <>
                    <button
                      type="button"
                      className="btn compact"
                      onClick={() => {
                        changeAuto(String(total / 100))
                        changeHard(String(Math.max(total, policy.hard_limit_cents) / 100))
                        setAgent('inherit')
                      }}
                    >
                      自动额度覆盖本单
                    </button>
                    <button
                      type="button"
                      className="btn compact"
                      onClick={() => {
                        changeAuto('0')
                        changeHard(String(Math.max(total, policy.hard_limit_cents) / 100))
                        setAgent('inherit')
                      }}
                    >
                      全部转审
                    </button>
                    <button
                      type="button"
                      className="btn compact"
                      onClick={() => {
                        changeAuto('0')
                        changeHard(String((total - 1) / 100))
                        setAgent('inherit')
                      }}
                    >
                      低于本单硬上限
                    </button>
                  </>
                )}
              </div>
              <div className="form-row">
                <label>
                  自动额度（元）
                  <input
                    value={auto}
                    required
                    inputMode="decimal"
                    onChange={(e) => changeAuto(e.target.value)}
                  />
                </label>
                <label>
                  硬上限（元）
                  <input
                    value={hard}
                    required
                    inputMode="decimal"
                    onChange={(e) => changeHard(e.target.value)}
                  />
                </label>
              </div>
              <label>
                Agent 额外限制
                <select value={agent} onChange={(e) => setAgent(e.target.value as 'inherit' | 'readonly')}>
                  <option value="inherit">保留当前限制</option>
                  <option value="readonly">仅允许查询</option>
                </select>
              </label>
              <p>
                仅调整这个分支的参数。实际执行中的权限、暂停和预算前置检查仍然生效。预演不会重建跨订单的历史滚动占用。
              </p>
            </>
          ) : (
            <>
              <div className="form-row">
                <label>
                  最大步数
                  <input
                    type="number"
                    required
                    min={1}
                    max={grant!.max_steps}
                    value={steps}
                    onChange={(e) => setSteps(e.target.value)}
                  />
                </label>
                <label>
                  执行单位上限
                  <input
                    type="number"
                    required
                    min={1}
                    max={grant!.max_units}
                    value={units}
                    onChange={(e) => setUnits(e.target.value)}
                  />
                </label>
              </div>
              {stock != null && (
                <div className="sl-stock">
                  <label>
                    假设可用库存
                    <input
                      type="number"
                      min={0}
                      max={1000000}
                      value={quantity}
                      onChange={(e) => setQuantity(e.target.value)}
                      placeholder={'使用记录值 ' + String(stock) + ' 件'}
                    />
                  </label>
                  <div className="sl-presets">
                    <button type="button" className="btn compact" onClick={() => setQuantity('0')}>
                      模拟缺货
                    </button>
                    <button type="button" className="btn compact" onClick={() => setQuantity('')}>
                      恢复记录值
                    </button>
                  </div>
                </div>
              )}
              <p>
                当前授权最多 {grant!.max_steps} 步、{grant!.max_units}{' '}
                单位。可缩小预算以测试停止条件，或验证在库存不足时两种算法选择哪些工具。
              </p>
            </>
          )}
          {invalidLimits && (
            <Callout tone="warn">
              {isOrder ? '请输入有效的元金额，自动额度不得超过硬上限。' : '预算或库存值不在允许范围内。'}
            </Callout>
          )}
          {identical && (
            <Callout>当前两组配置相同，可作为重复性检查。调整候选额度或故障条件即可比较不同路径。</Callout>
          )}
          {stale && <Callout tone="warn">配置版本已经变更。请重新打开实验，核对新版本后再提交。</Callout>}
          {error != null && <ErrorNote error={error} />}
          {!!done.length && !busy && (
            <Callout>
              已提交的分支会保留，重试相同参数不会重复创建。
              {done.map((item) => (
                <a className="text-button" key={item.id} href={branchUrl(item.id)}>
                  {item.label}
                  <ArrowUpRight size={13} />
                </a>
              ))}
            </Callout>
          )}
        </fieldset>
        <footer>
          <small>不调用线上模型、业务 API 或 Webhook</small>
          <button className="btn primary" disabled={!ready || busy}>
            {busy ? <Loader2 className="spin" size={15} /> : <GitFork size={15} />}
            {mode === 'single' ? '运行模拟分支' : '运行两个分支'}
            <ArrowRight size={14} />
          </button>
        </footer>
      </section>
      <aside>
        <section className="panel sl-snapshot">
          <header className="panel-head">
            <h2>
              <FileClock size={17} />
              来源快照
            </h2>
            <span className="spacer" />
            <a className="text-button" href={atUrl(source.kind, row.id, event)}>
              回放
              <ArrowUpRight size={14} />
            </a>
          </header>
          <div className="rt-pad">
            <b>{isOrder ? runTitle(source.row) : title(source.row.target) + ' · ' + source.row.agent}</b>
            <Fields
              rows={[
                ['来源', shortId(row.id)],
                ['记录时间', clock(event.at, true)],
                ...(isOrder
                  ? ([
                      ['订单版本', 'v' + source.snapshot.version],
                      ['本单金额', money(source.row.intent.amount_cents)],
                      ['已退款', money(source.snapshot.refunded_cents)],
                    ] as [string, string][])
                  : ([
                      ['目标', source.row.objective],
                      ['已完成调用', source.row.count + ' 次'],
                    ] as [string, string][])),
              ]}
            />
            <p>
              <Fingerprint size={15} />#{event.sequence}
              <code>{event.hash.slice(0, 15)}…</code>
              <CopyButton value={event.hash} label="复制快照哈希" />
            </p>
          </div>
        </section>
        <section className="panel sl-preview">
          {isOrder ? (
            !valid ? (
              <Callout>完成左侧配置后即可预演。</Callout>
            ) : preview.error ? (
              <ErrorNote error={preview.error} retry={() => void preview.refetch()} />
            ) : !preview.data ? (
              <Loading text="正在比对策略" />
            ) : (
              <Forecast result={preview.data} />
            )
          ) : (
            <Observations source={source} available={quantity} steps={+steps} units={+units} />
          )}
        </section>
      </aside>
    </form>
  )
}

function SelectPoint({
  row,
  kind,
  profile,
  trace,
  points,
}: {
  row: Run | AgentSession
  kind: BranchKind
  profile?: RuntimeProfile
  trace: AuditEvent[]
  points: AuditEvent[]
}) {
  const [pin, setPin] = useState(
    () => trace[requestedIndex(trace, trace.indexOf(points[points.length - 1]))]?.hash,
  )
  const event = points.find((item) => item.hash === pin)
  const back = atUrl(kind, row.id)
  if (!event)
    return (
      <Callout tone="warn">
        指定的事件或哈希不匹配，不能用作分支起点。
        <a className="text-button" href={back}>
          返回历史记录
        </a>
      </Callout>
    )
  const index = trace.indexOf(event)
  const source: Source =
    'intent' in row
      ? { kind: 'order', row, snapshot: snapshotAt(trace, index)!.snapshot }
      : { kind: 'session', row: sessionAt(row, trace.slice(0, index + 1)), profile: profile! }
  return (
    <>
      <div className="section-toolbar sl-top">
        <a className="text-button muted" href="#simulation/new">
          <ArrowLeft size={15} />
          更换来源
        </a>
        <h2>新建实验</h2>
        <span className="spacer" />
        <label>
          <GitFork size={14} />
          分支起点
          <select aria-label="选择分支起点" value={event.hash} onChange={(e) => setPin(e.target.value)}>
            {points.map((item) => (
              <option key={item.hash} value={item.hash}>
                #{item.sequence} · {eventTitle(item)} · {clock(item.at)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Configure key={event.hash} source={source} event={event} />
    </>
  )
}

export default function Builder({ kind, id }: { kind: BranchKind; id: string }) {
  const order = useRun(kind === 'order' ? id : undefined)
  const events = useTrace(kind === 'order' ? id : undefined)
  const agent = useApi<AgentSession>(sessions + '/' + id, kind === 'session')
  const trail = useApi<AuditEvent[]>(sessions + '/' + id + '/events', kind === 'session')
  const catalog = useCatalog()
  const source = kind === 'order' ? order : agent
  const log = kind === 'order' ? events : trail
  const error = source.error ?? log.error ?? (kind === 'session' ? catalog.error : null)
  const { board } = useWorkspace()
  if (error)
    return (
      <ErrorNote
        error={error}
        retry={() => {
          void source.refetch()
          void log.refetch()
          if (kind === 'session') void catalog.refetch()
        }}
      />
    )
  if (!source.data || !log.data || (kind === 'session' && !catalog.data)) return <Loading />
  const trace = log.data
  const profile =
    kind === 'session' ? catalog.data?.profiles.find((p) => p.agent === agent.data?.agent) : undefined
  const link = (
    <a className="text-button" href={atUrl(kind, id)}>
      查看历史记录
      <ArrowUpRight size={13} />
    </a>
  )
  if (kind === 'session' && !profile?.grant.enabled)
    return <Callout tone="warn">来源 Agent 当前未获执行授权。{link}</Callout>
  if (board.policy.suspended)
    return <Callout tone="warn">工作区执行已暂停，暂停期间无法创建分支。{link}</Callout>
  const first = trace.findIndex((item) => item.data.observation)
  const points =
    kind === 'order'
      ? trace.filter((item, i) => snapshotAt(trace, i)?.ref.sequence === item.sequence)
      : first < 0
        ? []
        : trace.slice(first)
  if (!points.length) return <Empty title="尚未记录可以复用的快照">{link}</Empty>
  return <SelectPoint row={source.data} kind={kind} profile={profile} trace={trace} points={points} />
}
