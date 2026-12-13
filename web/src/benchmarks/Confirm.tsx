import { phrase, tr } from '../i18n'
import { useState } from 'react'
import { ArrowLeft, CheckCircle2, FileDown, Fingerprint, LockKeyhole, Play, ScanSearch } from 'lucide-react'
import type { BenchmarkPreview, BenchmarkReport } from '../../../sdk/typescript/src/benchmarks'
import { request, refresh } from '../api'
import { Callout, CopyButton, ErrorNote, exportJson, Json, Modal, useAction, useWorkspace } from '../ui'
import { base, pickName, reportUrl, type Entry } from './model'
import { Coverage } from './Coverage'

export function Confirm({
  plan,
  rows,
  close,
  token,
}: {
  plan: BenchmarkPreview
  rows: Entry[]
  close: () => void
  token: string
}) {
  const [consent, set] = useState(false),
    [i, select] = useState(0)
  const { act, error, busy } = useAction()
  const { board, me } = useWorkspace()
  const remote = plan.spec.mode === 'remote'
  const point = plan.samples[i],
    body = plan.requests[i]
  const allowed = !board.policy.suspended && (!remote || (me.role === 'admin' && consent))
  const launch = () => {
    if (!allowed) return
    void act(async () => {
      const result = await request<BenchmarkReport>(
        base,
        'POST',
        {
          spec: plan.spec,
          preview_hash: plan.preview_hash,
          allow_remote: remote && consent,
        },
        token,
      )
      void refresh()
      location.hash = reportUrl(result.id)
    })
  }
  return (
    <Modal
      title={tr('Verify shared inputs')}
      subtitle={plan.route.baseline + ' → ' + plan.route.candidate}
      size="wide"
      onClose={() => {
        if (!busy) close()
      }}
    >
      <div className="modal-content dc-confirm">
        {remote ? (
          <Callout tone="warn">
            {tr('The configured model services will receive up to ')}
            {plan.model_requests}{' '}
            {tr(
              ' requests. Charges may apply. Check the data and permissions for every sample. Cost limits are evaluated after predictions.',
            )}
          </Callout>
        ) : (
          <Callout>
            <b>{tr('Local run')}</b>
            {tr(
              ' · Zero external requests. This compares choices without creating approvals or invoking business tools.',
            )}
          </Callout>
        )}
        <Coverage rows={rows} />
        <div className="dc-confirm-nav">
          <label>
            {tr('Review node')}
            <select value={i} onChange={(e) => select(Number(e.target.value))}>
              {plan.samples.map((p, k) => (
                <option key={p.event.hash} value={k}>
                  {phrase('Sample {0} · #', k + 1)}
                  {p.event.sequence} · {pickName(p.target)}
                </option>
              ))}
            </select>
          </label>
          <span className="spacer" />
          <span>
            {point.observed.length}
            {tr(' known results · ')}
            {point.options.length}
            {tr(' options')}
          </span>
        </div>
        <div className="dc-context">
          <h3>
            <ScanSearch size={16} />
            {tr('Visible before the choice')}
          </h3>
          <p>
            {tr(
              'Both versions receive the same target, candidate arguments and prior results. The original choice and scoring labels are withheld.',
            )}
          </p>
          <Json
            label={tr('Node #') + point.event.sequence + tr(' · Shared context')}
            value={JSON.parse(String(body.input))}
          />
          <details>
            <summary>{tr('Full function contract and payload · Only the model ID varies')}</summary>
            <Json value={body} label={tr('Request template')} />
          </details>
        </div>
        <div className="dc-hash">
          <Fingerprint size={15} />
          {tr('Preview fingerprint')}
          <code>{plan.preview_hash}</code>
          <CopyButton value={plan.preview_hash} label={tr('Copy preview fingerprint')} />
        </div>
        {remote && (
          <label className="dc-agree">
            <input
              type="checkbox"
              checked={consent}
              disabled={busy}
              onChange={(e) => set(e.target.checked)}
            />
            {tr('I reviewed every sample and have permission to send this data to both remote models.')}
          </label>
        )}
        {board.policy.suspended && <Callout tone="warn">{tr('Execution paused.')}</Callout>}
        {error != null && <ErrorNote error={error} />}
      </div>
      <footer className="modal-actions dc-footer">
        <button className="btn" disabled={busy} onClick={close}>
          <ArrowLeft size={15} />
          {tr('Back to edit')}
        </button>
        <button className="btn" onClick={() => exportJson('decisions', plan.spec)}>
          <FileDown size={15} />
          {tr('Export samples')}
        </button>
        <button className="btn primary" disabled={busy || !allowed} onClick={launch}>
          {remote ? <LockKeyhole size={15} /> : busy ? <CheckCircle2 size={15} /> : <Play size={15} />}
          {busy ? tr('Submitting') : remote ? tr('Confirm remote predictions') : tr('Run local comparison')}
        </button>
      </footer>
    </Modal>
  )
}
