import { tr } from './i18n'
import { Bot } from 'lucide-react'
import { cents, limitsFor, money } from './format'
import type { AgentGrant, Policy } from './types'

type Mode = 'inherit' | 'custom' | 'read'
type Draft = { mode: Mode; auto: string; hard: string }
export type Grants = Map<string, Draft>
const initial: Draft = { mode: 'read', auto: '', hard: '' }

export function loadGrants(policy: Policy): Grants {
  return new Map(
    policy.allowed_agents.map((name) => {
      const grant =
        policy.agent_grants && Object.hasOwn(policy.agent_grants, name)
          ? policy.agent_grants[name]
          : undefined
      const mode = !grant ? 'inherit' : grant.allow_refunds ? 'custom' : 'read'
      return [
        name,
        {
          mode,
          auto: grant?.auto_limit_cents == null ? '' : String(grant.auto_limit_cents / 100),
          hard: grant?.hard_limit_cents == null ? '' : String(grant.hard_limit_cents / 100),
        },
      ]
    }),
  )
}

export function serializeGrants(names: string[], drafts: Grants) {
  const pairs: [string, AgentGrant][] = []
  for (const name of names) {
    const draft = drafts.get(name) ?? initial
    if (draft.mode === 'inherit') continue
    if (draft.mode === 'read') pairs.push([name, { allow_refunds: false }])
    else
      pairs.push([
        name,
        {
          allow_refunds: true,
          auto_limit_cents: draft.auto === '' ? null : cents(draft.auto),
          hard_limit_cents: draft.hard === '' ? null : cents(draft.hard),
        },
      ])
  }
  return Object.fromEntries(pairs)
}

export function validGrant(grant?: AgentGrant) {
  if (!grant?.allow_refunds) return true
  const { auto_limit_cents: a, hard_limit_cents: h } = grant
  return (
    [a, h].every((n) => n == null || (Number.isInteger(n) && n >= 0 && n <= 1_000_000_000)) &&
    (a == null || h == null || a <= h)
  )
}

export function scopeLabel(policy: Policy, name: string) {
  const { auto, hard, readOnly } = limitsFor(policy, name)
  if (readOnly) return tr('Read only · Order lookups')
  if (!Number.isFinite(auto) || !Number.isFinite(hard)) return tr('Check workspace limits')
  return (
    (auto === 0 ? tr('Review every refund') : tr('Auto ') + money(auto, true)) +
    tr(' · Max ') +
    money(hard, true)
  )
}

export function GrantEditor({
  policy,
  values,
  update,
  disabled,
}: {
  policy: Policy
  values: Grants
  update: (next: Grants) => void
  disabled: boolean
}) {
  const names = [...new Set(policy.allowed_agents)]
    .filter((n) => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(n))
    .slice(0, 100)
  return (
    <section className="panel pad form-panel">
      <h2>{tr('Agent grants')}</h2>
      <p className="subtext">
        {tr('New agents start read-only. The lower of the workspace and agent limits applies.')}
      </p>
      <fieldset className="grant-list" disabled={disabled}>
        {names.length === 0 && <small>{tr('Add a valid agent ID first.')}</small>}
        {names.map((name) => {
          const draft = values.get(name) ?? initial
          const patch = (item: Partial<Draft>) => update(new Map(values).set(name, { ...draft, ...item }))
          const valid = validGrant(
            policy.agent_grants && Object.hasOwn(policy.agent_grants, name)
              ? policy.agent_grants[name]
              : undefined,
          )
          return (
            <div className="grant" key={name}>
              <div className="grant-summary">
                <span className="icon-tile violet">
                  <Bot size={17} />
                </span>
                <div>
                  <b title={name}>{name}</b>
                  <small className={!valid ? 'grant-error' : ''}>
                    {valid ? scopeLabel(policy, name) : tr('Check automatic and hard limits')}
                  </small>
                </div>
                <select
                  aria-label={name + tr(' permissions')}
                  value={draft.mode}
                  onChange={(e) => patch({ mode: e.target.value as Mode })}
                >
                  <option value="inherit">{tr('Inherit workspace')}</option>
                  <option value="read">{tr('Order lookups only')}</option>
                  <option value="custom">{tr('Custom limits')}</option>
                </select>
              </div>
              {draft.mode === 'custom' && (
                <div className="form-row">
                  <label>
                    {tr('Auto limit (CNY)')}
                    <input
                      aria-label={name + tr(' automatic limit')}
                      inputMode="decimal"
                      placeholder={tr('Inherit workspace')}
                      value={draft.auto}
                      onChange={(e) => patch({ auto: e.target.value })}
                    />
                  </label>
                  <label>
                    {tr('Hard cap (CNY)')}
                    <input
                      aria-label={name + tr(' hard limit')}
                      inputMode="decimal"
                      placeholder={tr('Inherit workspace')}
                      value={draft.hard}
                      onChange={(e) => patch({ hard: e.target.value })}
                    />
                  </label>
                </div>
              )}
            </div>
          )
        })}
      </fieldset>
      <small>
        {tr(
          'Setting the automatic limit to 0 requires review for every refund. Read-only roles block refunds before reading the order.',
        )}
      </small>
    </section>
  )
}
