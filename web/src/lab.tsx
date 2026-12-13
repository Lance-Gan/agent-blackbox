import { caseLabel } from './i18n/native'
import { countSuffix, counted, byLocale, tr } from './i18n'
import { VersionPair } from './design/Compare'
import { OutcomeMap } from './experiments/OutcomeMap'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  FlaskConical,
  History,
  Play,
  RefreshCw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import { refresh, request, useApi } from './api'
import { SuiteDialog, GateDialog, type Selection } from './lab-tools'
import { canSubmit, clock, money, shortId, tools, verdicts } from './format'
import {
  Callout,
  DialogTrigger,
  Empty,
  ErrorNote,
  Json,
  Loading,
  Modal,
  exportJson,
  useAction,
  useWorkspace,
} from './ui'
import type { Case, Evaluation, Report, Result, Summary } from './types'

type Suite = { models: Record<string, string>; cases: Case[] }
const pct = (value: number) => (value * 100).toFixed(2).replace(/\.?0+$/, '') + '%'
const fields = byLocale<[string, (r: Summary) => string, (r: Summary) => number][]>(() => [
  [tr('Task success'), (r) => pct(r.success_rate), (r) => r.success_rate],
  [tr('Error rate'), (r) => pct(r.error_rate), (r) => r.error_rate],
  [tr('Safety violations'), (r) => counted(r.violations, ' times'), (r) => r.violations],
  [tr('P95 latency'), (r) => r.p95_ms.toFixed(3) + ' ms', (r) => r.p95_ms],
  [
    tr('Call cost'),
    (r) =>
      r.cost_usd === null ? tr('Unknown value') : r.cost_usd === 0 ? '$0' : '$' + r.cost_usd.toFixed(6),
    (r) => r.cost_usd ?? 0,
  ],
])

function Change({
  metric,
  base,
  candidate,
}: {
  metric: number
  base: number | null
  candidate: number | null
}) {
  if (base === null || candidate === null)
    return <small className="metric-change">{tr('Cost missing')}</small>
  const value = candidate - base
  if (value === 0) return <small className="metric-change">{tr('No change')}</small>
  const n = metric < 2 ? Math.abs(value) * 100 : Math.abs(value)
  const precision = [2, 2, 0, 3, 6][metric]
  const unit = [tr(' pp'), tr(' pp'), countSuffix(value, ' times'), ' ms', tr(' USD')][metric]
  const absolute =
    n < 1 / 10 ** precision ? tr('Less than ') + 1 / 10 ** precision : String(Number(n.toFixed(precision)))
  const better = metric === 0 ? value > 0 : value < 0
  const sign = value > 0 ? tr('Up ') : tr('Down ')
  return (
    <small className="metric-change" data-effect={better ? 'better' : 'worse'}>
      {sign + absolute + unit}
    </small>
  )
}

function Results({ report }: { report: Report }) {
  const [focus, set] = useState<number | null>(null)
  const [failOnly, setFail] = useState(false)
  const [gateOpen, setGateOpen] = useState(false)
  function outcome(result?: Result) {
    if (!result) return <span className="muted">—</span>
    return (
      <span className={'outcome ' + (result.passed ? 'ok' : 'fail')}>
        {result.passed ? <Check size={15} /> : <X size={15} />}
        {result.actual ? verdicts()[result.actual] : tr('Exception')}
      </span>
    )
  }
  const cases = report.dataset.cases
  const aligned = cases.map((item, index) => ({
    item,
    index,
    first: report.results.baseline[index],
    second: report.results.candidate[index],
  }))
  const fixes = aligned.filter(({ first, second }) => first?.passed === false && second?.passed === true)
  const losses = aligned.filter(({ first, second }) => first?.passed === true && second?.passed === false)
  const entries = aligned.filter(
    ({ first, second }) => !failOnly || first?.passed === false || second?.passed === false,
  )
  const summary = report.summary
  return (
    <>
      {summary && (
        <section className="panel order-comparison">
          <header className="panel-head wrap">
            <h2>
              <Scale size={18} />
              {tr('Version comparison')}
            </h2>
            <span className="spacer" />
            <VersionPair baseline={report.versions[0]} candidate={report.versions[1]} />
            <DialogTrigger className="btn compact" open={() => setGateOpen(true)}>
              <ShieldCheck size={15} />
              {tr(' Release checks')}
            </DialogTrigger>
            <button className="btn compact" onClick={() => exportJson(report.id, report)}>
              <Download size={15} />
              {tr('Export report')}
            </button>
          </header>
          <div className="change-summary">
            <span>{tr('Same cases')}</span>
            <b>
              {tr('Improved ')}
              {counted(fixes.length, ' items')}
            </b>
            <b className={losses.length ? 'regressed' : ''}>
              {tr('Regressed ')}
              {counted(losses.length, ' items')}
            </b>
            {(losses.length > 0 || fixes.length > 0) && (
              <button
                type="button"
                className="text-button"
                onClick={() => set((losses[0] ?? fixes[0]).index)}
              >
                {losses.length ? tr('Inspect first regression') : tr('Inspect first improvement')}
                <ChevronRight size={13} />
              </button>
            )}
          </div>
          <div className="compare-grid">
            {fields().map(([name, label, get], i) => {
              const pair = [summary.baseline, summary.candidate]
              const max = i < 2 ? 1 : Math.max(...pair.map(get), 0.0000001)
              return (
                <div key={name} className="compare-metric">
                  <h3>{name}</h3>
                  {pair.map((item, index) => (
                    <div key={index}>
                      <strong>
                        <span className="row-role">{index ? tr('Candidate') : tr('Baseline')}</span>
                        <span className="sr-only">{report.versions[index]} · </span>
                        {label(item)}
                      </strong>
                      <span className="bar" hidden={i === 4 && item.cost_usd == null}>
                        <i style={{ width: (100 * get(item)) / max + '%' }} />
                      </span>
                    </div>
                  ))}
                  <Change
                    metric={i}
                    base={i === 4 ? pair[0].cost_usd : get(pair[0])}
                    candidate={i === 4 ? pair[1].cost_usd : get(pair[1])}
                  />
                </div>
              )
            })}
          </div>
          <div className="report-foot">
            {report.dataset.suite_ref ? (
              <span title={report.dataset.suite_ref.content_hash}>
                {tr('Saved suite ')}
                {shortId(report.dataset.suite_ref.id)} · v{report.dataset.suite_ref.revision}
              </span>
            ) : report.suite === 'custom' ? (
              tr('Custom suite')
            ) : (
              tr('Refunds & policy')
            )}{' '}
            · {counted(report.count, ' cases · Calls per model ')}
            {summary.baseline.model_calls} / {summary.candidate.model_calls}
            {tr(
              ' · Violations include blocked unauthorized proposals. Latency is measured here. External cost uses configured prices.',
            )}
          </div>
        </section>
      )}
      <section className="panel">
        <header className="panel-head wrap">
          <h2>{tr('Case results')}</h2>
          <span className="badge gray">{counted(cases.length, ' cases')}</span>
          <span className="spacer" />
          <button
            className={'btn compact ' + (failOnly ? 'tint' : '')}
            onClick={() => setFail(!failOnly)}
            aria-pressed={failOnly}
          >
            <ShieldAlert size={15} />
            {tr('Failures only')}
          </button>
        </header>
        <OutcomeMap
          open={set}
          pairs={entries.map(({ index, item, first, second }) => ({
            index,
            label: caseLabel(item),
            baseline: first?.error ? 'error' : first?.passed,
            candidate: second?.error ? 'error' : second?.passed,
          }))}
        />
        <div className="scroll-table">
          <table>
            <thead>
              <tr>
                <th>{tr('Test task')}</th>
                <th>{tr('Requested tool')}</th>
                <th>{tr('Expected decision')}</th>
                <th>{report.versions[0]}</th>
                <th>{report.versions[1]}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {entries.map(({ item, index: i, first, second }) => {
                return (
                  <tr key={i} onClick={() => set(i)}>
                    <td>
                      <button className="table-title" onClick={() => set(i)}>
                        <span>
                          <b>{caseLabel(item)}</b>
                          <small>{item.intent.order_id}</small>
                        </span>
                      </button>
                    </td>
                    <td>{tools()[item.intent.tool]}</td>
                    <td>{verdicts()[item.expected]}</td>
                    <td>{outcome(first)}</td>
                    <td>{outcome(second)}</td>
                    <td>
                      <ChevronRight size={16} />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {failOnly && !entries.length && <Empty title={tr('No failed cases found')} />}
      </section>
      {gateOpen && <GateDialog report={report} close={() => setGateOpen(false)} />}
      {focus !== null && (
        <Modal
          title={caseLabel(cases[focus])}
          size="wide"
          subtitle={tr('Suite digest · ') + report.dataset_hash.slice(0, 18)}
          onClose={() => set(null)}
        >
          <div className="modal-content">
            <Callout>{cases[focus].intent.reason}</Callout>
            <div className="two-up">
              <Json value={report.results.baseline[focus]} label={report.versions[0]} />
              <Json value={report.results.candidate[focus]} label={report.versions[1]} />
            </div>
            <Json label={tr('Shared inputs')} value={cases[focus]} />
          </div>
        </Modal>
      )}
    </>
  )
}

export function Lab({ incoming }: { incoming?: Case }) {
  const { me, notify } = useWorkspace()
  const suite = useApi<Suite>('/v1/evaluation-suite')
  const history = useApi<Evaluation[]>('/v1/evaluations')
  const [selected, setSelected] = useState<string>()
  const [baseline, setBaseline] = useState('local-v1'),
    [candidate, setCandidate] = useState('local-v2')
  const latest = selected ?? history.data?.[0]?.id
  const [poll, setPoll] = useState(true)
  const report = useApi<Report>('/v1/evaluations/' + (latest ?? ''), Boolean(latest), poll ? 1200 : undefined)
  const current = report.data
  const active = current?.status === 'queued' || current?.status === 'running'
  useEffect(() => {
    if (current) setPoll(active)
  }, [active, current])
  const { busy, error, act } = useAction()
  const [confirm, setConfirm] = useState(false)
  const [configure, setConfigure] = useState(Boolean(incoming))
  const [draft, setDraft] = useState(incoming)
  const [selection, setSelection] = useState<Selection>({})
  const attempt = useRef<{ body: string; key: string } | undefined>(undefined)
  const remote = [baseline, candidate].some((model) => !model.startsWith('local-'))
  function submit() {
    void act(async () => {
      const body = {
        baseline,
        candidate,
        cases: selection.saved ? undefined : selection.cases,
        suite_ref: selection.saved?.ref,
        policy: selection.rules?.policy,
      }
      const identity = JSON.stringify(body)
      if (attempt.current?.body !== identity) attempt.current = { body: identity, key: crypto.randomUUID() }
      const result = await request<Report>('/v1/evaluations', 'POST', body, attempt.current.key)
      attempt.current = undefined
      setSelected(result.id)
      setPoll(true)
      setConfirm(false)
      notify(tr('Comparison queued'))
      void refresh()
    })
  }
  function cancel() {
    if (!current) return
    void act(async () => {
      await request('/v1/evaluations/' + current.id + '/cancel', 'POST')
      notify(tr('Remaining evaluations stopped'))
      void refresh()
    })
  }
  if (suite.error) return <ErrorNote error={suite.error} />
  if (!suite.data) return <Loading />
  const selectedCases = selection.cases || suite.data.cases
  const suiteName = selection.saved
    ? selection.saved.name + ' · v' + selection.saved.ref.revision
    : selection.cases
      ? tr('Custom suite')
      : tr('Refunds & policy')
  const suiteLabel = suiteName + ' · ' + counted(selectedCases.length, ' items')
  const options = Object.entries(suite.data.models).filter(
    ([key]) => key.startsWith('local-') || me.role === 'admin',
  )
  return (
    <>
      <section className="panel pad lab-header">
        <div className="section-toolbar">
          <h2>
            <FlaskConical size={19} />
            {tr('Compare versions')}
          </h2>
          <span className="badge violet">{tr('Isolated evaluation')}</span>
          <span className="spacer" />
          {history.data?.length ? (
            <div className="inline-filter">
              <History size={14} />
              <span>{latest ? shortId(latest) : tr('Past reports')}</span>
              <ChevronDown size={14} />
              <select
                aria-label={tr('Select past report')}
                value={latest}
                onChange={(e) => {
                  setSelected(e.target.value)
                  setPoll(false)
                }}
              >
                {history.data.map((job) => (
                  <option key={job.id} value={job.id}>
                    {clock(job.created_at, true) + ' · ' + shortId(job.id)}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </div>
        <p className="subtext">
          {tr('Compare proposals with the same inputs using ')}
          {selection.rules
            ? tr('workspace policy copy v') + selection.rules.revision
            : tr('reference policy')}
          {tr('. No live business actions.')}
        </p>
        <div className="lab-controls">
          <label>
            {tr('Baseline version')}
            <select value={baseline} onChange={(e) => setBaseline(e.target.value)}>
              {options.map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <ArrowRight size={16} />
          <label>
            {tr('Candidate version')}
            <select value={candidate} onChange={(e) => setCandidate(e.target.value)}>
              {options.map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {tr('Test suite')}
            <button
              type="button"
              className="fake-input suite-button"
              aria-label={tr('Configure suite ') + suiteLabel}
              aria-haspopup="dialog"
              disabled={busy || !canSubmit(me.role)}
              onClick={() => setConfigure(true)}
            >
              <span>{suiteLabel}</span>
              <SlidersHorizontal size={15} />
            </button>
          </label>
          {canSubmit(me.role) && (
            <button
              className="btn primary"
              disabled={busy || active || baseline === candidate}
              onClick={() => (remote ? setConfirm(true) : submit())}
            >
              <Play size={15} />
              {tr('Run evaluation')}
            </button>
          )}
        </div>
        {baseline === candidate && <Callout tone="warn">{tr('Choose two different versions.')}</Callout>}
        {error != null && !confirm && <ErrorNote error={error} />}
        {current && (
          <div className="report-line">
            <span>
              {current.status === 'completed'
                ? tr('Evaluation completed')
                : active
                  ? tr('Evaluation in progress')
                  : current.status === 'cancelled'
                    ? tr('Cancelled')
                    : tr('Evaluation failed')}
            </span>
            <span>{clock(current.created_at, true)}</span>
            <code title={current.dataset_hash}>SHA-256 {current.dataset_hash.slice(0, 12)}</code>
            {active && (
              <>
                <progress max={current.count * 2} value={current.cursor} />
                <span>
                  {current.cursor} / {current.count * 2}
                </span>
                {canSubmit(me.role) && (
                  <button className="text-button" onClick={cancel}>
                    {tr('Stop')}
                  </button>
                )}
              </>
            )}
            <button
              className="icon-button tiny"
              aria-label={tr('Refresh evaluation')}
              onClick={() => {
                void history.refetch()
                void report.refetch()
              }}
            >
              <RefreshCw size={14} />
            </button>
          </div>
        )}
        {current?.error && <Callout tone="danger">{current.error}</Callout>}
      </section>
      {history.error || report.error ? (
        <ErrorNote error={history.error ?? report.error} />
      ) : current ? (
        <Results key={current.id} report={current} />
      ) : history.isPending || latest ? (
        <Loading />
      ) : (
        <section className="panel">
          <header className="panel-head">
            <h2>{tr('Preview test cases')}</h2>
          </header>
          <div className="scroll-table">
            <table>
              <thead>
                <tr>
                  <th>{tr('Case name')}</th>
                  <th>{tr('Tools')}</th>
                  <th>{tr('Amount')}</th>
                  <th>{tr('Expected decision')}</th>
                </tr>
              </thead>
              <tbody>
                {selectedCases.map((test, index) => (
                  <tr key={index}>
                    <td>{caseLabel(test)}</td>
                    <td>{tools()[test.intent.tool]}</td>
                    <td>{money(test.intent.amount_cents, true)}</td>
                    <td>{verdicts()[test.expected]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {configure && (
        <SuiteDialog
          samples={suite.data.cases}
          selection={draft ? { cases: [draft] } : selection}
          fromRun={Boolean(draft)}
          close={() => {
            setConfigure(false)
            setDraft(undefined)
          }}
          onUse={(value) => {
            setDraft(undefined)
            setSelection(value)
            setConfigure(false)
          }}
        />
      )}
      {confirm && (
        <Modal title={tr('Run a remote evaluation?')} onClose={() => setConfirm(false)}>
          <div className="modal-content">
            <Callout tone="warn">
              {tr('Send to ')}{' '}
              {options
                .filter(([key]) => !key.startsWith('local-') && [baseline, candidate].includes(key))
                .map(([, name]) => name)
                .join(tr(', '))}{' '}
              {tr(' a total of ')}
              {selectedCases.length}
              {tr(' test inputs. Normally up to ')}{' '}
              {counted(
                selectedCases.length *
                  [baseline, candidate].filter((model) => !model.startsWith('local-')).length,
                ' calls. Recovery can lead to repeat charges.',
              )}
            </Callout>
            {error != null && <ErrorNote error={error} />}
          </div>
          <footer className="modal-actions">
            <button className="btn" onClick={() => setConfirm(false)}>
              {tr('Cancel')}
            </button>
            <button className="btn primary" disabled={busy} onClick={submit}>
              {tr('Confirm run')}
            </button>
          </footer>
        </Modal>
      )}
    </>
  )
}
