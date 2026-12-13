import { money } from '../format'

/** Only for the recorded per-order cumulative threshold. It is not a new policy decision. */
export function RefundThreshold({
  limit,
  requested,
  prior,
}: {
  limit: number
  requested: number
  prior: number
}) {
  const total = prior + requested
  if (total <= limit || !total) return null
  return (
    <div className="threshold">
      {prior > 0 && <small>含历史退款 · 累计 {money(total)}</small>}
      <div aria-hidden>
        <i style={{ width: (limit / total) * 100 + '%' }} />
      </div>
      <small>
        <span>自动额度 {money(limit, true)}</span>
        <span>超出 {money(total - limit, true)}</span>
      </small>
    </div>
  )
}
