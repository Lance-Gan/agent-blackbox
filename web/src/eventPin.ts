import type { AuditEvent } from './types'

export type EventPin = Pick<AuditEvent, 'sequence' | 'hash'>

// Generated URLs contain only a tenant-local sequence and its digest.
// Require exactly one pair, including when a user pastes an edited link.
export function readPin(query: string): EventPin | null {
  if (query.includes('?')) return null
  const params = new URLSearchParams(query)
  const seq = params.get('at')
  const hash = params.get('hash')
  if (params.size !== 2 || !seq || !hash || !/^[1-9][0-9]*$/.test(seq) || !/^[a-f0-9]{64}$/.test(hash))
    return null
  const sequence = Number(seq)
  if (!Number.isSafeInteger(sequence)) return null
  return { sequence, hash }
}
export function eventQuery() {
  const pos = location.hash.indexOf('?')
  return pos < 0 ? '' : location.hash.slice(pos + 1)
}
export const matchesPin = (point: EventPin, pin: EventPin) =>
  point.sequence === pin.sequence && point.hash === pin.hash
export const pinQuery = (event: EventPin) => '?at=' + event.sequence + '&hash=' + event.hash
export const auditUrl = (event: EventPin) => '#audit' + pinQuery(event)
