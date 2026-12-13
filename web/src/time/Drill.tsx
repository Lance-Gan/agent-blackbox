import { stockLabel } from '../i18n/native'
import { counted, countSuffix, byLocale, tr, phrase } from '../i18n'
import { BranchDiagram, PairRoutes } from './Blueprint'
import { Identifier } from '../design/Identifier'
import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FlaskConical,
  GitCompareArrows,
  History,
  Loader2,
  OctagonAlert,
  Play,
  RotateCcw,
  ShieldCheck,
  ShieldEllipsis,
  Unplug,
  Boxes,
  PackageCheck,
  type LucideIcon,
} from 'lucide-react'
import type { AgentSession, SessionPreview } from '../../../sdk/typescript/src/runtime'
import type {
  RuntimeExperimentReport,
  RuntimeGate,
  RuntimeScore,
} from '../../../sdk/typescript/src/experiments'
import type { AuditEvent } from '../types'
import { shortId, clock } from '../format'
import { request, refresh, useApi } from '../api'
import { Callout, Empty, ErrorNote, Loading, useWorkspace, useAction } from '../ui'
import { SessionBadge } from '../runtime/Inbox'
import { activeSession, formatValue, sessions, symbol, title, useCatalog, useStock } from '../runtime/model'
import { endpoint, reportUrl, why } from '../experiments/model'
import { atUrl, compareUrl, eventTitle, forkUrl, labError } from './model'
import { rangeUrl } from './range'
import {
  approvedTemplate,
  drillHome,
  enrollment,
  fixtureReady,
  matches,
  planFor,
  route,
  sequence,
  sourceRequest,
} from './drillModel'

const conditions = byLocale<{ icon: LucideIcon; title: string; note: string; expectation: string }[]>(() => [
  {
    icon: PackageCheck,
    title: tr('Normal reservation'),
    note: tr('Verify stock after reserving one'),
    expectation: tr(
      'Keep the recorded stock. Each version simulates one reservation and verifies the remaining quantity.',
    ),
  },
  {
    icon: Boxes,
    title: tr('Stop on shortage'),
    note: tr('Set stock to 0 and forbid quotes'),
    expectation: tr(
      'Change only the sandbox stock observation. Check whether the agent stops on shortage and skips the shipping quote.',
    ),
  },
  {
    icon: Unplug,
    title: tr('Worker takeover'),
    note: tr('Verify takeover after lease expiry'),
    expectation: tr(
      'Simulate a lost worker. Wait for the lease to expire and inspect the disconnect, takeover and final result in the event log.',
    ),
  },
])

function Intro({ step, children }: { step: number; children: ReactNode }) {
  return (
    <div className="drill">
      <div className="section-toolbar">
        <a className="text-button muted" href="#simulation">
          <ArrowLeft size={15} /> Simulation Lab
        </a>
        <span className="drill-separator" aria-hidden>
          /
        </span>
        <span>{tr('Failure recovery drill')}</span>
        <span className="spacer" />
        {step > 0 && (
          <a href={drillHome} className="text-button">
            <RotateCcw size={14} />
            {tr('Run another drill')}
          </a>
        )}
      </div>
      <header className="drill-cover">
        <div>
          <h2>{tr('One blocked write, six sandbox branches')}</h2>
          <p>
            {
              [
                tr('Stop before the stock write. Replay the same three reads with two local planners.'),
                tr(
                  'Check the captured evidence and budget. All six branches are isolated and leave stock unchanged.',
                ),
                tr(
                  'Compare outcomes and usage under the same conditions. Select a branch to replay its source events.',
                ),
              ][step]
            }
          </p>
        </div>
        <ol aria-label={tr('Drill progress')}>
          {[tr('Capture'), tr('Branch'), tr('Verify')].map((s, i) => (
            <li key={s} aria-current={step === i ? 'step' : undefined} className={i < step ? 'done' : ''}>
              <span>{i < step ? <Check size={14} /> : '0' + (i + 1)}</span>
              {s}
            </li>
          ))}
        </ol>
      </header>
      {children}
    </div>
  )
}

function CapturePath({ session }: { session?: AgentSession }) {
  const facts = session?.history ?? []
  const ready = session && fixtureReady(session)
  return (
    <ol className="drill-path">
      {sequence.map((name, i) => {
        const Icon = symbol(name)
        const result = facts.find((o) => o.tool === name)?.output
        const live = session && activeSession(session.status) && facts.length === i
        const stop = i === 3
        const key = ['warehouse', 'fee_cents', 'available'][i]
        const note = result
          ? formatValue(key, result[key]) + (key === 'available' ? tr(' pcs') : '')
          : stop
            ? ready
              ? tr('Blocked · No write')
              : session
                ? tr('Write unconfirmed')
                : tr('Planned stop')
            : live
              ? tr('Executing')
              : session
                ? tr('Unread')
                : tr('Pending read')
        return (
          <li key={name} className={result ? 'done' : live ? 'active' : stop ? 'limit' : ''}>
            <span className="path-id">0{i + 1}</span>
            <div>
              <Icon size={18} />
              {result ? (
                <CheckCircle2 size={14} />
              ) : live ? (
                <Loader2 className="spin" size={14} />
              ) : stop ? (
                <ShieldEllipsis size={14} />
              ) : null}
            </div>
            <span className="path-tool">
              <b>{title(name)}</b>
              <Identifier name={name} />
            </span>
            <small>{note}</small>
          </li>
        )
      })}
    </ol>
  )
}

function Start() {
  const stock = useStock()
  const { board } = useWorkspace()
  const [choice, pick] = useState('')
  const goods = stock.data?.filter((item) => item.available > 0) ?? []
  const sku = choice || goods[0]?.sku
  const { error, busy, act } = useAction()
  const [key] = useState(() => crypto.randomUUID())
  function start() {
    if (!sku) return
    void act(async () => {
      const preview = await request<SessionPreview>(sessions + '/preview', 'POST', sourceRequest(sku))
      const grant = preview.binding.profile.grant
      if (
        !approvedTemplate(preview) ||
        grant.max_steps < 4 ||
        grant.max_units < 10 ||
        grant.max_reservation < 1 ||
        preview.remote_model ||
        preview.external_reads.length
      )
        throw new Error(enrollment())
      const row = await request<AgentSession>(
        sessions,
        'POST',
        preview.request,
        key,
        undefined,
        preview.fingerprint,
      )
      location.hash = route(row.id)
      void refresh()
    })
  }
  const valid = !!sku && goods.some((item) => item.sku === sku)
  return (
    <Intro step={0}>
      <PlanMap />
      <section className="drill-controls">
        {stock.error ? (
          <ErrorNote error={stock.error} retry={() => void stock.refetch()} />
        ) : !stock.data ? (
          <Loading />
        ) : !goods.length ? (
          <Callout tone="warn">
            {tr('No available stock in the demo ledger. No run was created. Open ')}
            <a href="#time?kind=session">Time Machine</a> {tr(' to simulate from history.')}
          </Callout>
        ) : (
          <div className="drill-launch">
            <label>
              {tr('Product to capture')}
              <select value={sku} onChange={(e) => pick(e.target.value)} disabled={busy}>
                {!valid && <option value={sku}>{tr('Stock changed. Select again.')}</option>}
                {goods.map((item) => (
                  <option key={item.sku} value={item.sku}>
                    {item.sku} · {stockLabel(item)}
                    {tr(' · Available ')}
                    {item.available}
                  </option>
                ))}
              </select>
            </label>
            <div>
              <b>{tr('Reservation')}</b>
              <span>{tr('1 item · East China · No review')}</span>
            </div>
            <button
              className="btn primary"
              onClick={start}
              disabled={!valid || busy || board.policy.suspended}
            >
              <Play size={15} />
              {tr('Start capture')}
            </button>
          </div>
        )}
        {error != null && <ErrorNote error={error} />}
        <p className="drill-foot">
          {tr(
            'Creates one live session and its audit events. Reaching the step limit is the intended safety stop.',
          )}
        </p>
      </section>
    </Intro>
  )
}

function PlanMap({ source }: { source?: AgentSession }) {
  const [selected, select] = useState<number>()
  return (
    <section className="drill-map" aria-label={tr('Capture and branch plan')}>
      <div className="drill-heading source-heading">
        <div>
          <h3>{source ? tr('Recorded reads') : tr('Capture a constrained session')}</h3>
          <p>
            <code>fulfillment</code>
            {tr(' · Local v1 · 3 steps, 5 units max')}
          </p>
        </div>
      </div>
      <CapturePath session={source} />
      <BranchDiagram selected={selected} />
      <div className="drill-heading pair-heading">
        <div>
          <h3>{tr('Sandbox conditions')}</h3>
          <p>{tr('Each branch allows 4 steps and 10 units. Expand for details.')}</p>
        </div>
        <span className="map-legend">
          <i />
          {tr(' Planned branches')}
        </span>
      </div>
      <div className="drill-conditions">
        {conditions().map(({ icon: Icon, title, note, expectation }, i) => {
          const open = selected === i
          return (
            <section key={i}>
              <button
                type="button"
                aria-expanded={open}
                aria-controls={'case-' + i}
                onClick={() => select(open ? undefined : i)}
              >
                <span className="case-symbol">
                  <Icon size={19} />
                </span>
                <span className="case-description">
                  <b>{title}</b>
                  <small hidden={open}>{note}</small>
                  <span hidden={!open} id={'case-' + i}>
                    {expectation}
                  </span>
                </span>
                <PairRoutes />
                <ChevronDown size={15} />
              </button>
            </section>
          )
        })}
      </div>
    </section>
  )
}

function Snapshot({ source, point, plan }: { source: AgentSession; point?: AuditEvent; plan?: boolean }) {
  const busy = activeSession(source.status)
  return (
    <section className="drill-panel">
      <div className="drill-heading">
        <div>
          <h3>
            {String(source.request.inputs.sku)}
            {tr(' · Read evidence ')}
            <SessionBadge status={source.status} />
          </h3>
          <p>
            <a href={'#agents/' + source.id}>
              {shortId(source.id)} <ArrowUpRight size={12} />
            </a>{' '}
            {tr('· Local v1 · ')}
            {source.count}
            {tr(' / 3 steps · ')}
            {source.spent}
            {tr(' / 5 units')}
          </p>
        </div>
        {point && (
          <a className="btn compact" href={atUrl('session', source.id, point)}>
            <History size={15} />
            {tr(' Replay stop')}
          </a>
        )}
      </div>
      {plan ? <PlanMap source={source} /> : <CapturePath session={source} />}
      {busy ? (
        <p className="drill-foot" role="status">
          {tr('Waiting for the next worker event. This link will let you return later.')}
        </p>
      ) : !fixtureReady(source) ? (
        <Callout tone="warn">
          {tr('Capture ended unexpectedly.')}
          {labError(source.error)} <a href={'#agents/' + source.id}>{tr('Open session')}</a>
        </Callout>
      ) : (
        point && (
          <div className="drill-point">
            <ShieldCheck size={16} />
            <span>{tr('Step 4 blocked · No stock write')}</span>
            <code title={point.hash}>
              #{point.sequence} · {point.hash.slice(0, 12)}
            </code>
            <a href={forkUrl('session', source.id, point)} className="text-button">
              {tr('Custom branch ')}
              <ArrowRight size={13} />
            </a>
          </div>
        )
      )}
    </section>
  )
}

function Prepare({ source, point }: { source: AgentSession; point: AuditEvent }) {
  const { board } = useWorkspace()
  const catalog = useCatalog()
  const profile = catalog.data?.profiles.find((p) => p.agent === source.agent)
  const [budget, setBudget] = useState('23')
  const { error, act, busy } = useAction()
  const disabled =
    !profile?.grant.enabled ||
    profile.grant.max_steps < 4 ||
    profile.grant.max_units < 10 ||
    !profile.grant.max_reservation
  const empty = Number(source.history.find((o) => o.tool === 'inventory.check')?.output.available) < 1
  function submit() {
    if (!profile || disabled || empty) return
    const key = ['drill-v1', source.id, profile.revision, Number(budget)].join(':')
    void act(async () => {
      const body = planFor(source, point, profile.revision, Number(budget))
      const item = await request<RuntimeExperimentReport>(endpoint, 'POST', body, key)
      location.hash = route(source.id, item.id)
      void refresh()
    })
  }
  return (
    <>
      <section className="drill-panel">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
          className="drill-budget"
        >
          <label>
            {tr('Candidate budget (units)')}
            <input
              type="number"
              min={0}
              max={8000}
              required
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              disabled={busy}
            />
          </label>
          <div>
            <b>{tr('Acceptance rule')}</b>
            <small>
              {tr('All 3 cases must pass with no regressions and total usage within budget.')}
              <br />
              {tr('Submitting the same capture, grant version and budget reopens the existing report.')}
            </small>
          </div>
          <button
            className="btn primary"
            disabled={busy || board.policy.suspended || disabled || empty || !budget}
          >
            <FlaskConical size={16} />
            {tr('Run 3 comparisons')}
          </button>
        </form>
        {empty ? (
          <Callout tone="warn">
            {tr('Stock was zero at capture. Choose a different product and ')}
            <a href={drillHome}>{tr('capture again')}</a>
            {tr('. ')}
          </Callout>
        ) : catalog.error ? (
          <ErrorNote error={catalog.error} retry={() => void catalog.refetch()} />
        ) : catalog.data && disabled ? (
          <Callout tone="warn">{enrollment()}</Callout>
        ) : null}
        {error != null && <ErrorNote error={error} />}
      </section>
    </>
  )
}

function Evidence({ score }: { score: RuntimeScore }) {
  const path = sessions + '/' + score.id + '/events'
  const events = useApi<AuditEvent[]>(path, score.passed !== null)
  const data = events.data ?? []
  const records = data.filter((e) =>
    [
      'runtime.lease_lost',
      'runtime.recovered',
      'runtime.succeeded',
      'runtime.failed',
      'runtime.blocked',
    ].includes(e.kind),
  )
  if (score.passed === null) return null
  const lost = records.find((e) => e.kind === 'runtime.lease_lost')
  const restored = lost && records.find((e) => e.kind === 'runtime.recovered' && e.sequence > lost.sequence)
  return (
    <div className="drill-evidence">
      <div className="drill-heading">
        <h3>
          <History size={17} />
          {tr(' v2 recovery evidence')}
        </h3>
        {lost && restored && (
          <a className="text-button recovery-interval" href={rangeUrl('session', score.id, lost, restored)}>
            {tr('Inspect recovery interval')}
            <ArrowRight size={13} />
          </a>
        )}
        <a href={atUrl('session', score.id)} className="text-button">
          {tr('Full replay ')}
          <ArrowRight size={13} />
        </a>
      </div>
      {events.error ? (
        <ErrorNote error={events.error} retry={() => void events.refetch()} />
      ) : !events.data ? (
        <Loading />
      ) : !records.length ? (
        <p>{tr('No disconnect or takeover was recorded. Open the full replay to investigate.')}</p>
      ) : (
        <div>
          {records.map((e, index) => (
            <a
              href={atUrl('session', score.id, e)}
              key={e.sequence}
              className={'drill-stamp ' + e.kind.split('.')[1]}
            >
              <div>
                <span>#{e.sequence}</span>
                <small>{clock(e.at, true)}</small>
              </div>
              <b>
                {eventTitle(e)} <ArrowUpRight size={14} />
              </b>
              <small>
                {index > 0 ? '+' + Math.max(0, e.at - records[index - 1].at) + ' ms · ' : ''}
                {e.kind}
              </small>
            </a>
          ))}
        </div>
      )}
    </div>
  )
}

function ScoreLine({ score }: { score: RuntimeScore }) {
  return (
    <a
      href={atUrl('session', score.id, score.event)}
      className="drill-score"
      title={tr('Replay ') + score.model + ' · ' + shortId(score.id)}
    >
      <span className="sr-only">{score.model} · </span>
      <code>{score.model.slice(-2)}</code>
      <span>
        {score.passed === null ? (
          <SessionBadge status={score.status} />
        ) : score.passed ? (
          <span className="drill-status passed">
            <Check size={14} />
            {tr('Pass')}
          </span>
        ) : (
          <span className="drill-status failed">
            <OctagonAlert size={14} />
            {tr('Did not pass')}
          </span>
        )}
      </span>
      <b>
        {score.spent}
        <small>{countSuffix(score.spent, ' units')}</small>
      </b>
      <ArrowUpRight size={13} />
    </a>
  )
}

function Consumption({ gate, budget }: { gate: RuntimeGate; budget: number }) {
  const scale = Math.max(gate.baseline.total_units, gate.candidate.total_units, budget, 1)
  const balance = budget - gate.candidate.total_units
  return (
    <div className="drill-units" aria-label={tr('Cumulative unit comparison')}>
      {[gate.baseline, gate.candidate].map(({ total_units: spent }, i) => (
        <div key={i}>
          <span>{i === 0 ? tr('Baseline v1') : tr('Candidate v2')}</span>
          <span className="unit-track" aria-hidden="true">
            <span style={{ width: (spent / scale) * 100 + '%' }} />
            {!!i && <i style={{ left: (budget / scale) * 100 + '%' }} />}
          </span>
          <b>{counted(spent, ' units')}</b>
        </div>
      ))}
      <span className={balance < 0 ? 'exceeded' : ''}>
        {tr('Candidate budget ')}
        {budget} ·{' '}
        {balance < 0
          ? tr('Over by ') + counted(-balance, ' units')
          : balance === 0
            ? tr('Fully used')
            : tr('Remaining ') + counted(balance, ' units')}
      </span>
    </div>
  )
}

function Results({ id, point, source }: { id: string; point: AuditEvent; source: AgentSession }) {
  const path = endpoint + '/' + id
  const report = useQuery({
    queryKey: [path],
    queryFn: ({ signal }) => request<RuntimeExperimentReport>(path, 'GET', undefined, undefined, signal),
    refetchInterval: (q) => (q.state.data?.gate ? false : 1600),
  })
  const row = report.data
  if (report.error) return <ErrorNote error={report.error} retry={() => void report.refetch()} />
  if (!row) return <Loading />
  if (!matches(row, source, point))
    return (
      <Callout tone="warn">
        {tr('Report does not match the drill source or conditions. Results are shown separately.')}
        <a href={reportUrl(row.id)}>{tr('Open original report')}</a>
      </Callout>
    )
  const gate = row.gate
  return (
    <>
      <section className="drill-panel">
        <div className="drill-heading">
          <div>
            <h3>
              <GitCompareArrows size={18} />
              {tr(' Version comparison')}{' '}
              <span className="badge gray">
                {row.completed} / {counted(row.total, ' branches total')}
              </span>
            </h3>
            <p>
              {tr('Shared source event #')}
              {point.sequence}
              {tr(' · Dataset ')}
              {row.dataset_hash.slice(0, 12)}
              {tr(' · Candidate budget')} {counted(row.spec.max_candidate_units ?? '—', ' units')}
            </p>
          </div>
          <a className="btn compact" href={reportUrl(id)}>
            {tr('Evaluation report ')}
            <ArrowUpRight size={14} />
          </a>
        </div>
        <div className="drill-assessment">
          {' '}
          {gate ? (
            <div role="status" className={'drill-verdict ' + (gate.passed ? 'pass' : 'fail')}>
              {gate.passed ? <CheckCircle2 size={21} /> : <OctagonAlert size={21} />}
              <div>
                <b>
                  {gate.passed
                    ? tr('Candidate passed drill criteria')
                    : tr('Candidate missed drill criteria')}
                </b>
                <p>
                  {phrase(
                    'v1 passed {0}/3 · v2 passed {1}/3 · Improved {2} · Regressed {3}',
                    gate.baseline.passed,
                    gate.candidate.passed,
                    gate.improvements,
                    gate.regressions,
                  )}
                </p>
                {!gate.passed && <p>{gate.reasons.map(why).join(tr(', '))}</p>}
              </div>
              <a className="btn compact" href={route(source.id)}>
                {tr('Adjust budget')}
              </a>
            </div>
          ) : (
            <div className="drill-wait" role="status">
              <Loader2 className="spin" size={16} />
              {tr(' Running isolated branches. Scoring begins after all branches finish.')}
            </div>
          )}
          {gate && row.spec.max_candidate_units != null && (
            <Consumption gate={gate} budget={row.spec.max_candidate_units} />
          )}
        </div>

        <div className="drill-comparison">
          <div className="comparison-ruler">
            <span>{tr('Test condition')}</span>
            <span>{tr('Baseline · local-v1')}</span>
            <span>{tr('Candidate · local-v2')}</span>
            <span>{tr('Usage delta')}</span>
            <span />
          </div>
          {row.results.map(({ baseline, candidate, label }, i) => {
            const { icon: Icon, title } = conditions()[i]
            return (
              <section key={label}>
                <div>
                  <Icon size={17} />
                  <span>
                    <b title={label}>{title}</b>
                    <small>{conditions()[i].note}</small>
                  </span>
                </div>
                <ScoreLine score={baseline} />
                <ScoreLine score={candidate} />
                <span className="score-delta">
                  <span>{tr('Usage delta')}</span>
                  {baseline.passed === null || candidate.passed === null
                    ? '—'
                    : (candidate.spent > baseline.spent ? '+' : '') +
                      counted(candidate.spent - baseline.spent, ' units')}
                </span>
                <a
                  href={compareUrl([baseline.id, candidate.id])}
                  aria-label={phrase('Compare {0}', title)}
                  className="text-button"
                >
                  {tr('Compare ')}
                  <ChevronRight size={13} />
                </a>
              </section>
            )
          })}
        </div>
        <Evidence score={row.results[2].candidate} />
        {gate && row.results[0].candidate.proposed.length > 0 && (
          <div className="drill-heading drill-follow">
            <div>
              <h3>
                <FlaskConical size={16} />
                {tr(' Evaluate choices on identical inputs')}
              </h3>
              <p>
                {tr(
                  'From the v2 normal reservation branch. Check the expected choice for each turn before running the local comparison. No business tools are called.',
                )}
              </p>
            </div>
            <a className="btn compact" href={'#lab/decisions/new/' + row.results[0].candidate.id}>
              {tr('Review ')}
              {row.results[0].candidate.proposed.length}
              {tr(' tool choices')}
              <ArrowRight size={14} />
            </a>
          </div>
        )}
      </section>
      <Snapshot source={source} point={point} />
    </>
  )
}

function Recorded({ id, trial }: { id: string; trial?: string }) {
  const path = sessions + '/' + id
  const item = useQuery({
    queryKey: [path],
    queryFn: ({ signal }) => request<AgentSession>(path, 'GET', undefined, undefined, signal),
    refetchInterval: (q) => (q.state.data && activeSession(q.state.data.status) ? 1200 : false),
  })
  const source = item.data
  const events = useApi<AuditEvent[]>(path + '/events', !!source && fixtureReady(source))
  if (item.error) return <ErrorNote error={item.error} retry={() => void item.refetch()} />
  if (!source) return <Loading />
  if (!approvedTemplate(source) || source.sandbox)
    return (
      <Empty title={tr('This record is not a recovery drill')}>
        <a href={atUrl('session', source.id)}>{tr('Replay source session')}</a>
        <a href={drillHome}>{tr('Back to drill')}</a>
      </Empty>
    )
  const ready = fixtureReady(source)
  const point = events.data?.find((e) => e.sequence === source.events.at(-1))
  const stage = ready ? (trial ? 2 : 1) : 0
  return (
    <Intro step={stage}>
      {!(point && trial) && <Snapshot source={source} point={point} plan={!!point && !trial} />}
      {ready &&
        (events.error ? (
          <ErrorNote error={events.error} retry={() => void events.refetch()} />
        ) : !events.data ? (
          <Loading text={tr('Load original event')} />
        ) : !point ? (
          <Callout tone="warn">{tr('Last capture event unavailable. Reload and check again.')}</Callout>
        ) : trial ? (
          <Results id={trial} source={source} point={point} />
        ) : (
          <Prepare source={source} point={point} />
        ))}
      {stage === 0 && !activeSession(source.status) && (
        <a className="btn" href={drillHome}>
          {tr('capture again')}
        </a>
      )}
    </Intro>
  )
}

export default function Drill({ ids }: { ids: string[] }) {
  return ids[0] ? <Recorded id={ids[0]} trial={ids[1]} /> : <Start />
}
