import { counted, byLocale, tr } from '../i18n'
import { useState } from 'react'
import { ArrowUpRight, Download, FileCheck2, RefreshCw, ShieldCheck } from 'lucide-react'
import type {
  BenchmarkReport,
  RuntimeReleasePin,
  RuntimeReleases,
} from '../../../sdk/typescript/src/benchmarks'
import { request, useApi } from '../api'
import { clock } from '../format'
import { explainRuntime, title } from '../runtime/model'
import {
  Callout,
  DialogTrigger,
  ErrorNote,
  Fields,
  Json,
  Loading,
  Modal,
  exportJson,
  useAction,
  useWorkspace,
} from '../ui'
import { base, maxDecisionPoints, reportUrl } from './model'
import './release.css'

const statuses = byLocale(() => ({
  unconfigured: tr('Not configured'),
  open: tr('Not enforced'),
  pending: tr('Waiting for deployment evidence'),
  approved: tr('All configured scopes passed'),
  partial: tr('Some scopes failed'),
  blocked: tr('Did not pass'),
}))
export function Admission() {
  const { me } = useWorkspace()
  const enabled = me.mode === 'self-hosted'
  const result = useApi<RuntimeReleases>('/v1/runtime/releases', enabled)
  if (!enabled) return null
  if (result.error) return <ErrorNote error={result.error} retry={() => void result.refetch()} />
  const value = result.data
  if (!value) return <Loading text={tr('Checking model release status')} />
  if (value.state === 'unconfigured') return null
  return (
    <section className="panel pr-overview">
      <header className="panel-head wrap">
        <h2>
          <ShieldCheck size={16} />
          {tr('Remote model release checks')}
        </h2>
        <code>{value.model}</code>
        <span
          className={
            'badge ' + (value.state === 'approved' ? 'green' : value.state === 'blocked' ? 'red' : 'amber')
          }
        >
          {statuses()[value.state]}
        </span>
        <span className="spacer" />
        <button
          type="button"
          className="text-button"
          disabled={result.isFetching}
          onClick={() => void result.refetch()}
        >
          <RefreshCw size={13} />
          {tr('Reconcile again')}
        </button>
      </header>
      <div>
        <p>
          {value.state === 'open'
            ? tr(
                'This deployment does not require comparison reports for remote planning. Agent grants and write approvals still apply.',
              )
            : tr(
                'Remote planning is restricted to verified combinations of agent, target and extra observations. Tool predictions and refund models require separate grants.',
              )}
        </p>
        {value.entries.map((e) => (
          <div
            className="pr-line"
            key={e.benchmark_id + '-' + e.agent + '-' + e.target + '-' + e.observations.join()}
          >
            <div>
              <b>
                {e.agent} · {title(e.target)}
              </b>
              {e.observations.length > 0 && (
                <p>
                  {tr('Extra observations · ')}
                  {e.observations.map(title).join(tr(', '))}
                </p>
              )}
              <p>
                {e.allowed && e.expires_at
                  ? tr('Valid through ') + clock(e.expires_at, true)
                  : explainRuntime(e.reason ?? 'runtime.release_evidence')}
              </p>
            </div>
            <span className={'badge ' + (e.allowed ? 'green' : 'amber')}>
              {e.allowed ? tr('Evidence valid') : tr('Blocked')}
            </span>
            <a href={reportUrl(e.benchmark_id)} className="text-button">
              {tr('Comparison report')}
              <ArrowUpRight size={13} />
            </a>
          </div>
        ))}
      </div>
    </section>
  )
}

function Proposal({ row, close }: { row: BenchmarkReport; close: () => void }) {
  const { act, error, busy } = useAction()
  const [pin, show] = useState<RuntimeReleasePin>()
  const count = new Set(row.preview.samples.map((p) => p.context_hash)).size
  const [min, threshold] = useState(String(count))
  const [days, period] = useState('7')
  const valid = /^[1-9][0-9]?$/.test(min) && Number(min) <= maxDecisionPoints
  const items = [...new Set(row.preview.samples.map((p) => p.agent + ' · ' + title(p.target)))]
  const prices = row.preview.route.rates?.candidate
  const generate = () =>
    void act(async () => {
      const rules = { max_age_seconds: Number(days) * 86400, min_cases: Number(min) }
      const result = await request<RuntimeReleasePin>(base + '/' + row.id + '/release-pin', 'POST', rules)
      if (
        result.benchmark_id !== row.id ||
        result.event_hash !== row.event.hash ||
        result.dataset_hash !== row.preview.dataset_hash ||
        result.report_hash !== row.report_hash ||
        result.min_cases !== rules.min_cases ||
        result.max_age_seconds !== rules.max_age_seconds
      )
        throw new Error(
          tr('The returned configuration differs from this report or its review criteria. Check again.'),
        )
      show(result)
    })
  return (
    <Modal
      title={tr('Remote model release checks')}
      subtitle={tr('Exporting does not change this deployment')}
      onClose={close}
      size="wide"
    >
      <div className="modal-content pr-body">
        <div className="pr-route">
          <ShieldCheck size={20} />
          <div>
            <span>{tr('Candidate version')}</span>
            <b>{row.candidate}</b>
          </div>
          <div>
            <span>{tr('Distinct inputs')}</span>
            <b>
              {count}
              {tr(' groups')}
            </b>
          </div>
          <div>
            <span>{tr('Source event')}</span>
            <b>#{row.event.sequence}</b>
          </div>
        </div>
        <Fields
          rows={[
            [tr('Review scope'), items.join(tr(', '))],
            [
              tr('Expected tool choices'),
              Array.from(new Set(row.preview.spec.cases.map((c) => c.expected)))
                .map((t) => (t === 'stop' ? tr('Voluntary stop') : title(t)))
                .join(tr(', ')),
            ],
            ...(prices
              ? [
                  [tr('Per million tokens'), tr('Input $') + prices[0] + tr(' · Output $') + prices[1]] as [
                    string,
                    string,
                  ],
                ]
              : []),
          ]}
        />
        {pin ? (
          <>
            <Callout tone="success">
              {tr(
                'Report matches current tool grants. The candidate has not been activated. Have the deployment owner independently check the model endpoint, version, prices and scope.',
              )}
            </Callout>
            <p>
              {tr('Merge this entry into ')}
              <code>BB_RUNTIME_RELEASES</code>
              {tr(' and retain other verified scopes. Enable ')} <code>BB_RUNTIME_RELEASE_REQUIRED</code>
              {tr(' on both the API and worker. Validity starts when the report completes.')}
            </p>
            <Json label={tr('Deployment evidence · Single scope')} value={[pin]} />
          </>
        ) : (
          <>
            <div className="pr-form">
              <label>
                {tr('Report validity')}
                <select value={days} disabled={busy} onChange={(e) => period(e.target.value)}>
                  {[1, 3, 7, 14, 30, 90].map((d) => (
                    <option key={d} value={d}>
                      {counted(d, ' days')}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {tr('Minimum distinct inputs')}
                <input
                  type="number"
                  min={1}
                  max={maxDecisionPoints}
                  value={min}
                  disabled={busy}
                  onChange={(e) => threshold(e.target.value)}
                />
              </label>
            </div>
            <Callout>
              {tr(
                'Only remote comparisons within one grant scope qualify. The candidate must pass every sample, cover every graph step and include full token and cost records. Validity starts at completion.',
              )}
            </Callout>
            {error != null && <ErrorNote error={error} />}
          </>
        )}
      </div>
      <footer className="modal-actions dc-footer">
        <button className="btn" disabled={busy} onClick={close}>
          {tr('Close')}
        </button>
        {pin ? (
          <button className="btn primary" onClick={() => exportJson(row.id + '-release', [pin])}>
            <Download size={15} />
            {tr('Download release config')}
          </button>
        ) : (
          <button className="btn primary" disabled={busy || !valid} onClick={generate}>
            <FileCheck2 size={16} />
            {busy ? tr('Checking') : tr('Verify & generate config')}
          </button>
        )}
      </footer>
    </Modal>
  )
}

export function Release({ row }: { row: BenchmarkReport }) {
  const { me } = useWorkspace()
  const [open, set] = useState(false)
  if (me.role !== 'admin' || row.mode !== 'remote' || !row.gate?.passed || !row.report_hash) return null
  return (
    <>
      <DialogTrigger className="btn compact" open={() => set(true)}>
        <ShieldCheck size={14} />
        {tr('Release checks')}
      </DialogTrigger>
      {open && <Proposal row={row} key={row.id} close={() => set(false)} />}
    </>
  )
}
