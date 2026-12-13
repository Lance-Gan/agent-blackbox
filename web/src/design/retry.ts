// Retry-After may hold delay-seconds or an HTTP date. A missing or invalid
// header must not lock the interface or be confused with an immediate retry.
export function retryAfter(value: string | null, now = Date.now()): number | undefined {
  if (!value) return
  const raw = value.trim()
  const at = /^\d+$/.test(raw)
    ? now + Number(raw) * 1000
    : /^[a-z]{3}, \d{2} [a-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/i.test(raw)
      ? Date.parse(raw)
      : NaN
  return Number.isFinite(at) && at > now && at <= 8.64e15 ? at : undefined
}
