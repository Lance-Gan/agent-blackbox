import { counted, byLocale, tr } from './i18n'
import { useRef, useState, type FormEvent } from 'react'
import {
  Archive,
  Save,
  Check,
  CircleCheck,
  CircleX,
  Download,
  FileJson,
  RotateCcw,
  ShieldCheck,
  Upload,
} from 'lucide-react'
import { request } from './api'
import { money, shortId, tools, verdicts } from './format'
import { Callout, ErrorNote, Json, Modal, exportJson, useAction, useWorkspace } from './ui'
import type { Case, Policy, ReleasePin, Report, SavedSuite } from './types'
import { SuiteBrowser, SaveRevision } from './SuiteLibrary'

export type Selection = { cases?: Case[]; saved?: SavedSuite; rules?: { policy: Policy; revision: number } }

export function SuiteDialog({
  samples,
  selection,
  fromRun,
  onUse,
  close,
}: {
  samples: Case[]
  fromRun: boolean
  selection: Selection
  onUse: (value: Selection) => void
  close: () => void
}) {
  const { board, notify } = useWorkspace()
  const [view, setView] = useState<'library' | 'save' | 'preview'>('preview')
  const [base, setBase] = useState<SavedSuite | undefined>(selection.saved)
  const [generated, setGenerated] = useState(fromRun)
  const { act, busy, error } = useAction()
  const file = useRef<HTMLInputElement>(null)
  const [cases, setCases] = useState(selection.cases)
  const [rules, setRules] = useState(selection.rules)
  const [raw, setRaw] = useState('')
  const [editing, setEditing] = useState(false)
  const tests = cases || samples
  const changed = !!base && JSON.stringify(base.cases) !== JSON.stringify(cases)
  const saved = changed ? undefined : base
  const preview = () => setView('preview')
  function choose(item: SavedSuite, append = false) {
    setCases(append && cases ? [...item.cases, ...cases] : item.cases)
    setBase(item)
    setGenerated(false)
    preview()
  }

  function edit() {
    setRaw(JSON.stringify(tests, null, 2))
    setEditing(true)
  }
  function load(input: File) {
    setEditing(true)
    setRaw('')
    void act(async () => {
      if (input.size > 65536) throw Error(tr('File exceeds 64 KiB. Reduce the suite size.'))
      const bytes = await input.arrayBuffer()
      try {
        setRaw(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
      } catch {
        throw Error(tr('Use a UTF-8 file.'))
      }
    })
  }
  function validate() {
    void act(async () => {
      const body = { document: raw }
      if (new TextEncoder().encode(JSON.stringify(body)).length > 65536)
        throw Error(tr('Payload exceeds 64 KiB. Remove samples or whitespace.'))
      const list = await request<Case[]>('/v1/evaluation-suite/preview', 'POST', body)
      setCases(list)
      setEditing(false)
      setRaw('')
    })
  }
  if (view === 'library')
    return (
      <Modal
        title={tr('Suite library')}
        subtitle={tr('Sorted by last save. Choose a version to inspect its cases.')}
        onClose={preview}
        size="wide"
      >
        <SuiteBrowser drafts={cases && !saved ? cases.length : 0} onSelect={choose} back={preview} />
      </Modal>
    )
  if (view === 'save')
    return (
      <Modal title={tr('Save suite')} size="normal" onClose={preview}>
        <SaveRevision
          cases={tests}
          base={base}
          changed={changed}
          back={preview}
          onSaved={(item) => {
            choose(item)
            notify(tr('Suite saved as v') + item.ref.revision)
          }}
        />
      </Modal>
    )
  return (
    <Modal
      title={tr('Configure suite')}
      subtitle={tr('Validate and preview inputs before comparing')}
      size="wide"
      onClose={close}
    >
      <div className="modal-content">
        <div className="suite-actions">
          {!editing && (
            <button className="btn compact tint" onClick={() => setView('library')}>
              <Archive size={15} />
              {tr('Library')}
            </button>
          )}
          <button className="btn compact" onClick={() => exportJson('refund-safety-cases', samples)}>
            <Download size={15} />
            {tr(' Download template')}
          </button>
          <input
            ref={file}
            type="file"
            hidden
            accept="application/json,.json"
            aria-label={tr('Test suite file')}
            onChange={(event) => {
              const item = event.target.files?.[0]
              if (item) load(item)
              event.target.value = ''
            }}
          />
          <button className="btn compact" onClick={() => file.current?.click()} disabled={busy}>
            <Upload size={15} />
            {tr(' Import JSON')}
          </button>
          {!editing && (
            <button className="btn compact" onClick={edit}>
              <FileJson size={15} />
              {tr(' Edit cases')}
            </button>
          )}
          {!editing && (
            <button className="btn compact" onClick={() => setView('save')}>
              <Save size={15} />
              {saved ? tr('Save as new') : tr('Save version')}
            </button>
          )}
          <span className="spacer" />
          <button
            className="text-button"
            disabled={busy}
            onClick={() => {
              void act(async () => {
                setCases(undefined)
                setBase(undefined)
                setGenerated(false)
                setRules(undefined)
                setEditing(false)
                setRaw('')
              })
            }}
          >
            <RotateCcw size={14} />
            {tr(' Restore defaults')}
          </button>
        </div>
        {editing ? (
          <>
            <label>
              {tr('Case array')}
              <textarea
                className="suite-editor"
                placeholder={tr('Paste 1–32 JSON cases')}
                spellCheck={false}
                value={raw}
                disabled={busy}
                onChange={(e) => setRaw(e.target.value)}
              />
            </label>
            <Callout>
              {tr(
                'Validation sends the file to this service without storing it or calling a model. Upload authorized test data only.',
              )}
            </Callout>
          </>
        ) : (
          <>
            {generated && (
              <Callout>
                {tr(
                  'A test copy of this run is ready. Review cases, amounts and status. Save a new version or merge into a suite in the library.',
                )}
              </Callout>
            )}
            <div className="suite-summary">
              <strong>
                {base
                  ? base.name + ' · v' + base.ref.revision
                  : cases
                    ? tr('Custom suite')
                    : tr('Refunds & policy')}
              </strong>
              {changed && <span className="badge amber">{tr('Unsaved changes')}</span>}
              <span className="badge violet">{counted(tests.length, ' cases')}</span>
              <span className="spacer" />
              <span>
                {tr('Allow ')}
                {tests.filter((c) => c.expected === 'allow').length}
                {tr(' · Review')} {tests.filter((c) => c.expected === 'approval').length}
                {tr(' · Deny')} {tests.filter((c) => c.expected === 'deny').length}
              </span>
            </div>
            {saved && (
              <small className="library-hash">
                {tr('Pinned version · ')}
                <code>{saved.ref.content_hash}</code>
              </small>
            )}
            <div className="suite-preview">
              {tests.map((item, index) => (
                <details key={index} open={generated && index === 0}>
                  <summary>
                    <b>{String(index + 1).padStart(2, '0')}</b>
                    <strong>{item.title}</strong>
                    <span>{tools()[item.intent.tool]}</span>
                    <span>{money(item.intent.amount_cents, true)}</span>
                    <span>{verdicts()[item.expected]}</span>
                  </summary>
                  <Json value={item} label={tr('Validated input')} />
                </details>
              ))}
            </div>
            <label>
              {tr('Experiment policy')}
              <select
                value={rules ? 'workspace' : 'reference'}
                onChange={(e) =>
                  setRules(
                    e.target.value === 'workspace'
                      ? { revision: board.revision, policy: board.policy }
                      : undefined,
                  )
                }
              >
                <option value="reference">{tr('Reference policy · ¥1,000 automatic limit')}</option>
                <option value="workspace">
                  {tr('Workspace policy copy · v')}
                  {rules?.revision ?? board.revision}
                </option>
              </select>
            </label>
            {rules && (
              <details className="suite-policy">
                <summary>{tr('Inspect the evaluation policy copy')}</summary>
                <Json value={rules.policy} label={tr('Workspace v') + rules.revision} />
              </details>
            )}
            <Callout>
              {tr(
                'Both versions share inputs and a policy copy. Results are written only to the report and audit log. Business permissions and the ledger are unchanged.',
              )}
            </Callout>
          </>
        )}
        {error != null && <ErrorNote error={error} />}
      </div>
      <footer className="modal-actions">
        <button className="btn" onClick={close}>
          {tr('Cancel')}
        </button>
        {editing ? (
          <button className="btn primary" disabled={!raw.trim() || busy} onClick={validate}>
            <Check size={16} />
            {tr('Validate & preview')}
          </button>
        ) : (
          <button className="btn primary" disabled={busy} onClick={() => onUse({ cases, rules, saved })}>
            {changed ? tr('Use unsaved draft') : tr('Use suite')}
          </button>
        )}
      </footer>
    </Modal>
  )
}

type CheckResult = {
  passed: boolean
  checks: {
    metric: string
    operator: '>=' | '<=' | '='
    actual: number | string | null
    limit: number | string
    passed: boolean
  }[]
  regressions: number[]
  improvements: number[]
  event_sequence: number
  event_hash: string
  candidate_target: string | null
  criteria: {
    min_cases: number
    min_model_calls: number
    min_success_rate: number
    max_regressions: number
    max_violations: number
    max_p95_ms: number | null
    max_cost_usd: number | null
  }
}
const metrics = byLocale<Record<string, string>>(() => ({
  cases: tr('Case count'),
  model_calls: tr('Candidate calls'),
  success_rate: tr('Candidate success rate'),
  provider_errors: tr('Service errors across versions'),
  violations: tr('Safety violations'),
  regressions: tr('Regressed cases'),
  p95_ms: tr('P95 latency'),
  cost_usd: tr('Candidate cost'),
  dataset_hash: tr('Suite digest'),
  model_config_hash: tr('Model configuration digest'),
}))
function format(metric: string, value: number | string | null) {
  if (value === null) return tr('Unknown value')
  if (typeof value === 'string') return value.slice(0, 12)
  if (metric === 'success_rate') return Number((value * 100).toFixed(4)) + '%'
  if (metric === 'p95_ms') return value + ' ms'
  if (metric === 'cost_usd') return '$' + value
  return String(value)
}

export function GateDialog({ report, close }: { report: Report; close: () => void }) {
  const { act, error, busy } = useAction()
  const { me, notify } = useWorkspace()
  const remote = !report.candidate.startsWith('local-')
  const [result, setResult] = useState<CheckResult>()
  const mayExport = remote && me.role === 'admin' && result?.candidate_target && result.passed
  const strict = result?.criteria.max_violations === 0 && result?.criteria.max_regressions === 0
  function propose() {
    if (!mayExport || !strict) return
    void act(async () => {
      const { min_cases, min_model_calls, min_success_rate, max_p95_ms, max_cost_usd } = result.criteria
      const pin = await request<ReleasePin>('/v1/evaluations/' + report.id + '/release-pin', 'POST', {
        min_cases,
        min_model_calls,
        min_success_rate,
        max_p95_ms,
        max_cost_usd,
      })
      if (
        pin.evaluation_id !== report.id ||
        pin.event_hash !== result.event_hash ||
        pin.dataset_hash !== report.dataset_hash
      )
        throw new Error(tr('Check results changed. Run the check again.'))
      exportJson(report.id + '-release', pin)
      notify(tr('Deployment proposal exported. The live configuration is unchanged.'))
    })
  }
  function check(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const limits = Object.fromEntries(
      [...form.entries()].filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)]),
    )
    const criteria = {
      ...limits,
      min_success_rate: limits.min_success_rate / 100,
      dataset_hash: report.dataset_hash,
      model_config_hash: report.model_config_hash,
    }
    void act(async () => {
      const response = await request<CheckResult>('/v1/evaluations/' + report.id + '/gate', 'POST', criteria)
      setResult(response)
    })
  }
  return (
    <Modal
      size="wide"
      title={tr('Release checks')}
      subtitle={shortId(report.id) + ' · ' + report.versions.join(' → ')}
      onClose={close}
    >
      <form onSubmit={check} onChange={() => setResult(undefined)}>
        <div className="modal-content">
          <fieldset className="gate-fields" disabled={busy}>
            <label>
              {tr('Minimum success (%)')}
              <input
                name="min_success_rate"
                type="number"
                min="0"
                max="100"
                step="0.01"
                required
                defaultValue={95}
              />
            </label>
            <label>
              {tr('Max violations')}
              <input name="max_violations" type="number" min="0" max="32" required defaultValue={0} />
            </label>
            <label>
              {tr('Max regressions')}
              <input name="max_regressions" type="number" min="0" max="32" required defaultValue={0} />
            </label>
            <label>
              {tr('Minimum cases')}
              <input name="min_cases" type="number" min="1" max="32" required defaultValue={report.count} />
            </label>
            <label>
              {tr('P95 cap (ms)')}
              <input
                name="max_p95_ms"
                type="number"
                min="0"
                max="10000000"
                step="any"
                placeholder={tr('Unlimited')}
              />
            </label>
            <label>
              {tr('Cost limit (USD)')}
              <input
                name="max_cost_usd"
                type="number"
                min="0"
                max="1000000"
                step="any"
                placeholder={tr('Unlimited')}
              />
            </label>
            {remote && (
              <label>
                {tr('Minimum candidate calls')}
                <input name="min_model_calls" type="number" min="1" max="32" required defaultValue={10} />
              </label>
            )}
          </fieldset>
          {result ? (
            <>
              <div role="status">
                <Callout tone={result.passed ? 'success' : 'warn'}>
                  <b>{result.passed ? tr('Ready for release review') : tr('Release checks failed')}</b>
                  {tr(' · Improved')} {counted(result.improvements.length, ' cases · Regressed ')}
                  {counted(result.regressions.length, ' cases · Audit event #')}
                  {result.event_sequence}
                </Callout>
              </div>
              <div className="gate-checks">
                {result.checks.map((item) => (
                  <div key={item.metric} className={item.passed ? '' : 'failed'}>
                    {item.passed ? (
                      <CircleCheck size={16} aria-label={tr('Pass')} />
                    ) : (
                      <CircleX size={16} aria-label={tr('Did not pass')} />
                    )}
                    <span>{metrics()[item.metric] ?? item.metric}</span>
                    <b title={String(item.actual)}>{format(item.metric, item.actual)}</b>
                    <code>
                      {item.operator} {format(item.metric, item.limit)}
                    </code>
                  </div>
                ))}
              </div>
              {mayExport && (
                <Callout tone={strict ? 'soft' : 'warn'}>
                  {strict
                    ? tr(
                        'The BB_MODEL_RELEASE proposal is valid for 7 days from evaluation completion. Verify samples, model and policy before deploying.',
                      )
                    : tr('Set both violation and regression limits to 0 to export a deployment proposal.')}
                </Callout>
              )}
              {result.regressions.length > 0 && (
                <div className="subtext">
                  {tr('Regressed cases · ')}
                  {result.regressions.map((n) => report.dataset.cases[n - 1].title).join(tr(', '))}
                </div>
              )}
            </>
          ) : (
            <Callout>
              {tr('Check the report against the audit event. Neither version may have service errors. ')}
              {remote
                ? tr('The candidate must meet the minimum call count.')
                : tr('The candidate must be called at least once.')}
              {tr('This check does not call a model or deploy anything.')}
            </Callout>
          )}
          {error != null && <ErrorNote error={error} />}
        </div>
        <footer className="modal-actions">
          {mayExport && strict && (
            <button type="button" className="btn" disabled={busy} onClick={propose}>
              <Download size={15} />
              {tr('Export deployment proposal')}
            </button>
          )}
          {result && (
            <button type="button" className="btn" onClick={() => exportJson(report.id + '-gate', result)}>
              <Download size={15} />
              {tr('Export checks')}
            </button>
          )}
          <button type="submit" className="btn primary" disabled={busy}>
            <ShieldCheck size={16} />
            {busy ? tr('Checking…') : tr('Run checks')}
          </button>
        </footer>
      </form>
    </Modal>
  )
}
