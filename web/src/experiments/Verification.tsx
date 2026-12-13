import { tr } from '../i18n'
import { useState } from 'react'
import { CheckCircle2, Download, FileBadge, KeyRound, ShieldCheck, Terminal } from 'lucide-react'
import type { BenchmarkReport } from '../../../sdk/typescript/src/benchmarks'
import type { RuntimeExperimentReport } from '../../../sdk/typescript/src/experiments'
import { Callout, CopyButton, exportJson, Modal, useWorkspace } from '../ui'

function Command({ value, label }: { value: string; label: string }) {
  return (
    <div className="ev-command">
      <code>{value}</code>
      <CopyButton value={value} label={label} />
    </div>
  )
}

export function Verification({ row }: { row: RuntimeExperimentReport | BenchmarkReport }) {
  const [open, show] = useState(false)
  const [signed, sign] = useState(false)
  const { me } = useWorkspace()
  if (!row.gate || !row.report_hash) return null
  // No user-authored names, objectives, case values or credential strings enter a shell snippet.
  const decision = 'preview' in row
  const dataset = decision ? row.preview.dataset_hash : row.dataset_hash
  const idPattern = decision ? /^bench_[0-9a-f]{32}$/ : /^trial_[0-9a-f]{32}$/
  if (!idPattern.test(row.id) || !/^[0-9a-f]{64}$/.test(dataset)) return null
  const name = row.id + '-report'
  const download = () => exportJson(name, row)
  const collect =
    'blackbox ' + (me.mode === 'demo' ? '--demo ' : '') + 'audit-export history.ndjson --checkpoint head.json'
  const minimum = decision
    ? row.event.sequence
    : Math.max(
        row.event.sequence,
        ...row.results.flatMap((pair) => [pair.baseline.event.sequence, pair.candidate.event.sequence]),
      )
  if (!Number.isSafeInteger(minimum) || minimum < 1) return null
  const auth = signed
    ? '--signature head.json.sig --allowed-signers allowed_signers --signer "$BB_AUDITOR" --tenant "$BB_EXPECTED_TENANT" --min-sequence ' +
      minimum
    : '--checkpoint head.json'
  const verify =
    (decision ? 'blackbox benchmark-check' : 'blackbox experiment-check') +
    (signed ? '-signed' : '') +
    ' ' +
    name +
    '.json history.ndjson ' +
    auth +
    ' --id ' +
    row.id +
    ' --dataset-hash ' +
    dataset
  return (
    <>
      <button className="btn compact" onClick={() => show(true)}>
        <ShieldCheck size={15} />
        {tr(' Verify offline')}
      </button>
      {open && (
        <Modal
          title={decision ? tr('Verify comparison offline') : tr('Verify evaluation offline')}
          subtitle={
            decision
              ? tr('Check historical prompts, individual predictions, usage and decision')
              : tr('Recompute scores, budget and decision from the audit trail')
          }
          size="wide"
          onClose={() => show(false)}
        >
          <div className="modal-content ev-proof">
            <div className="ev-proof-info">
              <FileBadge size={23} />
              <div>
                <b>{row.name}</b>
                <small>
                  {tr('Workspace ')}
                  {me.tenant} · {decision ? row.preview.samples.length : row.count}
                  {tr(' pairs · Evidence required through #')}
                  {minimum}
                </small>
              </div>
              <button className="btn compact" onClick={download}>
                <Download size={14} />
                {tr('Download report')}
              </button>
            </div>
            <section>
              <h3>
                <span>1</span>
                {tr(' Archive on a trusted machine')}
              </h3>
              <p>
                {tr('Install the Python SDK. Save the report to a new restricted directory.')}
                {me.mode === 'demo'
                  ? tr('The demo connects to local port 8787 by default.')
                  : tr(
                      'Set BB_URL and BB_TOKEN for the workspace and a principal authorized to export the full history.',
                    )}
              </p>
              <Command label={tr('Copy archive command')} value={collect} />
              <Callout tone="warn">
                {tr(
                  'The archive has plaintext events for the entire workspace. Keep it restricted. Store and check head.json separately to prevent joint replacement.',
                )}
              </Callout>
            </section>
            <section>
              <h3>
                <span>2</span>
                {tr(' Verify offline on an isolated machine')}
              </h3>
              <div className="ev-proof-switch" role="group" aria-label={tr('Trust source')}>
                <button className="btn compact" aria-pressed={!signed} onClick={() => sign(false)}>
                  <Terminal size={14} />
                  {tr('Independent head')}
                </button>
                <button className="btn compact" aria-pressed={signed} onClick={() => sign(true)}>
                  <KeyRound size={14} />
                  {tr('Independent signature')}
                </button>
              </div>
              <p>
                {signed
                  ? tr(
                      "Use an independent reviewer's OpenSSH signature and trusted allowed_signers. Set BB_AUDITOR and BB_EXPECTED_TENANT. Supply --revocations and the path if a revocation list exists.",
                    )
                  : tr(
                      'Use the trusted head for this exact archive. Confirm the report ID and dataset digest independently. Verification needs no token or network.',
                    )}
              </p>
              <Command label={tr('Copy verification command')} value={verify} />
            </section>
            <section>
              <h3>
                <span>3</span>
                {tr(' Read the exit code')}
              </h3>
              <div className="ev-proof-codes">
                <span>
                  <CheckCircle2 size={15} />
                  {tr('0 · Valid evidence, passed')}
                </span>
                <span>{tr('3 · Valid evidence, failed criteria')}</span>
                <span>{tr('2 · Verification failed, stop release')}</span>
              </div>
            </section>
          </div>
          <footer className="modal-actions">
            <button className="btn" onClick={() => show(false)}>
              {tr('Close details')}
            </button>
          </footer>
        </Modal>
      )}
    </>
  )
}
