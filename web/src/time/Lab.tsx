import { counted, tr, phrase } from '../i18n'
import { lazy, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ChevronRight,
  Check,
  Clock4,
  Download,
  FileClock,
  FlaskConical,
  GitBranch,
  GitCompareArrows,
  GitFork,
  Layers3,
  Play,
  Plus,
  ShieldCheck,
  Radio,
  SquareArrowOutUpRight,
} from 'lucide-react'
import { useApi } from '../api'
import { canSubmit, duration, faults, money, shortId, timeLabel, tools, verdicts } from '../format'
import { title, formatValue } from '../runtime/model'
import { SessionBadge } from '../runtime/Inbox'
import {
  Callout,
  CopyButton,
  Empty,
  ErrorNote,
  Json,
  Loading,
  Pager,
  StatusPill,
  exportJson,
  useWorkspace,
} from '../ui'
import { RecordingPicker } from './Home'
import { atUrl, branchUrl, compareUrl, forkUrl, labError, simulations, sourceUrl, validId } from './model'
import Builder from './Builder'
import { Decisions } from './Decisions'
import type { Branch, BranchDetail, BranchKind } from '../../../sdk/typescript/src/simulation'
import type { Tool } from '../types'

const Drill = lazy(() => import('./Drill'))

function BranchBadge({ row }: { row: Branch }) {
  return row.status === 'awaiting_input' ? (
    <SessionBadge status="awaiting_input" />
  ) : (
    <StatusPill status={row.status} />
  )
}
function Decision({ row }: { row: Branch }) {
  return row.verdict ? (
    <span
      className={'badge ' + (row.verdict === 'deny' ? 'red' : row.verdict === 'approval' ? 'amber' : 'green')}
    >
      {verdicts()[row.verdict]}
    </span>
  ) : (
    <span className="muted">{tr('No decision')}</span>
  )
}
function RecordName({ row }: { row: Branch }) {
  return (
    <div className="sl-name">
      <span>
        {row.kind === 'order' ? row.resource : row.agent} · #{row.event.sequence}
      </span>
      <b>{row.label}</b>
    </div>
  )
}
function BranchList({
  root,
  active,
  heading = tr('Experiments'),
}: {
  root?: string
  active?: string
  heading?: string
}) {
  const [kind, setKind] = useState<BranchKind | ''>('')
  const [offset, setPage] = useState(0)
  const [picked, setPicked] = useState<{ id: string; hash: string }[]>([])
  const limit = 10
  const query = new URLSearchParams({ offset: String(offset), limit: String(limit + 1) })
  if (kind) query.set('kind', kind)
  if (root) query.set('root', root)
  const list = useApi<Branch[]>(simulations + '?' + query, true, 7500)
  const rows = list.data ?? []
  const mixed = new Set(picked.map((x) => x.hash)).size > 1
  const { me } = useWorkspace()
  return (
    <section className="panel sl-log">
      <header className="panel-head wrap">
        <h2>
          <GitBranch size={17} />
          {heading}
        </h2>
        {!root && (
          <div className="segmented" role="group" aria-label={tr('Branch type')}>
            {(
              [
                ['', tr('All')],
                ['order', tr('Order')],
                ['session', tr('Session')],
              ] as const
            ).map(([key, name]) => (
              <button
                key={key}
                aria-pressed={kind === key}
                onClick={() => {
                  setKind(key)
                  setPage(0)
                  setPicked([])
                }}
              >
                {name}
              </button>
            ))}
          </div>
        )}
        <span className="spacer" />
        {picked.length > 0 && (
          <button className="text-button muted" onClick={() => setPicked([])}>
            {tr('Clear')}
          </button>
        )}
        <button
          className="btn compact"
          onClick={() => (location.hash = compareUrl(picked.map((x) => x.id)))}
          disabled={picked.length < 2}
        >
          <GitCompareArrows size={15} />
          {tr('Compare branches · ')}
          {picked.length}/3
        </button>
      </header>
      {mixed && (
        <Callout tone="warn">
          {tr('The inputs or snapshots differ. Several factors may explain the results.')}
        </Callout>
      )}
      {list.error ? (
        <ErrorNote error={list.error} retry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading />
      ) : !rows.length ? (
        <Empty title={tr('No matching simulation branches')}>
          {canSubmit(me.role) && (
            <a href="#simulation/new" className="btn compact">
              {tr('Create from history')}
            </a>
          )}
        </Empty>
      ) : (
        <div className="sl-rows">
          <div className="sl-list-head">
            <span>
              <span className="sr-only">{tr('Choose')}</span>
            </span>
            <span>{tr('Source / branch')}</span>
            <span>{tr('Planner / fault')}</span>
            <span>{tr('Authorization')}</span>
            <span>{tr('Outcome')}</span>
            <span>{tr('Created')}</span>
            <span />
          </div>
          {rows.slice(0, limit).map((row) => {
            const isChecked = picked.some((x) => x.id === row.id)
            const visible = root && row.depth > 1
            return (
              <div key={row.id} className={'sl-row' + (row.id === active ? ' active' : '')}>
                <label>
                  <input
                    type="checkbox"
                    aria-label={tr('Compare ') + row.label + ' ' + shortId(row.id)}
                    checked={isChecked}
                    disabled={!isChecked && picked.length === 3}
                    onChange={(e) =>
                      setPicked(
                        e.target.checked
                          ? [...picked, { id: row.id, hash: row.input_hash }]
                          : picked.filter((x) => x.id !== row.id),
                      )
                    }
                  />
                </label>
                <a href={branchUrl(row.id)}>
                  <div>
                    {visible && <GitFork size={15} />}
                    <RecordName row={row} />
                  </div>
                  <div>
                    <code>{row.model}</code>
                    <small>
                      {row.fault === 'verify_mismatch' ? tr('Receipt mismatch') : faults()[row.fault]}
                    </small>
                  </div>
                  <Decision row={row} />
                  <BranchBadge row={row} />
                  <div>
                    <span>{timeLabel(row.created_at)}</span>
                    <small>{visible ? tr('Parent branch ') + shortId(row.source) : shortId(row.id)}</small>
                  </div>
                  <ChevronRight size={15} />
                </a>
              </div>
            )
          })}
        </div>
      )}
      <Pager
        offset={offset}
        size={limit}
        count={rows.length}
        hasNext={rows.length > limit}
        onPage={setPage}
      />
    </section>
  )
}

function LabHome() {
  const { me } = useWorkspace()
  return (
    <>
      <div className="tm-feature sl-home">
        <div className="tm-cover">
          <span className="tm-kicker">
            <GitFork size={16} />
            SIMULATION LAB
          </span>
          <h2>{tr('One input, multiple outcomes')}</h2>
          <p>
            {tr(
              'Branch from a snapshot or tool result. Change permissions or budget, test worker recovery and check receipts.',
            )}
          </p>
          <div className="instrument-actions">
            {canSubmit(me.role) && (
              <a href="#simulation/new" className="btn primary">
                <Plus size={15} />
                {tr('New experiment')}
              </a>
            )}
            <a href="#time" className="btn">
              <FileClock size={15} />
              {tr('Select an event')}
            </a>
            {me.mode === 'demo' && canSubmit(me.role) && (
              <a className="btn" href="#simulation/drill">
                <Radio size={15} />
                {tr('Recovery drill')}
              </a>
            )}
          </div>
        </div>
        <div className="tm-paths">
          <a href={canSubmit(me.role) ? '#simulation/new' : '#time'}>
            <span className="icon-tile amber">
              <ShieldCheck size={18} />
            </span>
            <div>
              <b>{tr('Order policy preview')}</b>
              <small>{tr('Inspect changes in automatic execution, review and denial')}</small>
            </div>
            <ArrowRight size={16} />
          </a>
          <a href={(canSubmit(me.role) ? '#simulation/new' : '#time') + '?kind=session'}>
            <span className="icon-tile violet">
              <Layers3 size={18} />
            </span>
            <div>
              <b>{tr('Session branches')}</b>
              <small>{tr('Reuse reads to compare choices and cost')}</small>
            </div>
            <ArrowRight size={16} />
          </a>
          <a href="#lab">
            <span className="icon-tile green">
              <FlaskConical size={18} />
            </span>
            <div>
              <b>{tr('Model evaluation')}</b>
              <small>{tr('Run a shared suite and check release criteria')}</small>
            </div>
            <ArrowRight size={16} />
          </a>
        </div>
      </div>
      <BranchList />
    </>
  )
}

function cell(row: BranchDetail, key: string) {
  const order = row.kind === 'order'
  switch (key) {
    case tr('Source event'):
      return (
        <a className="text-button" href={atUrl(row.kind, row.source, row.event)}>
          #{row.event.sequence} · {shortId(row.source)} <ArrowUpRight size={13} />
        </a>
      )
    case tr('Execution status'):
      return <BranchBadge row={row} />
    case tr('Authorization'):
      return <Decision row={row} />
    case tr('Planner version'):
      return <code>{row.model}</code>
    case tr('Effective stock'): {
      const settings = row.configuration.settings as { stock?: number | null } | undefined
      const stock = row.configuration.available ?? settings?.stock
      return typeof stock === 'number'
        ? stock + tr(' pcs') + (row.configuration.available != null ? tr(' · Assumed') : tr(' · Recorded'))
        : '—'
    }
    case tr('Config version'):
      return (order ? tr('Policy') : tr('Grant')) + ' v' + row.revision
    case tr('Fault injection'):
      return row.fault === 'verify_mismatch' ? tr('Receipt mismatch') : faults()[row.fault]
    case tr('Target'):
      return order ? tools()[row.target as Tool] : title(row.target)
    case tr('Input digest'):
      return <code title={row.input_hash}>{row.input_hash.slice(0, 12)}</code>
    case tr('Rule or reason'):
      return labError(row.reason)
    case tr('Call order'):
      return order
        ? row.proposal
          ? tools()[row.proposal as Tool]
          : '—'
        : row.calls.map(title).join(' → ') || '—'
    case tr('Effective limits'):
      return order
        ? tr('Auto ') +
            money(row.limits.auto_limit_cents, true) +
            tr(' · Hard limit ') +
            money(row.limits.hard_limit_cents, true)
        : counted(row.limits.steps, ' steps · ') + counted(row.limits.units, ' units')
    case tr('Usage'):
      return row.units == null ? '—' : counted(row.units, ' units')
    case tr('Preview result'):
      return projection(row)
    case tr('Retries / recoveries'):
      return row.retries + ' / ' + counted(row.recoveries, ' times')
    case tr('Elapsed'):
      return row.finished_at ? duration(row.finished_at - row.created_at) : '—'
    case tr('Result verification'):
      return row.verified ? (
        <span className="sl-good">
          <Check size={15} />
          {tr('Verified')}
        </span>
      ) : row.status === 'failed' ? (
        tr('Did not pass')
      ) : (
        tr('Incomplete')
      )
    default:
      return '—'
  }
}
function projection(row: Branch) {
  const value = row.result
  if (!value) return '—'
  if (row.kind === 'order' && typeof value.after_cents === 'number' && typeof value.before_cents === 'number')
    return money(value.before_cents, true) + ' → ' + money(value.after_cents, true)
  if (value.reserved != null)
    return tr('Reserve ') + value.reserved + tr(' pcs · Remaining ') + value.remaining
  return Object.entries(value)
    .slice(0, 3)
    .map(([k, v]) => formatValue(k, v))
    .join(' · ')
}
function comparison(row: BranchDetail, key: string) {
  switch (key) {
    case tr('Source event'):
      return row.source + ':' + row.event.hash
    case tr('Execution status'):
      return row.status
    case tr('Authorization'):
      return row.verdict
    case tr('Result verification'):
      return row.verified ? 'verified' : row.status === 'failed' ? 'failed' : 'pending'
    case tr('Input digest'):
      return row.input_hash
    case tr('Planner version'):
      return row.model
    case tr('Rule or reason'):
      return row.reason
    case tr('Call order'):
      return JSON.stringify([row.proposal, row.calls])
    case tr('Effective limits'):
      return JSON.stringify(row.limits)
    default:
      return cell(row, key)
  }
}
function Difference({ rows }: { rows: BranchDetail[] }) {
  if (rows.some((row) => !row.finished_at)) return tr('Waiting for all branches')
  if (rows.some((row) => row.input_hash !== rows[0].input_hash))
    return tr('Sources differ. Check each result.')
  const [a, b] = rows
  if (rows.length !== 2) return tr('Finished · ') + counted(rows.length, ' branches total')
  if (a.verdict && b.verdict && a.verdict !== b.verdict)
    return (
      <>
        {tr('Authorization ')}
        <b>{verdicts()[a.verdict]}</b> <ArrowRight size={14} /> <b>{verdicts()[b.verdict]}</b>
      </>
    )
  if (a.units != null && b.units != null && a.units !== b.units)
    return phrase(
      b.units < a.units ? 'Compared with A, B saved {0}.' : 'Compared with A, B used an extra {0}.',
      counted(Math.abs(b.units - a.units), ' units of execution'),
    )
  if (a.verdict !== b.verdict) return tr('Some branches stopped before the policy check')
  if (a.verified !== b.verified) return tr('Verification outcomes differ')
  if (a.status !== b.status) return tr('Final states differ')
  return tr('Both authorization and verification match')
}
function CompareTable({ rows }: { rows: BranchDetail[] }) {
  const orderOnly = rows.every((row) => row.kind === 'order')
  const columns = [
    tr('Planner version'),
    tr('Execution status'),
    tr('Authorization'),
    tr('Rule or reason'),
    tr('Call order'),
    ...(orderOnly ? [] : [tr('Usage'), tr('Effective stock')]),
    tr('Fault injection'),
    tr('Retries / recoveries'),
    tr('Effective limits'),
    tr('Preview result'),
    tr('Result verification'),
    tr('Elapsed'),
    tr('Source event'),
    tr('Input digest'),
    tr('Target'),
    tr('Config version'),
  ]
  const changedKeys = new Set(
    columns.filter((key) => new Set(rows.map((row) => comparison(row, key))).size > 1),
  )
  const [onlyDeltas, filter] = useState(false)
  return (
    <>
      {rows.length > 1 && (
        <div className="sl-filter">
          <div className="segmented" role="group" aria-label={tr('Comparison scope')}>
            <button aria-pressed={!onlyDeltas} onClick={() => filter(false)}>
              {tr('All metrics')}
            </button>
            <button aria-pressed={onlyDeltas} onClick={() => filter(true)}>
              {tr('Differences only · ')}
              {changedKeys.size}
            </button>
          </div>
          <span className="spacer" />
          <span className="sl-insight">
            <Difference rows={rows} />
          </span>
        </div>
      )}
      <div
        className="sl-compare-scroll"
        tabIndex={0}
        role="region"
        aria-label={tr('Branch comparison table')}
      >
        <table className="sl-compare">
          <thead>
            <tr>
              <th>{tr('Metric')}</th>
              {rows.map((row, index) => (
                <th key={row.id}>
                  <a href={branchUrl(row.id)}>
                    <span>{'ABC'[index]}</span>
                    {row.label}
                    <ArrowUpRight size={13} />
                  </a>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {columns.map((key) => {
              const changed = changedKeys.has(key)
              if (onlyDeltas && !changed) return null
              const values = rows.map((row) => cell(row, key))
              return (
                <tr key={key} className={changed ? 'changed' : ''}>
                  <th scope="row">{key}</th>
                  {values.map((v, i) => (
                    <td key={i}>{v}</td>
                  ))}
                </tr>
              )
            })}
            <tr>
              <th scope="row">{tr('Trace')}</th>
              {rows.map((row) => (
                <td key={row.id}>
                  <a className="text-button" href={atUrl(row.kind, row.id)}>
                    <Play size={13} />
                    {tr('Replay branch')}
                  </a>
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </>
  )
}

function ScenarioCard({ row }: { row: BranchDetail }) {
  const { me } = useWorkspace()
  const config = row.configuration
  const origin = atUrl(row.kind, row.source, row.event)
  const possible = row.has_snapshot && row.depth < 32
  const { input_hash: _hash, settings: _settings, ...form } = config
  return (
    <section className="panel sl-scenario">
      <header>
        <div>
          <span className="tm-kicker">
            {tr('Depth ')}
            {row.depth} · {timeLabel(row.created_at)}
          </span>
          <h2>{row.label}</h2>
        </div>
        <BranchBadge row={row} />
      </header>
      <div className="sl-ancestry">
        <a href={atUrl(row.kind, row.root)}>
          <FileClock size={16} />
          <small>{tr('Original run')}</small>
          <code>{shortId(row.root)}</code>
        </a>
        <ArrowRight size={14} />
        <a href={origin}>
          <Clock4 size={16} />
          <small>
            {tr('Parent #')}
            {row.event.sequence}
          </small>
          <code>{shortId(row.source)}</code>
        </a>
        <ArrowRight size={14} />
        <a className="active" href={atUrl(row.kind, row.id)}>
          <GitBranch size={16} />
          <small>{tr('Current branch')}</small>
          <code>{shortId(row.id)}</code>
        </a>
      </div>
      <div className="button-row">
        <a className="btn compact" href={atUrl(row.kind, row.id)}>
          <Play size={14} />
          {tr('Replay branch')}
        </a>
        <a className="btn compact" href={sourceUrl(row.kind, row.id)}>
          <SquareArrowOutUpRight size={14} />
          {tr('Execution details')}
        </a>
        {canSubmit(me.role) && (
          <a
            className="btn compact primary"
            href={possible ? forkUrl(row.kind, row.id) : forkUrl(row.kind, row.source, row.event)}
          >
            <GitFork size={14} />
            {possible ? tr('Branch from here') : tr('Retry from original snapshot')}
          </a>
        )}
        {row.kind === 'session' && canSubmit(me.role) && (
          <a className="btn compact" href={'#lab/sessions/branch/' + row.id}>
            <FlaskConical size={14} />
            {tr('Create evaluation case')}
          </a>
        )}
      </div>
      <div className="sl-fingerprint">
        {tr('Configuration fingerprint ')}
        <code>{row.fingerprint}</code>
        <CopyButton value={row.fingerprint} label={tr('Copy configuration fingerprint')} />
      </div>
      <details>
        <summary>{tr('View pinned configuration')}</summary>
        <Json value={config} label={tr('Experiment setup')} />
      </details>
      <button
        className="text-button"
        onClick={() => exportJson('scenario-' + row.id, { ...form, event: row.event })}
      >
        <Download size={14} />
        {tr('Export CLI scenario')}
      </button>
    </section>
  )
}

function Report({ ids }: { ids: string[] }) {
  const query = (id?: string) => simulations + '/' + (id ?? '')
  const a = useApi<BranchDetail>(query(ids[0]), true, 4500)
  const b = useApi<BranchDetail>(query(ids[1]), ids.length >= 2, 4500)
  const c = useApi<BranchDetail>(query(ids[2]), ids.length >= 3, 4500)
  const all = [a, b, c].slice(0, ids.length)
  const error = all.find((item) => item.error)
  if (error) return <ErrorNote error={error.error} retry={() => void error.refetch()} />
  if (!all.every((item) => !!item.data)) return <Loading />
  const rows = all.map((item) => item.data!)
  const first = rows[0]
  const same = rows.every((row) => row.input_hash === first.input_hash)
  const common = rows.every((row) => row.root === first.root)
  const multiple = rows.length > 1
  return (
    <>
      <div className="section-toolbar sl-top">
        <a href="#simulation" className="text-button muted">
          <ArrowLeft size={14} />
          {tr('All experiments')}
        </a>
        <h2>{multiple ? tr('Compare branches') : tr('Branch report')}</h2>
        <span className="spacer" />
        <button className="btn compact" onClick={() => exportJson('simulation-' + first.id, rows)}>
          <Download size={14} />
          {tr('Export report')}
        </button>
        <a className="btn compact" href={first.kind === 'session' ? '#lab/sessions' : '#lab'}>
          <FlaskConical size={14} />
          {first.kind === 'session' ? tr('Session regression') : tr('regression')}
        </a>
      </div>
      {multiple && (
        <Callout tone={same ? 'success' : 'warn'}>
          {same
            ? tr('Input digests match. All branches share the original inputs and recorded facts.')
            : tr('Input digests differ. Check sources and snapshots first.')}{' '}
          {tr('Differences are highlighted. Total time includes scheduling and retries.')}
        </Callout>
      )}
      {multiple && rows.every((row) => row.kind === 'session' && row.finished_at) && (
        <Decisions rows={rows} />
      )}
      <div className={multiple ? 'sl-multi' : 'sl-single'}>
        {!multiple && <ScenarioCard row={first} />}
        <section className="panel sl-report">
          <header className="panel-head wrap">
            <h2>
              <GitCompareArrows size={17} />
              {multiple ? tr('Outcome differences') : tr('Outcome')}
            </h2>
            <span className="spacer" />
            <span className="badge green">
              <ShieldCheck size={13} />
              {tr('0 business writes')}
            </span>
          </header>
          <CompareTable rows={rows} />
        </section>
      </div>
      <Callout>
        {tr(
          'Approval required means live execution would need an independent reviewer. This experiment only checks simulated receipts. It cannot approve the source task or change the ledger or inventory.',
        )}
      </Callout>
      {common && (
        <BranchList
          active={multiple ? undefined : first.id}
          root={first.root}
          heading={tr('Related branches')}
        />
      )}
    </>
  )
}

export default function Lab() {
  const [, view, ...ids] = location.hash.split('?')[0].split('/')
  const { me } = useWorkspace()
  if (!view) return <LabHome />
  if (
    view === 'drill' &&
    me.mode === 'demo' &&
    canSubmit(me.role) &&
    ids.length <= 2 &&
    (!ids.length || /^ses_[a-f0-9]{32}$/.test(ids[0])) &&
    (ids.length < 2 || /^trial_[a-f0-9]{32}$/.test(ids[1]))
  )
    return <Drill ids={ids} />
  if (view === 'new')
    return (
      <>
        <div className="section-toolbar">
          <a className="text-button muted" href="#simulation">
            <ArrowLeft size={15} />
            {tr('All experiments')}
          </a>
          <h2>{tr('New experiment')}</h2>
        </div>
        <RecordingPicker fork />
        <Callout>
          {tr(
            'Choose a record with an order snapshot or read result. You can still inspect history without a snapshot.',
          )}
        </Callout>
      </>
    )
  if (ids.every(validId)) {
    if ((view === 'order' || view === 'session') && ids.length === 1 && canSubmit(me.role))
      return <Builder kind={view as BranchKind} id={ids[0]} />
    if (
      (view === 'result' && ids.length === 1) ||
      (view === 'compare' && ids.length >= 2 && ids.length <= 3 && new Set(ids).size === ids.length)
    )
      return <Report ids={ids} />
  }
  return (
    <Callout tone="warn">
      {tr('Invalid link or insufficient permission for this action.')}
      <a href="#simulation">{tr('Back to lab')}</a>
    </Callout>
  )
}
