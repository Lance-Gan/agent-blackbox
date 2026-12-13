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
          <span>{!limit ? '未授权' : limit.readOnly ? '只读 · 不允许退款' : '硬上限为零 · 不允许退款'}</span>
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
            <span>{auto ? '自动 ≤ ' + money(auto, true) : '不自动退款'}</span>
            {auto < hard && (
              <span>
                {auto > 0
                  ? `超 ${money(auto, true)} 至 ${money(hard, true)} 需审批`
                  : `审批 ≤ ${money(hard, true)}`}
              </span>
            )}
            <span>拦截 &gt; {money(hard, true)}</span>
          </div>
        </div>
      </div>
    )
  }
  return (
    <section className="panel policy-limits">
      <div>
        <h3>
          <Gauge size={16} /> 单笔订单累计额度
        </h3>
        <select
          className="compact-select"
          aria-label="查看额度范围"
          value={agent}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">工作区上限</option>
          {agents.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </div>
      <div aria-live="polite">
        {band('已保存', active)}
        {different && band('草稿', next)}
        {!draft && <small>修正草稿后可对照额度变化。</small>}
      </div>
    </section>
  )
}
