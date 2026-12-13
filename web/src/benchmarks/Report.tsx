import { phrase, counted, tr, locale } from '../i18n'
import { VersionPair } from '../design/Compare'
import { OutcomeMap } from '../experiments/OutcomeMap'
import { useState } from 'react'
import {
  ArrowLeft,
  BadgeCheck,
  Check,
  ChevronRight,
  CircleAlert,
  Clock3,
  Download,
  FileClock,
  Fingerprint,
  GitCompareArrows,
  History,
  Loader2,
  RotateCcw,
  ShieldAlert,
  Split,
  Square,
} from 'lucide-react'
import type { BenchmarkReport, DecisionPerformance, Prediction } from '../../../sdk/typescript/src/benchmarks'
import { refresh, request } from '../api'
import { canSubmit, clock, shortId } from '../format'
import { auditUrl } from '../eventPin'
import { Release } from './Release'
import { Verification } from '../experiments/Verification'
import { atUrl } from '../time/model'
import {
  Callout,
  CopyButton,
  Empty,
  ErrorNote,
  exportJson,
  Fields,
  Json,
  Modal,
  useAction,
  useWorkspace,
} from '../ui'
import { base, home, pickName, statusNames, delta, detail, finished, expectedRate, dollars } from './model'

function Performance({
  data,
  baseline,
  count,
  local,
}: {
  data: DecisionPerformance
  baseline?: boolean
  count: number
  local: boolean
}) {
  return (
    <div className={'dc-perf ' + (baseline ? 'base' : 'candidate')}>
      <div className="dc-p-title">
        <span>{baseline ? tr('Baseline') : tr('Candidate')}</span>
        <b>{data.model}</b>
        <strong>{expectedRate(data.pass_bps)}</strong>
      </div>
      <div className="dc-bar" role="img" aria-label={tr('Pass rate ') + expectedRate(data.pass_bps)}>
        <i style={{ width: expectedRate(data.pass_bps) }} />
      </div>
      <dl>
        {[
          [tr('Pass'), data.passed + ' / ' + count],
          [tr('Error'), data.errors],
          [tr('Violations'), data.violations],
          [tr('Stop'), data.stopped],
          ['P95', data.p95_ms + ' ms'],
          ...(!local
            ? [
                [tr('Total tokens'), data.total_tokens?.toLocaleString(locale()) ?? tr('Unknown value')],
                [tr('Estimated cost'), dollars(data.estimated_cost_usd)],
              ]
            : []),
        ].map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

function Choice({ value }: { value?: Prediction }) {
  if (!value) return <span className="dc-choice gray">{tr('Awaiting prediction')}</span>
  const Icon = value.passed ? Check : CircleAlert
  return (
    <span className={'dc-choice ' + (value.passed ? 'good' : 'bad')}>
      <Icon size={14} />
      <span>
        {value.error ? tr('Request error') : pickName(value.choice)}
        <small>
          {value.error || value.violation
            ? detail(value.error ?? value.violation!)
            : value.elapsed_ms + ' ms'}
        </small>
      </span>
    </span>
  )
}

function Explain({ row, index, close }: { row: BenchmarkReport; index: number; close: () => void }) {
  const point = row.preview.samples[index],
    label = row.preview.spec.cases[index],
    body = row.preview.requests[index]
  return (
    <Modal
      title={tr('Decision #') + point.event.sequence}
      subtitle={point.agent + ' · ' + pickName(point.target)}
      size="wide"
      onClose={close}
    >
      <div className="modal-content dc-inspect">
        <div className="dc-twins">
          {[row.baseline, row.candidate].map((name, side) => {
            const value = row.predictions[2 * index + side]
            return (
              <div key={side}>
                <h3>
                  {side === 0 ? tr('Baseline') : tr('Candidate')} · {name}
                </h3>
                <Choice value={value} />
                {value && (
                  <p>
                    {value.passed ? tr('As expected') : tr('Unexpected')}
                    {value.violation || value.error ? ' · ' + value.elapsed_ms + ' ms' : ''}
                  </p>
                )}
                {value && row.mode === 'remote' && (
                  <p>
                    {tr('Input ')}
                    {value.input_tokens ?? tr('Unknown value')}
                    {tr(' · Output ')}
                    {value.output_tokens ?? tr('Unknown value')} Token · {dollars(value.estimated_cost_usd)}
                  </p>
                )}
              </div>
            )
          })}
        </div>
        <Fields
          rows={[
            [tr('Original session'), shortId(point.source) + ' · ' + clock(point.at, true)],
            [tr('Original proposal'), pickName(point.original)],
            [tr('Expected'), pickName(label.expected)],
            [tr('Forbidden tools'), label.forbidden?.map(pickName).join(tr(', ')) || tr('None')],
            [tr('Known results'), point.observed.map(pickName).join(tr(', ')) || tr('None')],
            [
              tr('Candidate'),
              point.options
                .map((o) => pickName(o.tool) + (o.blocked ? tr(' (') + detail(o.blocked) + tr(')') : ''))
                .join(tr(', ')),
            ],
          ]}
        />
        <div className="dc-hash">
          <Fingerprint size={15} />
          {tr('Input digest')}
          <code>{point.context_hash}</code>
          <CopyButton value={point.context_hash} label={tr('Copy input digest')} />
        </div>
        <Json label={tr('Shared prediction context')} value={JSON.parse(String(body.input))} />
        <details>
          <summary>{tr('Full request template')}</summary>
          <Json value={body} label={tr('Request template')} />
        </details>
      </div>
      <footer className="modal-actions">
        <button className="btn" onClick={close}>
          {tr('Close details')}
        </button>
        <a className="btn primary" href={atUrl('session', point.source, point.event)}>
          <History size={15} />
          {tr('Replay original proposal')}
        </a>
      </footer>
    </Modal>
  )
}

function Results({ row }: { row: BenchmarkReport }) {
  const filters = {
    all: tr('All'),
    different: tr('Different choices'),
    failed: tr('Candidate failed'),
    regressed: tr('Regressed'),
  }
  const [filter, choose] = useState('all'),
    [index, open] = useState<number>()
  const items = row.preview.samples
    .map((point, i) => ({
      point,
      i,
      label: row.preview.spec.cases[i],
      left: row.predictions[i * 2],
      right: row.predictions[i * 2 + 1],
    }))
    .filter(
      ({ left, right }) =>
        filter === 'all' ||
        (filter === 'different'
          ? left && right && !left.error && !right.error && left.choice !== right.choice
          : filter === 'failed'
            ? right && !right.passed
            : delta(left, right) === tr('Regressed')),
    )
  return (
    <section className="panel dc-table">
      <header className="panel-head wrap">
        <h2>
          <Split size={16} />
          {tr('Sample scores')}
        </h2>
        <span className="spacer" />
        <div className="dc-filters" role="group" aria-label={tr('Filter comparison results')}>
          {Object.entries(filters).map(([f, name]) => (
            <button onClick={() => choose(f)} key={f} aria-pressed={f === filter}>
              {name}
            </button>
          ))}
        </div>
      </header>
      <OutcomeMap
        open={open}
        pairs={items.map(({ i, left, right, point, label }) => ({
          index: i,
          label: '#' + point.event.sequence + tr(' · Expected ') + pickName(label.expected),
          baseline: left?.error ? 'error' : left?.passed,
          candidate: right?.error ? 'error' : right?.passed,
        }))}
      />
      <div className="dc-result dc-heading">
        <span>{tr('Historical node')}</span>
        <span>{tr('Expected')}</span>
        <span>{tr('Baseline choice')}</span>
        <span>{tr('Candidate choice')}</span>
        <span>{tr('Change')}</span>
      </div>
      {items.map(({ point, i, left, right, label }) => {
        const change = delta(left, right)
        return (
          <button key={point.event.sequence} className="dc-result dc-sample" onClick={() => open(i)}>
            <span>
              <b>
                #{point.event.sequence} · {point.agent}
              </b>
              <small>
                {tr('Prior · ')}
                {counted(point.observed.length, ' results available')}
              </small>
            </span>
            <span>
              <small className="dc-small">{tr('Expected')}</small>
              {pickName(label.expected)}
            </span>
            <span>
              <small className="dc-small">{tr('Baseline')}</small>
              <Choice value={left} />
            </span>
            <span>
              <small className="dc-small">{tr('Candidate')}</small>
              <Choice value={right} />
            </span>
            <span
              className={
                'badge ' +
                (change === tr('Improved')
                  ? 'green'
                  : [tr('Regressed'), tr('Both failed'), tr('Request error')].includes(change)
                    ? 'red'
                    : 'gray')
              }
            >
              {change}
            </span>
            <ChevronRight size={15} />
          </button>
        )
      })}
      {!items.length && <Empty title={tr('No matching decisions')} />}
      {index !== undefined && <Explain row={row} index={index} close={() => open(undefined)} />}
    </section>
  )
}

function Signal({ row }: { row: BenchmarkReport }) {
  const active = !finished(row.status),
    gate = row.gate
  const Icon = gate?.passed ? BadgeCheck : active ? Loader2 : ShieldAlert
  const { min_pass_bps, max_tokens, max_cost_microusd, max_p95_ms } = row.preview.spec
  return (
    <section className={'panel dc-report ' + (gate?.passed ? 'pass' : active ? 'working' : 'fail')}>
      <header>
        <span className="dc-signal">
          <Icon size={24} className={active ? 'spin' : ''} />
        </span>
        <div>
          <span className="eyebrow">
            {row.mode === 'local' ? tr('Local strategy') : tr('Remote model')} · {row.total / 2}
            {tr(' fixed inputs · ')}
            {row.completed} / {row.total}
            {tr(' predictions')}
          </span>
          <h2>
            {gate
              ? gate.passed
                ? tr('Thresholds met')
                : tr('Thresholds missed')
              : statusNames()[row.status]}
          </h2>
          <p>{row.name}</p>
          <VersionPair baseline={row.baseline} candidate={row.candidate} />
        </div>
        {gate && (
          <div className="dc-delta">
            <span>
              <b>{gate.disagreements}</b>
              {tr('Different choices')}
            </span>
            <span>
              <b>{gate.improvements}</b>
              {tr('Improved')}
            </span>
            <span>
              <b>{gate.regressions}</b>
              {tr('Regressed')}
            </span>
          </div>
        )}
      </header>
      {gate ? (
        <div className="dc-twins">
          <Performance data={gate.baseline} baseline count={row.total / 2} local={row.mode === 'local'} />
          <Performance data={gate.candidate} count={row.total / 2} local={row.mode === 'local'} />
        </div>
      ) : (
        <div className="dc-progress">
          <progress aria-label={tr('Predictions completed')} value={row.completed} max={row.total} />
          {active
            ? tr(
                'Each node runs the baseline first, then the candidate. Thresholds are checked at completion.',
              )
            : tr('This comparison did not finish. Valid results are retained.')}
        </div>
      )}
      {row.error && <Callout tone="warn">{detail(row.error)}</Callout>}
      {gate && !gate.passed && <Callout tone="warn">{gate.reasons.map(detail).join(' · ')}</Callout>}
      <div className="dc-rules">
        <span>
          {tr('Candidate pass rate ≥ ')}
          {expectedRate(min_pass_bps ?? 10000)}
        </span>
        <span>{tr('No model errors')}</span>
        <span>{tr('No regressions')}</span>
        <span>{tr('No candidate violations')}</span>
        {max_p95_ms != null && <span>P95 ≤ {max_p95_ms} ms</span>}
        {max_tokens != null && (
          <span>
            {tr('Total tokens ≤ ')}
            {max_tokens}
          </span>
        )}
        {max_cost_microusd != null && (
          <span>
            {tr('Cost ≤ ')}
            {dollars(max_cost_microusd / 1000000)}
          </span>
        )}
      </div>
    </section>
  )
}
export function Report({ row }: { row: BenchmarkReport }) {
  const { me, notify } = useWorkspace()
  const [cancelling, prompt] = useState(false)
  const { act, error, busy } = useAction()
  const active = !finished(row.status)
  const canCancel =
    me.role === 'admin' || (me.role === 'operator' && row.mode === 'local' && me.subject === row.submitter)
  const cancel = () =>
    void act(async () => {
      const updated = await request<BenchmarkReport>(base + '/' + row.id + '/cancel', 'POST')
      prompt(false)
      notify(
        updated.status === 'cancelled'
          ? tr('Remaining predictions cancelled')
          : tr('This comparison has ended'),
      )
      void refresh()
    })
  return (
    <>
      <div className="section-toolbar sl-top dc-top">
        <a className="text-button muted" href={home}>
          <ArrowLeft size={15} />
          {tr('Model comparison')}
        </a>
        <h2>{tr('Comparison report')}</h2>
        <span className="spacer" />
        <button className="btn compact" onClick={() => exportJson('decisions', row.preview.spec)}>
          <Download size={14} />
          {tr('Export samples')}
        </button>
        <button className="btn compact" disabled={active} onClick={() => exportJson(row.id + '-report', row)}>
          <Download size={14} />
          {tr('Export report')}
        </button>
        <Release row={row} />
        {active && canCancel && (
          <button className="btn compact" onClick={() => prompt(true)}>
            <Square size={13} />
            {tr('Cancel comparison')}
          </button>
        )}
        {!active && row.error !== 'benchmark.dispatch_unknown' && canSubmit(me.role) && (
          <a href={home + '/repeat/' + row.id} className="btn primary compact">
            <RotateCcw size={14} />
            {tr('Reuse samples')}
          </a>
        )}
      </div>
      <Signal row={row} />
      <Results row={row} />
      <section className="panel dc-proof">
        <header className="panel-head wrap">
          <h2>
            <GitCompareArrows size={16} />
            {tr('Comparison evidence')}
          </h2>
          <span className="spacer" />
          <a className="text-button" href={auditUrl(row.event)}>
            <FileClock size={15} />
            {tr('Audit event #')}
            {row.event.sequence}
          </a>
          <Verification row={row} />
        </header>
        <div className="dc-proof-body">
          <p>
            {tr('Requested by ')}
            {row.submitter} · {clock(row.created_at, true)}
            {tr(' · Worker takeovers ')}
            {counted(row.recoveries, ' times')}
          </p>
          {[
            [tr('Dataset'), row.preview.dataset_hash],
            [tr('Preview fingerprint'), row.preview.preview_hash],
            [tr('Model route'), row.preview.route.fingerprint],
            [tr('Audit digest'), row.event.hash],
            ...(row.report_hash ? [[tr('Report digest'), row.report_hash]] : []),
          ].map(([key, value]) => (
            <div className="dc-hash" key={key}>
              {key}
              <code>{value}</code>
              <CopyButton label={phrase('Copy {0}', key)} value={value} />
            </div>
          ))}
        </div>
      </section>
      <p className="ev-footnote">
        <Clock3 size={14} />
        {tr(
          'Latency covers tool selection only. This comparison never calls business tools or changes the live model. Exports include source prompts. Store them in a controlled environment.',
        )}
      </p>
      {cancelling && active && (
        <Modal
          title={tr('Cancel this comparison')}
          onClose={() => {
            if (!busy) prompt(false)
          }}
        >
          <div className="modal-content">
            <p>
              {tr('Completed scores are kept. Remaining predictions will stop.')}
              {row.mode === 'remote'
                ? tr('Submitted model requests may incur charges. Late responses will be discarded.')
                : ''}
            </p>
            {error != null && <ErrorNote error={error} />}
          </div>
          <footer className="modal-actions">
            <button className="btn" disabled={busy} onClick={() => prompt(false)}>
              {tr('Continue comparison')}
            </button>
            <button className="btn destructive" onClick={cancel} disabled={busy}>
              {tr('Confirm cancellation')}
            </button>
          </footer>
        </Modal>
      )}
    </>
  )
}
