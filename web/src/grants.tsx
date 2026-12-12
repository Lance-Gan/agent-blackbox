import { Bot } from 'lucide-react'
import { cents } from './actions'
import { limitsFor, money } from './format'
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
  if (readOnly) return '只读 · 仅查询订单'
  if (!Number.isFinite(auto) || !Number.isFinite(hard)) return '请检查工作区额度'
  return (auto === 0 ? '每笔审批' : '自动 ' + money(auto, true)) + ' · 最高 ' + money(hard, true)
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
      <h2>Agent 授权</h2>
      <p className="subtext">新增 Agent 默认为只读。实际退款额度取工作区与 Agent 限额中较低的一项。</p>
      <fieldset className="grant-list" disabled={disabled}>
        {names.length === 0 && <small>请先添加有效的 Agent 名称。</small>}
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
                    {valid ? scopeLabel(policy, name) : '请检查自动额度与硬上限'}
                  </small>
                </div>
                <select
                  aria-label={name + ' 权限'}
                  value={draft.mode}
                  onChange={(e) => patch({ mode: e.target.value as Mode })}
                >
                  <option value="inherit">继承工作区</option>
                  <option value="read">仅查询订单</option>
                  <option value="custom">自定义额度</option>
                </select>
              </div>
              {draft.mode === 'custom' && (
                <div className="form-row">
                  <label>
                    自动额度（元）
                    <input
                      aria-label={name + ' 自动额度'}
                      inputMode="decimal"
                      placeholder="继承工作区"
                      value={draft.auto}
                      onChange={(e) => patch({ auto: e.target.value })}
                    />
                  </label>
                  <label>
                    硬上限（元）
                    <input
                      aria-label={name + ' 硬上限'}
                      inputMode="decimal"
                      placeholder="继承工作区"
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
      <small>自动额度设为 0 时，每笔退款都要审批。只读身份在访问订单前即拦截退款。</small>
    </section>
  )
}
