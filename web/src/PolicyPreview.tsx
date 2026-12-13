import { counted, byLocale, tr } from './i18n'
import { useEffect, useState } from 'react'
import { ArrowRight, Download, History, ShieldCheck, ArrowUpRight } from 'lucide-react'
import { request } from './api'
import { cap } from './Budgets'
import { clock, explain, money, shortId, tools, verdicts } from './format'
import { scopeLabel } from './grants'
import { Callout, CopyButton, ErrorNote, Fields, Loading, Modal, exportJson } from './ui'
import type { ImpactFinding, Policy, PolicyChange, PolicyImpact } from './types'

const dimensions = byLocale(() => ({
  execution: tr('Execution switch'),
  without_reference: tr('Refunds without a reference'),
  approval_seconds: tr('Approval lifetime'),
  auto_cents: tr('Automatic refund limit'),
  hard_cents: tr('Refund hard limit'),
  budget_cents: tr('24h budget'),
  access: tr('Tool permissions'),
}))
function display(field: PolicyChange['field'], value: PolicyChange['before']) {
  if (value === null) return tr('No limit')
  if (typeof value === 'string')
    return { none: tr('No access'), lookup: tr('Lookup only'), refund: tr('Lookup & refund') }[value]
  if (field === 'without_reference') return value ? tr('Allow') : tr('Prohibited')
  if (field === 'execution') return value ? tr('Enabled') : tr('Paused')
  if (field === 'approval_seconds') return value + tr(' s')
  return money(value, true)
}
const effects = byLocale(() => ({
  relaxed: tr('Broader'),
  tightened: tr('Tighter'),
  unchanged: tr('Unchanged'),
  unknown: tr('Missing evidence'),
}))
function finding(item: ImpactFinding) {
  return item.verdict ? verdicts()[item.verdict] : tr('Unknown')
}

function Impact({ report }: { report: PolicyImpact }) {
  const [all, setAll] = useState(false)
  const visible = report.rows.filter((row) => all || row.effect !== 'unchanged')
  const loosened = report.changes.filter((change) => change.effect === 'relaxed').length
  return (
    <>
      <div className="impact-totals">
        {(
          [
            [tr('Runs analyzed'), report.examined],
            [tr('Less restrictive'), report.relaxed],
            [tr('More restrictive'), report.tightened],
            [tr('Missing evidence'), report.unknown],
          ] as const
        ).map(([label, value]) => (
          <div key={label}>
            <span>{label}</span>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      {loosened > 0 || report.relaxed > 0 ? (
        <Callout tone="warn">
          {tr('This change expands ')}
          {loosened}
          {tr(' permissions. If submitted again, ')}
          {report.newly_automatic}{' '}
          {tr(' sampled refunds would run automatically. Existing approvals remain unchanged.')}
        </Callout>
      ) : null}
      <div className="impact-part">
        <h3>
          <ShieldCheck size={16} />
          {tr('Grant changes · ')}
          <small>{counted(report.changes.length, ' items')}</small>
        </h3>
        {report.changes.length === 0 ? (
          <p>{tr('Effective grants are unchanged for the workspace and every agent.')}</p>
        ) : (
          <div className="impact-list">
            {report.changes.map((item) => (
              <div className="impact-row" key={(item.agent ?? '') + '/' + item.field}>
                <div>
                  <b>{item.agent ?? tr('Workspace')}</b>
                  <small>{dimensions()[item.field]}</small>
                </div>
                <span className="impact-delta">
                  {display(item.field, item.before)}
                  <ArrowRight size={13} />
                  <b>{display(item.field, item.after)}</b>
                </span>
                <span className={'badge ' + (item.effect === 'relaxed' ? 'amber' : 'violet')}>
                  {effects()[item.effect]}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="impact-part">
        <h3>
          <History size={16} />
          {tr('Historical sample')}{' '}
          <small>
            {report.more ? tr('Latest ') : ''}
            {report.examined}
            {tr(' records · ')}
            {clock(report.at, true)}
          </small>
          {report.unchanged > 0 && (
            <button className="text-button" onClick={() => setAll(!all)}>
              {all ? tr('Hide unchanged') : tr('Show all')}
            </button>
          )}
        </h3>
        {visible.length ? (
          <div className="impact-list">
            {visible.map((row) => (
              <div key={row.run_id} className="impact-row sample">
                <div>
                  <b>
                    {tools()[row.tool]}
                    {row.amount_cents > 0 ? ' · ' + money(row.amount_cents, true) : ''}
                  </b>
                  <a href={'#runs/' + row.run_id + '/replay'} target="_blank" rel="noopener noreferrer">
                    {shortId(row.run_id)}
                    <ArrowUpRight size={12} />
                  </a>
                </div>
                <div>
                  <span className="impact-delta">
                    {finding(row.before)}
                    <ArrowRight size={13} />
                    <b>{finding(row.after)}</b>
                  </span>
                  <small title={row.after.rule}>{explain(row.after.rule)}</small>
                </div>
                <span
                  className={
                    'badge ' +
                    { relaxed: 'amber', tightened: 'violet', unknown: 'gray', unchanged: 'gray' }[row.effect]
                  }
                >
                  {effects()[row.effect]}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p>
            {report.examined
              ? tr('No decisions changed in this sample.')
              : tr('No live tasks to compare yet.')}
          </p>
        )}
        <small>
          {tr(
            'Both policies use the same order snapshot and tool proposal. The preview excludes live balances, rolling budget usage, credentials and existing approvals. No models or business systems were called.',
          )}
        </small>
      </div>
    </>
  )
}

type Props = {
  revision: number
  proposal: Policy
  removingBudget: boolean
  busy: boolean
  error: unknown
  stale: boolean
  close: () => void
  save: (policy: Policy, hash: string) => void
}

export function PolicyPreview({
  revision,
  proposal,
  removingBudget,
  busy,
  error,
  stale,
  close,
  save,
}: Props) {
  // Freeze exactly what the administrator saw even while SSE refreshes the board.
  const [draft] = useState(() => ({ revision, policy: proposal }))
  const [report, setReport] = useState<PolicyImpact>()
  const [problem, setProblem] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setProblem(null)
    request<PolicyImpact>('/v1/policy/preview', 'POST', draft, undefined, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setReport(data)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setProblem(err)
      })
    return () => controller.abort()
  }, [draft, attempt])
  const policy = draft.policy
  return (
    <Modal
      size="wide"
      title={tr('Policy impact preview')}
      subtitle={
        'v' +
        revision +
        ' → v' +
        (revision + 1) +
        tr(' · Effective on confirmation. Pending tasks are checked again.')
      }
      onClose={() => {
        if (!busy) close()
      }}
    >
      <div className="modal-content impact">
        {stale && (
          <Callout tone="warn">
            {tr('A new version is available. Close the preview and load the latest policy.')}
          </Callout>
        )}
        {problem != null ? (
          <ErrorNote error={problem} retry={() => setAttempt(attempt + 1)} />
        ) : report ? (
          <Impact report={report} />
        ) : (
          <Loading text={tr('Comparing grants and past runs')} />
        )}
        {removingBudget && (
          <Callout tone="warn">
            {tr('Saving removes cross-order budgets for the workspace and all agents.')}
          </Callout>
        )}
        <details className="impact-detail">
          <summary>{tr('View full policy and release digest')}</summary>
          <Fields
            rows={[
              [tr('Auto limit'), money(policy.auto_limit_cents)],
              [tr('Hard limit'), money(policy.hard_limit_cents)],
              [tr('Approval lifetime'), policy.approval_ttl_seconds + tr(' s')],
              [tr('Refund reference'), policy.require_refund_reference ? tr('Required') : tr('Optional')],
              [tr('Workspace 24h budget'), cap(policy.refund_budget?.workspace_cents)],
              ...Object.entries(policy.refund_budget?.agent_cents ?? {}).map(
                ([agent, value]): [string, string] => [agent + tr(' · 24 hours'), cap(value)],
              ),
              ...policy.allowed_agents.map((name): [string, string] => [
                'Agent · ' + name,
                scopeLabel(policy, name),
              ]),
            ]}
          />
          {report && (
            <div className="impact-digest">
              <code>{report.proposed_hash}</code>
              <CopyButton value={report.proposed_hash} />
            </div>
          )}
          <button className="text-button" onClick={() => exportJson('policy-proposal', draft)}>
            <Download size={14} />
            {tr('Export policy draft')}
          </button>
        </details>
        {error != null && <ErrorNote error={error} />}
      </div>
      <footer className="modal-actions">
        <button
          className="btn compact"
          disabled={!report}
          onClick={() => exportJson('policy-impact', report)}
        >
          <Download size={14} />
          {tr('Export preview')}
        </button>
        <span className="spacer" />
        <button className="btn" disabled={busy} onClick={close}>
          {tr('Cancel')}
        </button>
        <button
          className="btn primary"
          disabled={busy || !report || stale}
          onClick={() => report && save(policy, report.proposed_hash)}
        >
          {tr('Apply change')}
        </button>
      </footer>
    </Modal>
  )
}
