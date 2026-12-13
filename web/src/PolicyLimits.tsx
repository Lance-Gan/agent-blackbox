import { tr, phrase } from './i18n'
import { useState } from 'react'
import { Gauge } from 'lucide-react'
import { limitsFor, money } from './format'
import type { Policy } from './types'

function reading(policy: Policy, agent: string) {
  if (!agent) return { readOnly: false, auto: policy.auto_limit_cents, hard: policy.hard_limit_cents }
  if (!policy.allowed_agents.includes(agent)) return
  return limitsFor(policy, agent)
}

// Only the cumulative per-order amount rule. The server still checks the complete policy.
export function PolicyLimits({ current, draft }: { current: Policy; draft?: Policy }) {
  const [selected, choose] = useState('')
  const agents = [...new Set([...current.allowed_agents, ...(draft?.allowed_agents ?? [])])]
  const agent = agents.includes(selected) ? selected : ''
  const active = reading(current, agent)
  const next = draft ? reading(draft, agent) : undefined
  const different =
    draft &&
    (next?.auto !== active?.auto || next?.hard !== active?.hard || next?.readOnly !== active?.readOnly)
  const max = Math.max(active?.hard ?? 0, next?.hard ?? 0, 1)

  function band(name: string, limit: ReturnType<typeof reading>) {
    if (!limit || limit.readOnly || !limit.hard)
      return (
        <div className="limit-line">
          <b>{name}</b>
          <span>
            {!limit
              ? tr('Not authorized')
              : limit.readOnly
                ? tr('Read only · No refunds')
                : tr('Hard limit is zero · No refunds')}
          </span>
        </div>
      )
    const { auto, hard } = limit
    return (
      <div className="limit-line">
        <b>{name}</b>
        <div>
          <div className="limit-track" aria-hidden="true">
            <span style={{ width: (auto / max) * 100 + '%' }} />
            <span style={{ width: ((hard - auto) / max) * 100 + '%' }} />
          </div>
          <div className="limit-key">
            <span>{auto ? tr('Auto ≤ ') + money(auto, true) : tr('No automatic refunds')}</span>
            {auto < hard && (
              <span>
                {auto > 0
                  ? phrase('Review above {0} through {1}', money(auto, true), money(hard, true))
                  : phrase('Review ≤ {0}', money(hard, true))}
              </span>
            )}
            <span>
              {tr('Block > ')}
              {money(hard, true)}
            </span>
          </div>
        </div>
      </div>
    )
  }
  return (
    <section className="panel policy-limits">
      <div>
        <h3>
          <Gauge size={16} />
          {tr(' cumulative order limit')}
        </h3>
        <select
          className="compact-select"
          aria-label={tr('Inspect thresholds')}
          value={agent}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">{tr('Workspace limit')}</option>
          {agents.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </div>
      <div aria-live="polite">
        {band(tr('Saved'), active)}
        {different && band(tr('Draft'), next)}
        {!draft && <small>{tr('Fix the draft to compare limits.')}</small>}
      </div>
    </section>
  )
}
