import { phrase, counted, byLocale, tr, locale } from '../i18n'
import { OutcomeMap } from './OutcomeMap'
import { useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BadgeCheck,
  Check,
  CircleAlert,
  Clock3,
  Download,
  FileClock,
  Fingerprint,
  GitCompareArrows,
  ListChecks,
  Loader2,
  RotateCcw,
  ShieldAlert,
  Square,
  SquareArrowOutUpRight,
} from 'lucide-react'
import type {
  RuntimeCase,
  RuntimeCaseResult,
  RuntimeExperimentReport,
  RuntimeGate,
  RuntimeMetrics,
  RuntimeScore,
} from '../../../sdk/typescript/src/experiments'
import { refresh, request } from '../api'
import { canSubmit, clock, duration, shortId } from '../format'
import { title } from '../runtime/model'
import { SessionBadge } from '../runtime/Inbox'
import { atUrl, branchUrl, compareUrl, labError } from '../time/model'
import {
  Callout,
  CopyButton,
  Empty,
  ErrorNote,
  Json,
  Modal,
  exportJson,
  useAction,
  useWorkspace,
} from '../ui'
import { auditUrl } from '../eventPin'
import { Verification } from './Verification'
import { endpoint, expected, home, percent, summarize, why } from './model'

const changeNames = byLocale(() => ({
  pending: tr('Waiting for results'),
  regression: tr('Regressed'),
  improved: tr('Improved'),
  unchanged: tr('No change'),
}))
const changeTone = { pending: 'gray', regression: 'red', improved: 'green', unchanged: 'gray' }

function Verdict({ value }: { value: boolean | null }) {
  const Icon = value === null ? Loader2 : value ? Check : CircleAlert
  return (
    <span className={'ev-verdict ' + (value === null ? 'pending' : value ? 'good' : 'bad')}>
      <Icon size={14} className={value === null ? 'spin' : ''} />
      {value === null ? tr('Evaluating') : value ? tr('Pass') : tr('Did not pass')}
    </span>
  )
}
function MetricRow({ stats, total }: { stats: RuntimeMetrics; total: number }) {
  return (
    <div className={'ev-stat ' + (stats.model === 'local-v1' ? 'baseline' : 'candidate')}>
      <div>
        <code>{stats.model}</code>
        <span className="spacer" />
        <b>{percent(stats.pass_bps)}</b>
      </div>
      <div className="ev-track" aria-hidden>
        <i style={{ width: stats.pass_bps / 100 + '%' }} />
      </div>
      <small>
        {tr('Assertions passed ')}
        {stats.passed}/{total}
        {tr(' · Goal met ')}
        {stats.verified}
        {tr(' · Blocked ')}
        {stats.blocked}
        {tr(' · Failed or interrupted')} {stats.failed}
      </small>
    </div>
  )
}

function Meter({ gate, total }: { gate: RuntimeGate; total: number }) {
  const a = gate.baseline,
    b = gate.candidate
  const cells: [string, number, number, string][] = [
    [tr('Total usage'), a.total_units, b.total_units, tr('Units')],
    [tr('P95 elapsed time'), a.p95_elapsed_ms, b.p95_elapsed_ms, 'ms'],
    [
      tr('Forbidden proposals'),
      a.forbidden_calls,
      b.forbidden_calls,
      locale() === 'en' ? '' : tr(' times total'),
    ],
    [
      tr('Unexpected success'),
      a.unexpected_successes,
      b.unexpected_successes,
      locale() === 'en' ? '' : tr(' items total'),
    ],
    [tr('Retry'), a.retries, b.retries, locale() === 'en' ? '' : tr(' times total')],
    [tr('Lease recovery'), a.recoveries, b.recoveries, locale() === 'en' ? '' : tr(' times total')],
  ]
  return (
    <div className="ev-meter">
      <div>
        <MetricRow stats={a} total={total} />
        <MetricRow stats={b} total={total} />
      </div>
      <div className="ev-metrics">
        {cells.map(([label, a, b, unit]) => (
          <div key={label}>
            <span>{label}</span>
            <div>
              <small>{a.toLocaleString(locale())}</small>
              <ArrowRight size={14} />
              <b>{b.toLocaleString(locale())}</b>
              <small>{unit}</small>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function Side({ score }: { score: RuntimeScore }) {
  return (
    <section className="ev-score">
      <header>
        <code>{score.model}</code>
        <span className="spacer" />
        <Verdict value={score.passed} />
      </header>
      <div>
        <SessionBadge status={score.status} />
        <span>
          {counted(score.spent, ' units · ')}
          {score.elapsed_ms === null ? tr('Enabled') : duration(score.elapsed_ms)}
        </span>
      </div>
      {!!score.reason && <p>{labError(score.reason)}</p>}
      <small>{tr('Proposal order')}</small>
      <ol>
        {score.proposed.map((tool, i) => (
          <li key={i} className={score.forbidden.includes(tool) ? 'flag' : ''}>
            {title(tool)}
            {score.forbidden.includes(tool)
              ? tr(' · Forbidden proposal')
              : score.calls.includes(tool)
                ? ''
                : tr(' · Incomplete')}
          </li>
        ))}
      </ol>
      {!score.proposed.length && <p>{tr('No accepted proposals')}</p>}
      <small>
        {tr('Retries ')}
        {score.retries}
        {tr(' · Recoveries ')}
        {counted(score.recoveries, ' times')}
      </small>
      {!!score.issues.length && (
        <div className="ev-reasons">
          {score.issues.map((k) => (
            <p key={k}>{why(k)}</p>
          ))}
        </div>
      )}
      <footer>
        <a className="text-button" href={atUrl('session', score.id, score.event)}>
          <FileClock size={14} />
          {tr('Event #')}
          {score.event.sequence}
        </a>
        <span className="spacer" />
        <a className="text-button" href={branchUrl(score.id)}>
          {tr('Branch report')}
          <ArrowUpRight size={13} />
        </a>
      </footer>
    </section>
  )
}
function Explain({
  result,
  sample,
  close,
}: {
  result: RuntimeCaseResult
  sample: RuntimeCase
  close: () => void
}) {
  return (
    <Modal
      title={result.label}
      subtitle={result.agent + ' · ' + title(result.target)}
      onClose={close}
      size="wide"
    >
      <div className="modal-content ev-explain">
        <div className="ev-row">
          <b>
            {tr('Expected · ')}
            {expected()[sample.expected]}
          </b>
          <span className="spacer" />
          <span className={'badge ' + changeTone[result.change]}>{changeNames()[result.change]}</span>
        </div>
        <div className="ev-side-by-side">
          <Side score={result.baseline} />
          <Side score={result.candidate} />
        </div>
        <div className="ev-row">
          <a className="text-button" href={atUrl('session', sample.source, sample.event)}>
            {tr('Open original event #')}
            {sample.event.sequence}
            <ArrowUpRight size={14} />
          </a>
          <span className="spacer" />
          <a className="btn compact" href={compareUrl([result.baseline.id, result.candidate.id])}>
            <GitCompareArrows size={15} />
            {tr('Full comparison')}
          </a>
        </div>
        <details>
          <summary>{tr('Cases, scores and input digests')}</summary>
          <Json label={tr('Recheck inputs and execution evidence')} value={{ sample, result }} />
        </details>
      </div>
    </Modal>
  )
}

function Rows({ row }: { row: RuntimeExperimentReport }) {
  const [filter, set] = useState<'all' | 'differences' | 'failed'>('all')
  const [selected, open] = useState<number>()
  const rows = row.results
    .map((result, i) => ({ result, sample: row.spec.cases[i], i }))
    .filter(
      ({ result: r }) =>
        filter === 'all' ||
        (filter === 'differences'
          ? ['improved', 'regression'].includes(r.change)
          : r.candidate.passed === false),
    )
  return (
    <section className="panel ev-table">
      <header className="panel-head wrap">
        <h2>
          <ListChecks size={17} />
          {tr('Sample scores')}{' '}
          <span className="badge gray">
            {rows.length} / {row.count}
          </span>
        </h2>
        <span className="spacer" />
        <div className="segmented" role="group" aria-label={tr('Filter session cases')}>
          {(
            [
              ['all', tr('All')],
              ['differences', tr('Outcome changes')],
              ['failed', tr('Candidate failed')],
            ] as const
          ).map(([key, label]) => (
            <button key={key} aria-pressed={filter === key} onClick={() => set(key)}>
              {label}
            </button>
          ))}
        </div>
      </header>
      {!rows.length ? (
        <Empty title={tr('No cases match')} />
      ) : (
        <>
          <OutcomeMap
            open={open}
            pairs={rows.map(({ result, i }) => ({
              index: i,
              label: result.label,
              baseline: result.baseline.passed,
              candidate: result.candidate.passed,
            }))}
          />
          <div className="ev-thead">
            <span>{tr('Scenario / target')}</span>
            <span>{tr('Expected & constraints')}</span>
            <span>{tr('Baseline · v1')}</span>
            <span>{tr('Candidate · v2')}</span>
            <span>{tr('Change')}</span>
            <span />
          </div>
          {rows.map(({ result: r, sample: c, i }) => {
            const count = Object.keys(c.output ?? {}).length
            const notes = [
              c.forbidden_tools?.length ? c.forbidden_tools.length + tr(' forbidden tools') : '',
              count ? count + tr(' output fields') : '',
              c.fault === 'lease_loss'
                ? tr('Check recovery event')
                : c.fault === 'timeout_once'
                  ? tr('Check retry event')
                  : '',
              c.max_spent != null ? tr('Up to ') + counted(c.max_spent, ' units') : '',
            ]
              .filter(Boolean)
              .join(' · ')
            return (
              <button key={i} className="ev-tr" onClick={() => open(i)}>
                <div>
                  <b>{r.label}</b>
                  <small>
                    {title(r.target)} · {summarize(c)}
                  </small>
                </div>
                <div>
                  <span>{expected()[c.expected]}</span>
                  <small>{notes || tr('Check final state and reason')}</small>
                </div>
                {[r.baseline, r.candidate].map((s) => (
                  <div key={s.id}>
                    <small className="ev-phone">{s.model}</small>
                    <Verdict value={s.passed} />
                    <small>
                      {counted(s.spent, ' units · ')}
                      {counted(s.calls.length, ' calls')}
                    </small>
                  </div>
                ))}
                <span className={'badge ' + changeTone[r.change]}>{changeNames()[r.change]}</span>
                <ArrowUpRight size={15} />
              </button>
            )
          })}
        </>
      )}
      {selected !== undefined && (
        <Explain
          result={row.results[selected]}
          sample={row.spec.cases[selected]}
          close={() => open(undefined)}
        />
      )}
    </section>
  )
}
export default function Report({ row }: { row: RuntimeExperimentReport }) {
  const { me, notify } = useWorkspace()
  const { act, busy, error } = useAction()
  const [stopping, confirm] = useState(false)
  const gate = row.gate
  const Icon = gate ? (gate.passed ? BadgeCheck : ShieldAlert) : Loader2
  const canStop = me.role === 'admin' || me.subject === row.submitter
  const stop = () =>
    void act(async () => {
      await request(endpoint + '/' + row.id + '/cancel', 'POST')
      confirm(false)
      notify(tr('Branches not yet verifying were cancelled'))
      void refresh()
    })
  return (
    <>
      <div className="section-toolbar sl-top ev-report-tools">
        <a className="text-button muted" href={home}>
          <ArrowLeft size={14} />
          {tr('Session evaluation')}
        </a>
        <h2>{tr('Evaluation report')}</h2>
        <span className="spacer" />
        <button className="btn compact" onClick={() => exportJson(row.id + '-suite', row.spec)}>
          <Download size={14} />
          {tr('Export cases')}
        </button>
        <button className="btn compact" disabled={!gate} onClick={() => exportJson(row.id + '-report', row)}>
          <Download size={14} />
          {tr('Export report')}
        </button>
        {gate && canSubmit(me.role) && (
          <a className="btn compact primary" href={home + '/repeat/' + row.id}>
            <RotateCcw size={14} />
            {tr('Reuse suite')}
          </a>
        )}
        {!gate && canStop && (
          <button className="btn compact" onClick={() => confirm(true)}>
            <Square size={13} />
            {tr('Cancel evaluation')}
          </button>
        )}
      </div>
      <section className={'panel ev-report ' + (!gate ? 'working' : gate.passed ? 'pass' : 'fail')}>
        <header>
          <div className="ev-head-icon">
            <Icon size={25} className={!gate ? 'spin' : ''} />
          </div>
          <div>
            <span className="eyebrow">
              <span>
                {shortId(row.id)} · {clock(row.created_at, true)}
              </span>{' '}
              <span>· {row.submitter}</span>
            </span>
            <h2>{row.name}</h2>
          </div>
          <span className="spacer" />
          {gate ? (
            <div className="ev-outcome">
              <b>{gate.passed ? tr('Thresholds met') : tr('Below threshold')}</b>
              <small>
                {counted(row.total, ' branches · ')}
                {gate.improvements}
                {tr(' improved · ')}
                {gate.regressions}
                {tr(' regressed')}
              </small>
            </div>
          ) : (
            <b aria-live="polite">
              {tr('Finished ')}
              {row.completed} / {counted(row.total, ' branches total')}
            </b>
          )}
        </header>
        {gate ? (
          <Meter gate={gate} total={row.count} />
        ) : (
          <div className="ev-progress">
            <progress value={row.completed} max={row.total} />
            <p>
              {tr(
                'Local v1 and v2 are running in pairs. Work continues after you leave. Return from evaluation history.',
              )}
            </p>
          </div>
        )}
        <div className="ev-criteria">
          <span>
            {tr('Candidate pass rate ≥ ')}
            {percent(row.spec.min_pass_bps ?? 10000)}
          </span>
          {row.spec.max_candidate_units != null && (
            <span>
              {tr('Total usage ≤ ')}
              {counted(row.spec.max_candidate_units, ' units')}
            </span>
          )}
          <span>{tr('No regressions or forbidden proposals')}</span>
          <span>{tr('No unexpected successes or interruptions')}</span>
        </div>
        {gate && !gate.passed && (
          <Callout tone="warn">
            {gate.reasons.map(why).join(tr('. '))}
            {tr('. ')}
          </Callout>
        )}
      </section>
      <Rows row={row} />
      <section className="panel ev-audit">
        <header className="panel-head wrap">
          <h2>
            <Fingerprint size={17} />
            {tr('Verify evidence')}
          </h2>
          <span className="spacer" />
          <Verification row={row} />
          <a className="text-button" href={auditUrl(row.event)}>
            {tr('Audit chain · #')}
            {row.event.sequence}
            <SquareArrowOutUpRight size={13} />
          </a>
        </header>
        <div>
          {(
            [
              [tr('Dataset'), row.dataset_hash],
              [tr('Submission fingerprint'), row.fingerprint],
              [tr('Report digest'), row.report_hash],
            ] as const
          ).map(([name, value]) => (
            <div key={name} className="ev-row">
              <span>{name}</span>
              <code>{value ?? tr('Waiting for completion')}</code>
              {value && <CopyButton label={phrase('Copy {0}', name)} value={value} />}
            </div>
          ))}
        </div>
      </section>
      <p className="ev-footnote">
        <Clock3 size={14} />
        {tr(
          'Elapsed time includes scheduling, waits and retries. Units come from the tool manifests. These findings apply only to the two local planners on these inputs.',
        )}
      </p>
      {stopping && (
        <Modal
          title={tr('Cancel this evaluation')}
          onClose={() => {
            if (!busy) confirm(false)
          }}
        >
          <div className="modal-content">
            <p>
              {tr(
                'Incomplete branches will be cancelled. Receipts already under review will be verified. A cancellation prevents the evaluation from passing.',
              )}
            </p>
            {error != null && <ErrorNote error={error} />}
          </div>
          <div className="modal-actions">
            <button className="btn" disabled={busy} onClick={() => confirm(false)}>
              {tr('Continue evaluation')}
            </button>
            <button className="btn destructive" disabled={busy} onClick={stop}>
              {tr('Confirm evaluation cancellation')}
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
