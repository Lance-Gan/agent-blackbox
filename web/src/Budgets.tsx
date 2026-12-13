import { tr } from './i18n'
import { useState, type ReactNode } from 'react'
import { Check, Wallet } from 'lucide-react'
import { useApi } from './api'
import { cents, clock, money } from './format'
import type { BudgetReport, BudgetBalance, RefundBudget } from './types'
import { Callout, ErrorNote, Loading, Modal } from './ui'

function yuan(value?: number | null) {
  return value == null ? '' : String(value / 100)
}
function valid(value: string) {
  return value === '' || (Number.isInteger(cents(value)) && cents(value) <= 1_000_000_000)
}
export function cap(value?: number | null) {
  return value == null ? tr('Unlimited') : money(value, true)
}
export function filterBudget(input: RefundBudget | null, names: string[]): RefundBudget | null {
  const agent_cents = Object.fromEntries(
    Object.entries(input?.agent_cents ?? {}).filter(([name]) => names.includes(name)),
  )
  if (input?.workspace_cents == null && !Object.keys(agent_cents).length) return null
  return { workspace_cents: input?.workspace_cents ?? null, agent_cents }
}

function BudgetRow({
  title,
  data,
  draft,
  onChange,
  disabled,
  workspace = false,
  readOnly = false,
}: {
  title: string
  data?: BudgetBalance
  draft: string
  onChange: (value: string) => void
  disabled: boolean
  workspace?: boolean
  readOnly?: boolean
}) {
  const used = (data?.confirmed_cents ?? 0) + (data?.reserved_cents ?? 0)
  const changed = draft !== yuan(data?.limit_cents)
  return (
    <div className={'budget-row' + (workspace ? ' budget-workspace' : '')}>
      <div className="budget-heading">
        <div>
          <strong title={title}>{title}</strong>
          {readOnly && <span className="badge gray">{tr('Read only')}</span>}
          <small>
            {data
              ? tr('Current limit ') + cap(data.limit_cents)
              : tr('New agent · Usage calculated on activation')}
          </small>
        </div>
        <label>
          <span>{tr('24h limit (CNY)')}</span>
          <input
            inputMode="decimal"
            aria-label={title + tr(' 24h limit')}
            aria-invalid={!valid(draft)}
            disabled={disabled}
            placeholder={tr('Unlimited')}
            value={draft}
            onChange={(e) => onChange(e.target.value)}
          />
        </label>
      </div>
      {data && (
        <div className="budget-amounts">
          <span>
            {tr('Verified')}
            <b>{money(data.confirmed_cents, true)}</b>
          </span>
          <span>
            {tr('Reserved')}
            <b>{money(data.reserved_cents, true)}</b>
          </span>
          <span>
            {readOnly ? tr('Refund access') : tr('Available budget')}
            <b>{readOnly ? tr('Disabled') : cap(data.remaining_cents)}</b>
          </span>
        </div>
      )}
      {!valid(draft) ? (
        <small className="budget-issue">
          {tr('Enter 0 to 10,000,000 CNY with up to two decimal places.')}
        </small>
      ) : (
        changed &&
        data &&
        draft !== '' && (
          <small className={cents(draft) < used ? 'budget-issue' : ''}>
            {cents(draft) < used
              ? tr('Usage exceeds the new limit. Saving blocks new refunds.')
              : tr('Available after change at current usage · ') + money(cents(draft) - used, true)}
          </small>
        )
      )}
    </div>
  )
}

export function BudgetDialog({
  names,
  readOnly,
  value,
  admin,
  revision,
  close,
  apply,
}: {
  names: string[]
  readOnly: string[]
  value: RefundBudget | null
  admin: boolean
  revision: number
  close: () => void
  apply: (next: RefundBudget | null) => void
}) {
  const report = useApi<BudgetReport>('/v1/refund-budget', true, 8000)
  const [workspace, setWorkspace] = useState(yuan(value?.workspace_cents))
  const [agents, setAgents] = useState(
    () => new Map(Object.entries(value?.agent_cents ?? {}).map(([name, n]) => [name, yuan(n)])),
  )
  const data = report.data
  const stale = Boolean(data && revision !== data.revision)
  const ready = Boolean(
    data &&
    !report.error &&
    !stale &&
    valid(workspace) &&
    names.every((name) => valid(agents.get(name) ?? '')),
  )
  function submit() {
    if (!ready || !admin) return
    const agent_cents = Object.fromEntries(
      [...agents.entries()]
        .filter(([name, v]) => names.includes(name) && v !== '')
        .map(([name, v]) => [name, cents(v)]),
    )
    apply(filterBudget({ workspace_cents: workspace === '' ? null : cents(workspace), agent_cents }, names))
    close()
  }
  return (
    <Modal
      title={tr('Rolling 24-hour refund budget')}
      size="wide"
      subtitle={tr('Totals include all orders. Both workspace and agent limits apply.')}
      onClose={close}
    >
      <div className="modal-content">
        {report.error ? (
          <ErrorNote error={report.error} />
        ) : !data ? (
          <Loading />
        ) : (
          <>
            <div className="budget-caption">
              <Wallet size={16} />
              {tr('Actual usage · Policy v')}
              {data.revision}
              <span className="spacer" />
              {clock(data.as_of)}
              {tr(' updated')}
            </div>
            <BudgetRow
              workspace
              title={tr('Workspace')}
              data={data.workspace}
              draft={workspace}
              onChange={setWorkspace}
              disabled={!admin}
            />
            {names.map((name) => (
              <BudgetRow
                key={name}
                title={name}
                readOnly={readOnly.includes(name)}
                data={Object.hasOwn(data.agents, name) ? data.agents[name] : undefined}
                draft={agents.get(name) ?? ''}
                onChange={(text) => setAgents(new Map(agents).set(name, text))}
                disabled={!admin}
              />
            ))}
            {stale ? (
              <Callout tone="warn">
                {tr('The workspace policy changed. Reload it before changing budgets.')}
              </Callout>
            ) : (
              <Callout>
                {tr('Unverified writes reserve budget. Verified amounts count toward rolling 24-hour usage.')}
                {admin &&
                  tr('Leave blank for unlimited. Enter 0 to pause refunds. Save the policy after applying.')}
              </Callout>
            )}
          </>
        )}
      </div>
      <footer className="modal-actions">
        <button type="button" className="btn" onClick={close}>
          {admin ? tr('Cancel') : tr('Back')}
        </button>
        {admin && (
          <button type="button" className="btn primary" disabled={!ready} onClick={submit}>
            <Check size={16} />
            {tr('Apply to draft')}
          </button>
        )}
      </footer>
    </Modal>
  )
}

export function BudgetHint({
  agent,
  amount,
  enabled = true,
  children,
}: {
  agent: string
  amount: number
  enabled?: boolean
  children?: ReactNode
}) {
  const response = useApi<BudgetReport>('/v1/refund-budget', enabled, 8000)
  const data = response.data
  if (!enabled) return children ?? null
  if (response.error)
    return (
      <Callout tone="warn">
        {tr('Refund budget unavailable. The gateway will recalculate it before execution.')}
      </Callout>
    )
  if (!data) return <Callout>{tr('Calculating available budget')}</Callout>
  const workspace = data.workspace.remaining_cents
  const individual = Object.hasOwn(data.agents, agent) ? data.agents[agent].remaining_cents : null
  const available = Math.min(workspace ?? Infinity, individual ?? Infinity)
  if (!Number.isFinite(available)) return children ?? null
  return (
    <>
      <Callout tone={amount > available ? 'warn' : 'soft'}>
        {tr('Available over 24 hours · ')}
        {money(available, true)} · {workspace === available ? tr('Workspace') : 'Agent'}
        {tr('Limit')}
        {amount > available
          ? tr('. Insufficient budget. It will be checked again before execution.')
          : tr('. Recalculated at execution.')}
      </Callout>
      {amount <= available && children}
    </>
  )
}
