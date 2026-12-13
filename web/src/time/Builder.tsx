import { counted, tr } from '../i18n'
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
        <h3>{tr('Policy preview')}</h3>
        <span className="spacer" />
        <small>
          {tr('Policy v')}
          {result.baseline.revision}
        </small>
      </header>
      {(['baseline', 'candidate'] as const).map((key) => {
        const row = result[key]
        return (
          <div key={key}>
            <header>
              <b>{key === 'baseline' ? tr('Current policy · Planner v2') : tr('Candidate setup')}</b>
              <span
                className={
                  'badge ' + (row.verdict === 'deny' ? 'red' : row.verdict === 'allow' ? 'green' : 'amber')
                }
              >
                {verdicts()[row.verdict]}
              </span>
            </header>
            <p>{labError(row.rule)}</p>
            <small>
              {tools()[row.proposal as Tool]}
              {tr(' · Auto ')}
              {money(row.limits.auto_limit_cents, true)}
              {tr(' · Hard limit')} {money(row.limits.hard_limit_cents, true)}
            </small>
            {row.impact && (
              <strong>
                {money(row.impact.before_cents)} <ArrowRight size={14} /> {money(row.impact.after_cents)}
              </strong>
            )}
          </div>
        )
      })}
      <small>
        {tr(
          'The baseline uses the current workspace policy and local v2. Preview predicts decisions only. Run the branches to inspect recovery and verification.',
        )}
      </small>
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
        <h3>{tr('Reusable observations')}</h3>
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
                ? tr('Synthetic receipt only')
                : captured
                  ? t.name === 'inventory.check' && available !== ''
                    ? tr('Set to ') + available + tr(' pcs')
                    : tr('Use historical value')
                  : tr('Not recorded')}
            </small>
          </div>
        )
      })}
      {missing && (
        <Callout tone="warn">{tr('A required read is missing. Execution will stop at that tool.')}</Callout>
      )}
      {(minimum > units || required.size > steps) && (
        <Callout tone="warn">
          {tr('The target needs at least ')}
          {counted(required.size, ' steps and ')}
          {counted(minimum, ' units. The current limits will block it.')}
        </Callout>
      )}
      <small>
        {tr(
          'v1 checks shipping first. v2 checks stock first and stops on shortages. Only recorded values are available. Argument mismatches never trigger live calls.',
        )}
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
  const [name, setName] = useState(isOrder ? tr('Order policy experiment') : tr('Tool choice experiment'))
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
    label: tr('Baseline · ') + common.label,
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
      notify(tr('Queued ') + created.length + tr(' isolated branches'))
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
            {tr('Experiment setup')}
          </h2>
          <span className="spacer" />
          <span className="badge violet">
            <LockKeyhole size={12} />
            {tr('Isolated run')}
          </span>
        </header>
        <fieldset className="sl-fields" disabled={busy}>
          <label>
            {tr('Experiment name')}
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={54} required />
          </label>
          <fieldset className="sl-mode">
            <legend>{tr('Comparison mode')}</legend>
            {(
              [
                ['single', tr('Single branch'), tr('Run only this configuration')],
                ['control', tr('Paired test'), tr('Current vs candidate settings')],
                ['planner', tr('Version comparison'), tr('Compare v1 and v2 under the same conditions')],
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
                {tr('Planner version')}
                <select value={model} onChange={(e) => setModel(e.target.value as LocalModel)}>
                  <option value="local-v2">{controllers()['local-v2']}</option>
                  <option value="local-v1">{controllers()['local-v1']}</option>
                </select>
              </label>
            ) : (
              <div className="sl-versions">
                <Cpu size={16} />
                local-v1 <ArrowRight size={13} /> local-v2
              </div>
            )}
            <label>
              {tr('Fault injection')}
              <select value={fault} onChange={(e) => setFault(e.target.value as Fault)}>
                {Object.entries(faults())
                  .filter(
                    ([key]) =>
                      (isOrder || key !== 'order_frozen') && (needsReceipt || key !== 'verify_mismatch'),
                  )
                  .map(([key, label]) => (
                    <option key={key} value={key}>
                      {key === 'verify_mismatch' ? tr('Simulated receipt mismatch') : label}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          {fault === 'lease_loss' && (
            <Callout>
              {tr(
                'Interrupt the first claimed planning step. After the short lease expires, another claim records recovery evidence.',
              )}
            </Callout>
          )}
          <div className="sl-subtitle">
            <h3>{isOrder ? tr('Hypothetical policy') : tr('Budget & observations')}</h3>
            <span>
              {isOrder ? tr('Policy') : tr('Grant')} v{pin}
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
                  {tr('Restore current policy')}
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
                      {tr('Auto limit covers order')}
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
                      {tr('Review all')}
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
                      {tr('Cap below order total')}
                    </button>
                  </>
                )}
              </div>
              <div className="form-row">
                <label>
                  {tr('Auto limit (CNY)')}
                  <input
                    value={auto}
                    required
                    inputMode="decimal"
                    onChange={(e) => changeAuto(e.target.value)}
                  />
                </label>
                <label>
                  {tr('Hard cap (CNY)')}
                  <input
                    value={hard}
                    required
                    inputMode="decimal"
                    onChange={(e) => changeHard(e.target.value)}
                  />
                </label>
              </div>
              <label>
                {tr('Extra agent limit')}
                <select value={agent} onChange={(e) => setAgent(e.target.value as 'inherit' | 'readonly')}>
                  <option value="inherit">{tr('Keep current limit')}</option>
                  <option value="readonly">{tr('Allow lookups only')}</option>
                </select>
              </label>
              <p>
                {tr(
                  'Changes apply only to this branch. Live grant, pause and budget checks still apply. The preview does not reconstruct historical rolling usage across orders.',
                )}
              </p>
            </>
          ) : (
            <>
              <div className="form-row">
                <label>
                  {tr('Step limit')}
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
                  {tr('Unit limit')}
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
                    {tr('Assumed available stock')}
                    <input
                      type="number"
                      min={0}
                      max={1000000}
                      value={quantity}
                      onChange={(e) => setQuantity(e.target.value)}
                      placeholder={tr('Use recorded value ') + String(stock) + tr(' pcs')}
                    />
                  </label>
                  <div className="sl-presets">
                    <button type="button" className="btn compact" onClick={() => setQuantity('0')}>
                      {tr('Simulate shortage')}
                    </button>
                    <button type="button" className="btn compact" onClick={() => setQuantity('')}>
                      {tr('Restore observation')}
                    </button>
                  </div>
                </div>
              )}
              <p>
                {tr('Current grant allows up to ')}
                {counted(grant!.max_steps, ' steps, ')}
                {counted(
                  grant!.max_units,
                  ' units. Reduce the budget to test a stop or compare tool choices under a shortage.',
                )}
              </p>
            </>
          )}
          {invalidLimits && (
            <Callout tone="warn">
              {isOrder
                ? tr('Enter valid amounts in CNY. The automatic limit cannot exceed the hard limit.')
                : tr('Budget or stock is outside the allowed range.')}
            </Callout>
          )}
          {identical && (
            <Callout>
              {tr(
                'Both configurations match. Use this as a repeatability check or change the candidate limit or fault.',
              )}
            </Callout>
          )}
          {stale && (
            <Callout tone="warn">
              {tr('Configuration version changed. Reopen and review the experiment before resubmitting.')}
            </Callout>
          )}
          {error != null && <ErrorNote error={error} />}
          {!!done.length && !busy && (
            <Callout>
              {tr('Submitted branches are kept. Retrying with the same settings does not create duplicates.')}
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
          <small>{tr('No live model, business API or webhook calls')}</small>
          <button className="btn primary" disabled={!ready || busy}>
            {busy ? <Loader2 className="spin" size={15} /> : <GitFork size={15} />}
            {mode === 'single' ? tr('Run simulation') : tr('Run both branches')}
            <ArrowRight size={14} />
          </button>
        </footer>
      </section>
      <aside>
        <section className="panel sl-snapshot">
          <header className="panel-head">
            <h2>
              <FileClock size={17} />
              {tr('Source snapshot')}
            </h2>
            <span className="spacer" />
            <a className="text-button" href={atUrl(source.kind, row.id, event)}>
              {tr('Replay')}
              <ArrowUpRight size={14} />
            </a>
          </header>
          <div className="rt-pad">
            <b>{isOrder ? runTitle(source.row) : title(source.row.target) + ' · ' + source.row.agent}</b>
            <Fields
              rows={[
                [tr('Source'), shortId(row.id)],
                [tr('Recorded'), clock(event.at, true)],
                ...(isOrder
                  ? ([
                      [tr('Order version'), 'v' + source.snapshot.version],
                      [tr('Order amount'), money(source.row.intent.amount_cents)],
                      [tr('Refunded total'), money(source.snapshot.refunded_cents)],
                    ] as [string, string][])
                  : ([
                      [tr('Target'), source.row.objective],
                      [tr('Completed calls'), counted(source.row.count, ' times')],
                    ] as [string, string][])),
              ]}
            />
            <p>
              <Fingerprint size={15} />#{event.sequence}
              <code>{event.hash.slice(0, 15)}…</code>
              <CopyButton value={event.hash} label={tr('Copy snapshot hash')} />
            </p>
          </div>
        </section>
        <section className="panel sl-preview">
          {isOrder ? (
            !valid ? (
              <Callout>{tr('Complete the configuration to preview.')}</Callout>
            ) : preview.error ? (
              <ErrorNote error={preview.error} retry={() => void preview.refetch()} />
            ) : !preview.data ? (
              <Loading text={tr('Comparing policies')} />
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
        {tr('The event or hash does not match. Cannot branch from this point.')}
        <a className="text-button" href={back}>
          {tr('Back to history')}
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
          {tr('Change source')}
        </a>
        <h2>{tr('New experiment')}</h2>
        <span className="spacer" />
        <label>
          <GitFork size={14} />
          {tr('Branch point')}
          <select
            aria-label={tr('Select branch point')}
            value={event.hash}
            onChange={(e) => setPin(e.target.value)}
          >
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
      {tr('Browse history')}
      <ArrowUpRight size={13} />
    </a>
  )
  if (kind === 'session' && !profile?.grant.enabled)
    return (
      <Callout tone="warn">
        {tr('The source agent lacks a current execution grant.')}
        {link}
      </Callout>
    )
  if (board.policy.suspended)
    return (
      <Callout tone="warn">
        {tr('Workspace paused. Branches cannot be created.')}
        {link}
      </Callout>
    )
  const first = trace.findIndex((item) => item.data.observation)
  const points =
    kind === 'order'
      ? trace.filter((item, i) => snapshotAt(trace, i)?.ref.sequence === item.sequence)
      : first < 0
        ? []
        : trace.slice(first)
  if (!points.length) return <Empty title={tr('No reusable snapshot recorded')}>{link}</Empty>
  return <SelectPoint row={source.data} kind={kind} profile={profile} trace={trace} points={points} />
}
