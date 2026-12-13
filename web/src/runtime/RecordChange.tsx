import { tr } from '../i18n'
import { ArrowRight, FileCheck2, KeyRound, RefreshCw, ShieldAlert } from 'lucide-react'
import type { AgentSession, CatalogItem, RuntimeGrant } from '../../../sdk/typescript/src/runtime'
import type { AuditEvent } from '../types'
import { canSubmit, shortId } from '../format'
import { request, refresh } from '../api'
import { Callout, CopyButton, ErrorNote, useAction, useWorkspace } from '../ui'
import { sessions } from './model'
import './change.css'

export const isRecordChange = (row: AgentSession) =>
  row.binding.tools.some((tool) => tool.name === row.target && tool.driver === 'https-action')

export function ActionGrant({
  tool,
  grant,
  onChange,
}: {
  tool: CatalogItem
  grant: RuntimeGrant
  onChange?: (grant: RuntimeGrant) => void
}) {
  const { manifest, fingerprint } = tool
  const pin = grant.action_pins?.[manifest.name]
  const current = pin === fingerprint
  const fields = Object.entries(manifest.inputs).filter(([, p]) => !p.source)
  return (
    <section className="change-grant">
      <header>
        <KeyRound size={16} />
        <strong>{manifest.name}</strong>
        <span className="badge amber">{tr('External change')}</span>
      </header>
      <p>{manifest.description}</p>
      <dl>
        <div>
          <dt>{tr('Record source')}</dt>
          <dd>
            <code>{manifest.inputs.resource_id.source}</code>
            {tr(' · Check original version')}
          </dd>
        </div>
        {fields.map(([key, p]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>
              {p.kind === 'string'
                ? p.choices.join(' / ')
                : p.kind === 'boolean'
                  ? 'true / false'
                  : p.minimum + tr(' to ') + p.maximum}
            </dd>
          </div>
        ))}
      </dl>
      <div className="change-pin">
        <span>{tr('Grant fingerprint')}</span>
        <code>{fingerprint}</code>
        <CopyButton value={fingerprint} label={tr('Copy grant fingerprint ') + manifest.name} />
      </div>
      {pin && !current && (
        <Callout tone="warn">
          {tr('Tools or routing changed. The previous fingerprint is invalid. Review the grant again.')}
        </Callout>
      )}
      {onChange && (
        <label>
          <input
            type="checkbox"
            checked={current}
            onChange={(event) => {
              const pins = { ...grant.action_pins }
              if (event.target.checked) pins[manifest.name] = fingerprint
              else delete pins[manifest.name]
              onChange({ ...grant, action_pins: pins })
            }}
          />
          {tr('I verified the scope and fingerprint of ')}
          {manifest.name}
          {tr(' and allow writes after independent review')}
        </label>
      )}
    </section>
  )
}

export function RecordImpact({ row, compact = false }: { row: AgentSession; compact?: boolean }) {
  const args = row.pending?.arguments
  if (!args) return null
  const source = row.binding.tools.find((t) => t.name === row.target)?.inputs.resource_id.source
  const observed = row.history.find((h) => h.tool === source)?.output
  const changes = Object.entries(args).filter(([key]) => !['expected_version', 'resource_id'].includes(key))
  return (
    <section
      className={'record-impact' + (compact ? ' compact' : '')}
      aria-label={tr('External change preview')}
    >
      <header>
        <span>
          <ShieldAlert size={16} />
          {tr('External change')}
        </span>
        <code>{row.target}</code>
      </header>
      <div className="record-id">
        <strong>{String(args.resource_id)}</strong>
        <span>
          v{args.expected_version} <ArrowRight size={14} /> v{Number(args.expected_version) + 1}
        </span>
      </div>
      {!compact && (
        <small>
          {tr('ID and version from ')}
          {source}
          {tr(' · Must match the latest record')}
        </small>
      )}
      <dl>
        {changes.map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>
              {observed && Object.hasOwn(observed, 'current_' + key) && (
                <span className="prior-value" title={'current_' + key}>
                  {String(observed['current_' + key])}
                  <ArrowRight size={13} />
                </span>
              )}
              <b>{String(value)}</b>
            </dd>
          </div>
        ))}
      </dl>
      {!compact && observed && (
        <details>
          <summary>{tr('Inspect original read')}</summary>
          <dl>
            {Object.entries(observed).map(([key, value]) => (
              <div key={key}>
                <dt>{key}</dt>
                <dd>{String(value)}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </section>
  )
}

export function DispatchStatus({ row, trail }: { row: AgentSession; trail?: AuditEvent[] }) {
  const { me, notify } = useWorkspace()
  const { act, busy, error } = useAction()
  if (!isRecordChange(row) || row.sandbox || row.step !== 'verify') return null
  const unresolved = row.status === 'needs_reconciliation'
  const declined = row.error === 'runtime.action_declined'
  const evidence = trail?.find((event) => event.kind === 'runtime.dispatch_reserved')
  const hash = evidence?.data.request_hash
  function reconcile() {
    void act(async () => {
      await request(sessions + '/' + row.id + '/reconcile', 'POST')
      notify(tr('Read-only check scheduled. The change will not be resent.'))
      await refresh()
    })
  }
  return (
    <section className="panel dispatch-status">
      <h3>
        <FileCheck2 size={17} />
        {unresolved
          ? tr('External receipt unconfirmed')
          : declined
            ? tr('Destination declined')
            : tr('Checking external receipt')}
      </h3>
      <p>
        {unresolved
          ? tr(
              'Write outcome unknown. Query the business system by the original operation ID. Do not create a replacement task.',
            )
          : declined
            ? tr('The destination confirmed the change was not applied.')
            : tr('Dispatch recorded. Only the receipt will be queried. The change will not be resent.')}
      </p>
      <div className="change-pin">
        <span>{tr('Operation ID')}</span>
        <code>{shortId(row.id)}</code>
        <CopyButton value={row.id} label={tr('Copy operation ID')} />
      </div>
      {typeof hash === 'string' && (
        <div className="change-pin">
          <span>{tr('Request digest')}</span>
          <code>{hash}</code>
          <CopyButton value={hash} label={tr('Copy dispatch digest')} />
        </div>
      )}
      {unresolved &&
        (canSubmit(me.role) ? (
          <button className="btn primary" disabled={busy} onClick={reconcile}>
            <RefreshCw size={15} />
            {tr('Check receipt without writing')}
          </button>
        ) : (
          <small>{tr('Ask an operator or administrator to check the original receipt.')}</small>
        ))}
      {error != null && <ErrorNote error={error} />}
    </section>
  )
}
