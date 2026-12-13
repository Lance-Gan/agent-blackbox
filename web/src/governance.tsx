import { counted, tr, phrase } from './i18n'
import { AuditIndex } from './monitoring/AuditIndex'
import { Identifier, Fingerprint } from './design/Identifier'
import { ApplicationHistory, ApprovalEvidence } from './monitoring/ApprovalEvidence'
import { atUrl } from './time/model'
import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  BookCheck,
  CheckCircle2,
  ChevronRight,
  History,
  Download,
  Pause,
  Play,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Wallet,
} from 'lucide-react'
import { refresh, request, useApi } from './api'
import { BudgetDialog, cap, filterBudget } from './Budgets'
import { GrantEditor, loadGrants, serializeGrants, validGrant } from './grants'
import { PolicyLimits } from './PolicyLimits'
import { PolicyPreview } from './PolicyPreview'
import {
  agentLabel,
  canReview,
  cents,
  clock,
  events,
  explain,
  limitsFor,
  money,
  shortId,
  timeLabel,
} from './format'
import {
  ApprovalState,
  Callout,
  CopyButton,
  DialogTrigger,
  Empty,
  ErrorNote,
  Fields,
  Json,
  Loading,
  Modal,
  Pager,
  exportJson,
  useAction,
  useWorkspace,
} from './ui'
import type { Approval, AuditEvent, Policy, RefundBudget } from './types'

import { auditUrl, eventQuery } from './eventPin'
import { EventInspector, related } from './EventInspector'
import { SessionInbox } from './runtime/Inbox'

function ApprovalRow({
  item,
  expanded,
  selected,
  onToggle,
}: {
  item: Approval
  expanded: boolean
  selected: boolean
  onToggle: () => void
}) {
  const { review, me, board } = useWorkspace()
  const { intent, policy, snapshot, decision, submitter } = item.evidence
  const pending = item.state === 'pending'
  const limit = limitsFor(policy, intent.agent).auto
  const excess = snapshot.refunded_cents + intent.amount_cents - limit
  const reviewable = pending && canReview(me.role) && me.subject !== submitter && !board.policy.suspended
  return (
    <article className="approval-card" data-selected={selected || undefined}>
      <div className="approval-line">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={'facts-' + item.id}
          className="approval-summary"
          onClick={onToggle}
        >
          <ChevronRight size={15} />
          <span>
            <b>{intent.order_id}</b>
            <small>
              {agentLabel(intent.agent)} · {submitter}
            </small>
          </span>
        </button>
        <div className="queue-value">
          <b>{money(intent.amount_cents)}</b>
          <small>
            {tr('Auto limit ')}
            {money(limit, true)}
          </small>
        </div>
        <div className="queue-rule">
          <span>
            <ShieldAlert size={14} /> {explain(decision.rule)}
          </span>
          <small>
            {excess > 0 ? tr('Over limit by ') + money(excess, true) : tr('Policy v') + decision.version}
          </small>
        </div>
        <div className="queue-state">
          <ApprovalState state={item.state} />
          <small title={clock(pending ? item.expires_at : item.created_at, true)}>
            {pending
              ? phrase('Expires {0}', timeLabel(item.expires_at))
              : phrase('Requested {0}', timeLabel(item.created_at))}
          </small>
        </div>
        <div className="queue-actions">
          <a
            href={'#runs/' + item.run_id}
            title={tr('Run details')}
            aria-label={tr('Run details · ') + intent.order_id}
            className="icon-button"
          >
            <ArrowUpRight size={16} />
          </a>
          <DialogTrigger
            className={'btn compact ' + (reviewable ? 'primary' : '')}
            open={() => review(item.id)}
          >
            {reviewable ? tr('Review action') : tr('Inspect evidence')}
            <ChevronRight size={14} />
          </DialogTrigger>
        </div>
      </div>
      <div id={'facts-' + item.id} hidden={!expanded}>
        {expanded && (
          <div className="approval-facts">
            <div>
              <span className="eyebrow">{tr('Reason for request')}</span>
              <p>{intent.reason}</p>
              {item.comment && (
                <p className="review-notes">
                  {tr('Reviewer note · ')}
                  {item.comment}
                </p>
              )}
              <div className="button-row">
                <a href={'#runs/' + item.run_id} className="text-button">
                  {tr('Run details')}
                  <ArrowUpRight size={13} />
                </a>
                <a href={atUrl('order', item.run_id)} className="text-button">
                  {tr('Time Machine')}
                  <History size={13} />
                </a>
              </div>
            </div>
            <Fields
              rows={[
                [tr('Requested'), clock(item.created_at, true)],
                [tr('Refunded'), money(snapshot.refunded_cents, true)],
                [tr('Policy version'), 'v' + decision.version],
                pending
                  ? [tr('Expires'), clock(item.expires_at, true)]
                  : [tr('Reviewer'), item.reviewer ?? '—'],
              ]}
            />
          </div>
        )}
      </div>
    </article>
  )
}

export function Approvals() {
  const [expanded, expand] = useState<string>()
  const [state, setState] = useState('pending'),
    [offset, setOffset] = useState(0)
  const page = useApi<Approval[]>('/v1/approvals?state=' + state + '&limit=25&offset=' + offset)
  const reviewed = page.data?.find((item) => item.id === expanded)
  const urgent = page.data
    ?.filter((item) => item.state === 'pending')
    .sort((a, b) => a.expires_at - b.expires_at)[0]
  const selected = reviewed ?? urgent ?? page.data?.[0]
  return (
    <>
      {state === 'pending' && <SessionInbox />}
      <section className="panel approval-queue">
        <div className="panel-head wrap">
          <h2>
            <ShieldCheck size={18} />
            {tr('Refund review queue')}
          </h2>
          {page.data && (
            <small>
              {tr('On this page · ')}
              {page.data.length}
              {tr(' requests')}
            </small>
          )}
          <span className="spacer" />
          <div className="segmented">
            {[
              ['pending', tr('Pending')],
              ['approved', tr('Approved')],
              ['rejected', tr('Rejected')],
              ['all', tr('All')],
            ].map(([key, name]) => (
              <button
                key={key}
                aria-pressed={state === key}
                onClick={() => {
                  setOffset(0)
                  expand(undefined)
                  setState(key)
                }}
              >
                {name}
              </button>
            ))}
          </div>
        </div>
        {page.error ? (
          <ErrorNote error={page.error} retry={() => void page.refetch()} />
        ) : page.isPending ? (
          <Loading />
        ) : !page.data.length ? (
          <Empty title={tr('No reviews yet')}>
            <a className="text-button" href="#overview">
              {tr('Back to overview')}
            </a>
          </Empty>
        ) : (
          <div className="approval-desk">
            <div className="approval-cards">
              <div className="approval-line approval-labels" aria-hidden="true">
                <span>{tr('Order / requester')}</span>
                <span>{tr('Refund amount')}</span>
                <span>{tr('Matched rule')}</span>
                <span>{tr('Review status')}</span>
                <span>{tr('Action')}</span>
              </div>
              {page.data.map((item) => (
                <ApprovalRow
                  key={item.id}
                  item={item}
                  selected={selected === item}
                  expanded={expanded === item.id}
                  onToggle={() => expand(expanded === item.id ? undefined : item.id)}
                />
              ))}
            </div>
            {selected && <ApprovalEvidence item={selected} priority={!reviewed && selected === urgent} />}
            {selected && <ApplicationHistory key={selected.id} item={selected} />}
          </div>
        )}
        <Pager
          size={25}
          count={page.data?.length ?? 0}
          offset={offset}
          onPage={(n) => {
            expand(undefined)
            setOffset(n)
          }}
        />
      </section>
    </>
  )
}

export function Policies() {
  const { board, me, notify } = useWorkspace()
  const admin = me.role === 'admin'
  const initial = board.policy
  const [loaded, setLoaded] = useState(board.revision)
  const [auto, setAuto] = useState(String(initial.auto_limit_cents / 100))
  const [hard, setHard] = useState(String(initial.hard_limit_cents / 100))
  const [ttl, setTtl] = useState(String(initial.approval_ttl_seconds))
  const [requireReference, setRequireReference] = useState(Boolean(initial.require_refund_reference))
  const [agents, setAgents] = useState(initial.allowed_agents.join(', '))
  const [budget, setBudget] = useState<RefundBudget | null>(initial.refund_budget ?? null)
  const [showBudget, setShowBudget] = useState(false)
  const [drafts, setDrafts] = useState(() => loadGrants(initial))
  const [confirm, setConfirm] = useState<'save' | 'toggle' | null>(null)
  const { busy, error, act } = useAction()
  const names = agents
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const grants = serializeGrants(names, drafts)
  const nextBudget = filterBudget(budget, names)
  const proposed: Policy = {
    require_refund_reference: requireReference,
    refund_budget: nextBudget,
    agent_grants: grants,
    auto_limit_cents: cents(auto),
    hard_limit_cents: cents(hard),
    approval_ttl_seconds: Number(ttl),
    allowed_agents: names,
    suspended: initial.suspended,
  }
  const valid =
    Number.isInteger(cents(auto)) &&
    Number.isInteger(cents(hard)) &&
    cents(auto) <= cents(hard) &&
    cents(hard) <= 1_000_000_000 &&
    Number.isInteger(Number(ttl)) &&
    Number(ttl) >= 30 &&
    Number(ttl) <= 86400 &&
    names.length > 0 &&
    names.length <= 100 &&
    names.every((n) => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(n)) &&
    new Set(names).size === names.length &&
    Object.values(grants).every(validGrant)
  const stale = loaded !== board.revision
  function sync(policy: Policy, rev: number) {
    setAuto(String(policy.auto_limit_cents / 100))
    setHard(String(policy.hard_limit_cents / 100))
    setTtl(String(policy.approval_ttl_seconds))
    setRequireReference(Boolean(policy.require_refund_reference))
    setAgents(policy.allowed_agents.join(', '))
    setDrafts(loadGrants(policy))
    setBudget(policy.refund_budget ?? null)
    setLoaded(rev)
  }
  function save(policy: Policy, expected_hash?: string) {
    void act(async () => {
      const data = await request<{ policy: Policy; revision: number }>('/v1/policy', 'PUT', {
        revision: loaded,
        policy,
        expected_hash,
      })
      sync(data.policy, data.revision)
      setConfirm(null)
      notify(tr('Policy v') + data.revision + tr(' is now active.'))
      void refresh()
    })
  }
  return (
    <>
      <section className="panel panel-head wrap">
        <h2>
          <ShieldCheck size={18} />
          {tr('Execution policy ')}
          <span className="badge violet">v{board.revision}</span>
        </h2>
        <span className="spacer" />
        <span className={'badge ' + (initial.suspended ? 'red' : 'green')}>
          <span className="badge-dot" />
          {initial.suspended ? tr('Paused') : tr('Safeguards active')}
        </span>
        <button
          type="button"
          className="btn compact"
          disabled={stale || !valid}
          onClick={() => setShowBudget(true)}
        >
          <Wallet size={15} />
          {tr('Refund budget')}
          {nextBudget ? tr(' · Configured') : ''}
        </button>
        {admin && (
          <button
            className={'btn compact ' + (initial.suspended ? 'primary' : 'destructive')}
            onClick={() => setConfirm('toggle')}
            disabled={stale}
          >
            {initial.suspended ? <Play size={14} /> : <Pause size={14} />}
            {initial.suspended ? tr('Resume execution') : tr('Pause execution')}
          </button>
        )}
      </section>
      {showBudget && (
        <BudgetDialog
          names={names}
          readOnly={names.filter((name) => limitsFor(proposed, name).readOnly)}
          value={nextBudget}
          revision={loaded}
          admin={admin}
          close={() => setShowBudget(false)}
          apply={(value) => {
            setBudget(value)
            notify(tr('Budget added to draft. Save the policy to apply it.'))
          }}
        />
      )}
      {stale && (
        <div className="alert warn">
          {tr('Policy updated.')}
          <button className="text-button" onClick={() => sync(initial, board.revision)}>
            {tr('Load latest version')}
          </button>
        </div>
      )}
      <PolicyLimits current={initial} draft={valid ? proposed : undefined} />
      <div className="governance-grid">
        <section className="panel pad form-panel">
          <h2>{tr('Refund permissions')}</h2>
          <p className="subtext">{tr('Limits apply to all refunds on the order, including this request.')}</p>
          <fieldset disabled={!admin}>
            <div className="form-row">
              <label>
                {tr('Automatic limit (CNY)')}
                <input inputMode="decimal" value={auto} onChange={(e) => setAuto(e.target.value)} />
              </label>
              <label>
                {tr('Hard limit (CNY)')}
                <input inputMode="decimal" value={hard} onChange={(e) => setHard(e.target.value)} />
              </label>
            </div>
            <div className="form-row">
              <label>
                {tr('Approval lifetime (seconds)')}
                <input
                  type="number"
                  min={30}
                  max={86400}
                  value={ttl}
                  onChange={(e) => setTtl(e.target.value)}
                />
              </label>
              <label>
                {tr('Refund reference')}
                <select
                  value={requireReference ? 'required' : 'optional'}
                  onChange={(event) => setRequireReference(event.target.value === 'required')}
                >
                  <option value="optional">{tr('Optional · Deduplicate if supplied')}</option>
                  <option value="required">{tr('Required · Unique per workspace')}</option>
                </select>
              </label>
            </div>
            {requireReference && (
              <small>
                {tr(
                  'Refunds without a reference are blocked before dispatch. Dispatched writes still undergo verification.',
                )}
              </small>
            )}
            <label>
              {tr('Allowed agents')}
              <textarea value={agents} rows={2} onChange={(e) => setAgents(e.target.value)} />
              <small>
                {tr('Separate IDs with commas. Use letters, numbers, dots, underscores and hyphens.')}
              </small>
            </label>
          </fieldset>
          {!valid && (
            <Callout tone="danger">
              {tr(
                'Check amounts, lifetime (30–86,400 seconds) and agent IDs. The automatic limit cannot exceed the hard limit.',
              )}
            </Callout>
          )}
          {(nextBudget || initial.refund_budget) && (
            <Callout>
              {tr('Workspace 24h budget · ')}
              {cap(nextBudget?.workspace_cents)} · {Object.keys(nextBudget?.agent_cents ?? {}).length}
              {tr(' agent limits')}
            </Callout>
          )}
          {admin ? (
            <div className="button-row policy-buttons">
              <span className="spacer" />
              <button className="btn" onClick={() => sync(initial, board.revision)}>
                {tr('Reset')}
              </button>
              <button
                className="btn primary"
                disabled={!valid || stale || busy}
                onClick={() => setConfirm('save')}
              >
                <Save size={16} />
                {tr('Save policy')}
              </button>
            </div>
          ) : (
            <Callout>{tr('Only administrators can edit the policy.')}</Callout>
          )}
        </section>
        <GrantEditor policy={proposed} values={drafts} update={setDrafts} disabled={!admin} />
      </div>
      <section className="panel pad rules">
        <div className="rule-header">
          <h2>{tr('Decision order')}</h2>
          <p className="subtext">{tr('Each agent can have stricter limits than the workspace.')}</p>
        </div>
        <div className="rule-steps">
          {[
            [
              '01',
              tr('Agent & tool'),
              tr(
                'Only authorized agents may read orders or request refunds. Exports and deletions are always denied.',
              ),
            ],
            [
              '02',
              tr('Order & payment'),
              tr('The order must allow refunds. Total refunds cannot exceed the amount paid.'),
            ],
            [
              '03',
              tr('Automatic approval'),
              valid
                ? tr('Execute automatically up to ') + money(cents(auto), true) + tr(' in total.')
                : tr('Enter a valid amount.'),
            ],
            [
              '04',
              tr('Review & hard stop'),
              valid
                ? tr('Independent review above the automatic limit. Block anything over ') +
                  money(cents(hard), true) +
                  tr('.')
                : tr('Enter a valid amount.'),
            ],
            [
              '05',
              tr('Pre-write check'),
              tr('A prior approval cannot authorize a write after the order or policy version changes.'),
            ],
          ].map(([n, title, text]) => (
            <div className="rule" key={n}>
              <span>{n}</span>
              <div>
                <h3>{title}</h3>
                <p>{text}</p>
              </div>
            </div>
          ))}
        </div>
      </section>
      {confirm === 'save' && (
        <PolicyPreview
          revision={loaded}
          proposal={proposed}
          removingBudget={!!initial.refund_budget && !nextBudget}
          busy={busy}
          stale={stale}
          error={error}
          save={save}
          close={() => setConfirm(null)}
        />
      )}
      {confirm === 'toggle' && (
        <Modal
          title={initial.suspended ? tr('Resume this workspace?') : tr('Pause this workspace?')}
          onClose={() => {
            if (!busy) setConfirm(null)
          }}
        >
          <div className="modal-content">
            <Callout tone="warn">
              {initial.suspended
                ? tr('New tasks can run after resuming. Blocked tasks stay stopped.')
                : tr(
                    'Pending actions will be blocked. Dispatched writes may still complete and their receipts will be checked.',
                  )}
            </Callout>
            {stale && (
              <Callout tone="warn">
                {tr('Policy changed. Close this view and load the latest version.')}
              </Callout>
            )}
            {error != null && <ErrorNote error={error} />}
          </div>
          <footer className="modal-actions">
            <button className="btn" disabled={busy} onClick={() => setConfirm(null)}>
              {tr('Cancel')}
            </button>
            <button
              className="btn primary"
              disabled={busy || stale}
              onClick={() => save({ ...initial, suspended: !initial.suspended })}
            >
              {tr('Apply change')}
            </button>
          </footer>
        </Modal>
      )}
    </>
  )
}

type Integrity = { valid: boolean; checked: number; hash?: string; first_invalid: number | null }
export function Audit() {
  const query = eventQuery()
  return query ? <EventInspector key={query} query={query} /> : <AuditList />
}

function AuditList() {
  const { me } = useWorkspace()
  const [selected, setSelected] = useState<AuditEvent | null>(null)
  const origin = selected ? related(selected) : undefined
  const [query, setQuery] = useState('')
  const [term, setTerm] = useState('')
  const [cursors, setCursors] = useState<number[]>([])
  const [integrity, setIntegrity] = useState<Integrity | null>(null)
  const { busy, error, act } = useAction()
  const searching = query.trim() !== term
  useEffect(() => {
    if (!searching) return
    const timer = window.setTimeout(() => {
      setTerm(query.trim())
      setCursors([])
    }, 230)
    return () => window.clearTimeout(timer)
  }, [query, searching])
  const size = 50
  const params = new URLSearchParams({ limit: String(size + 1), descending: 'true' })
  if (cursors.length) params.set('through', String(cursors.at(-1)))
  if (term) {
    params.set('q', term)
    for (const [kind, label] of Object.entries(events())) {
      if (label.includes(term)) params.append('kind', kind)
    }
  }
  const page = useApi<AuditEvent[]>('/v1/events?' + params)
  const list = (page.data ?? []).slice(0, size)
  const changePage = (offset: number) => {
    if (offset < cursors.length * size) setCursors(cursors.slice(0, -1))
    else if (list.length) setCursors([...cursors, list.at(-1)!.sequence - 1])
  }
  const verify = () => void act(async () => setIntegrity(await request<Integrity>('/v1/audit/verify')))
  return (
    <>
      <section className="panel audit-panel">
        <header className="panel-head wrap">
          <h2>
            <BookCheck size={18} />
            {tr('Event audit')}
          </h2>
          <span className="spacer" />
          <div className="search-field">
            <Search size={15} />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tr('Event, actor, sequence or object ID')}
              aria-label={tr('Search the full audit log')}
              maxLength={128}
            />
          </div>
          <button
            className="btn compact"
            disabled={!list.length || searching}
            onClick={() => exportJson('audit', list)}
          >
            <Download size={15} />
            {tr('Export current list')}
          </button>
          <button className="btn primary compact" disabled={busy} onClick={verify}>
            <ShieldCheck size={16} />
            {busy ? tr('Verifying') : tr('Verify integrity')}
          </button>
        </header>
        {error != null && <ErrorNote error={error} />}
        <div className="filter-rail" role="group" aria-label={tr('Quick audit filters')}>
          <Search size={14} />
          <span>{tr('Common searches')}</span>
          {[tr('Reviews'), tr('Policy'), tr('Blocks'), tr('Recovery'), tr('Model')].map((word) => (
            <button
              key={word}
              className="quick-term"
              aria-pressed={query === word}
              onClick={() => setQuery(word === query ? '' : word)}
            >
              {word}
            </button>
          ))}
          {query && (
            <button className="text-button" onClick={() => setQuery('')}>
              {tr('Clear search')}
            </button>
          )}
          <span className="spacer" />
          {list.length > 0 && !searching && (
            <small>
              {tr('On this page · ')}
              {list.length}
              {tr(' entries · Newest first')}
            </small>
          )}
        </div>
        {integrity && (
          <div className={'chain ' + (integrity.valid ? 'good' : 'bad')}>
            {integrity.valid ? <CheckCircle2 size={20} /> : <AlertTriangle size={20} />}
            <span>
              <strong>
                {integrity.valid
                  ? tr('Hash chain verified · ') + counted(integrity.checked, ' events')
                  : tr('Event #') + integrity.first_invalid + tr(' failed verification')}
              </strong>
              <small>
                {tr('Verified through the last sequence in this check. Store the digest independently.')}
              </small>
            </span>
            {integrity.valid && integrity.hash && (
              <span className="copy-label">
                <code>{integrity.hash.slice(0, 14)}…</code>
                <CopyButton value={integrity.hash} />
              </span>
            )}
            {integrity.valid && integrity.hash && (
              <button
                className="btn compact"
                onClick={() =>
                  exportJson('checkpoint-' + me.tenant + '-' + integrity.checked, {
                    format: 'agent-blackbox-audit-v1',
                    tenant: me.tenant,
                    sequence: integrity.checked,
                    hash: integrity.hash,
                  })
                }
              >
                <Download size={14} />
                {tr('Save verification summary')}
              </button>
            )}
          </div>
        )}
        {page.error ? (
          <ErrorNote error={page.error} retry={() => void page.refetch()} />
        ) : page.isPending || searching ? (
          <Loading />
        ) : !list.length ? (
          <Empty title={tr('No matching events')}>
            {term ? (
              <button type="button" className="text-button" onClick={() => setQuery('')}>
                {tr('Show all events')}
              </button>
            ) : (
              <span>{tr('Execution and governance events appear here after your first run.')}</span>
            )}
          </Empty>
        ) : (
          <>
            <AuditIndex rows={list} open={setSelected} />
            <div className="scroll-table">
              <table className="audit-table">
                <thead>
                  <tr>
                    <th>{tr('Sequence')}</th>
                    <th>{tr('Event')}</th>
                    <th>{tr('Actor')}</th>
                    <th>{tr('Related object')}</th>
                    <th>{tr('Recorded')}</th>
                    <th>{tr('Digest')}</th>
                    <th aria-label={tr('Event details')} />
                  </tr>
                </thead>
                <tbody>
                  {list.map((event) => {
                    const entity = related(event)
                    return (
                      <tr key={event.sequence} onClick={() => setSelected(event)}>
                        <td>
                          <code className="audit-position">#{event.sequence}</code>
                        </td>
                        <td>
                          <button className="table-title" onClick={() => setSelected(event)}>
                            <span>
                              <b>{events()[event.kind] ?? event.kind}</b>
                              <Identifier name={event.kind} />
                            </span>
                          </button>
                        </td>
                        <td className="audit-actor">{event.actor}</td>
                        <td>
                          {entity ? (
                            <a
                              className="audit-object"
                              href={entity.url}
                              onClick={(e) => e.stopPropagation()}
                              title={entity.name + ' · ' + entity.id}
                            >
                              <code>{shortId(entity.id)}</code>
                              <ArrowUpRight size={13} />
                            </a>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="numeric">{timeLabel(event.at)}</td>
                        <td>
                          <Fingerprint hash={event.hash} />
                        </td>
                        <td>
                          {entity?.replay && (
                            <a
                              className="icon-button"
                              href={entity.replay}
                              onClick={(e) => e.stopPropagation()}
                              title={tr('Replay here')}
                              aria-label={tr('Replay event #') + event.sequence + tr(' in Time Machine')}
                            >
                              <History size={15} />
                            </a>
                          )}
                          <a
                            className="icon-button"
                            href={auditUrl(event)}
                            title={tr('Verify this event')}
                            aria-label={tr('Verify event #') + event.sequence}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <ChevronRight size={15} />
                          </a>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
        {page.data && !searching && (
          <Pager
            count={list.length}
            size={size}
            offset={cursors.length * size}
            hasNext={page.data.length > size}
            onPage={changePage}
          />
        )}
      </section>
      {selected && (
        <Modal
          size="inspector"
          title={'#' + selected.sequence + ' · ' + (events()[selected.kind] ?? selected.kind)}
          onClose={() => setSelected(null)}
          subtitle={clock(selected.at, true)}
        >
          <div className="modal-content">
            <Fields
              rows={[
                [tr('Actor'), selected.actor],
                [tr('Event type'), selected.kind],
                [
                  tr('Related object'),
                  origin ? (
                    <a className="text-button" href={origin.url}>
                      {origin.name} · {shortId(origin.id)}
                      <ArrowUpRight size={14} />
                    </a>
                  ) : (
                    '—'
                  ),
                ],
                [tr('Previous digest'), <code>{selected.previous_hash}</code>],
                [tr('Current digest'), <code>{selected.hash}</code>],
              ]}
            />
            <Json label={tr('Audit payload')} value={selected.data} />
          </div>
          <footer className="modal-actions">
            <a className="btn compact" href={auditUrl(selected)}>
              <BookCheck size={15} />
              {tr('Verify this event')}
            </a>
            {origin?.replay && (
              <a className="btn compact primary" href={origin.replay}>
                <ArrowUpRight size={15} />
                {tr('Replay here')}
              </a>
            )}
          </footer>
        </Modal>
      )}
    </>
  )
}
