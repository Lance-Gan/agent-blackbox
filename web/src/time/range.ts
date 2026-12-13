import type { BranchKind } from '../../../sdk/typescript/src/simulation'
import { matchesPin, pinQuery, readPin, type EventPin } from '../eventPin'
import type { AuditEvent } from '../types'

type Selection = { start: EventPin | null; end: EventPin }

export const identity = ({ sequence, hash }: EventPin): EventPin => ({ sequence, hash })

// Only the replay reader accepts a second pair. Audit, branching and evaluation actions must
// continue to use readPin, so a comparison link cannot become an ambiguous mutation input.
export function replaySelection(query: string | null, first: EventPin): Selection | null {
  if (query === null) return { start: null, end: identity(first) }
  const endOnly = readPin(query)
  if (endOnly) return { start: null, end: endOnly }
  const params = new URLSearchParams(query)
  if (query.includes('?') || params.size !== 4) return null
  const start = readPin(
    new URLSearchParams({
      at: params.get('from') ?? '',
      hash: params.get('fromHash') ?? '',
    }).toString(),
  )
  params.delete('from')
  params.delete('fromHash')
  const end = readPin(params.toString())
  if (!start || !end || start.sequence >= end.sequence) return null
  return { start, end }
}

export function rangeUrl(kind: BranchKind, id: string, start: EventPin, end: EventPin) {
  return '#time/' + kind + '/' + id + pinQuery(end) + '&from=' + start.sequence + '&fromHash=' + start.hash
}

// Keep both endpoints bound to identities when a live read is refreshed. Indexes alone could
// silently select a different event if the list was truncated or replaced between renders.
export function resolveSelection(
  trace: AuditEvent[],
  selection: Selection | null,
  kind: BranchKind,
  id: string,
) {
  if (!selection || !trace.length) return null
  let start: number | null = null
  let last = 0
  let end: number | null = null
  const tenant = trace[0].tenant
  for (const [index, event] of trace.entries()) {
    const owner = kind === 'order' ? event.run_id : event.data.session_id
    if (
      !tenant ||
      event.tenant !== tenant ||
      owner !== id ||
      (kind === 'session' && (!event.kind.startsWith('runtime.') || event.run_id !== null)) ||
      !Number.isSafeInteger(event.sequence) ||
      event.sequence <= last ||
      !Number.isSafeInteger(event.at) ||
      event.at < 0 ||
      !/^[a-f0-9]{64}$/.test(event.hash)
    )
      return null
    last = event.sequence
    if (selection.start && matchesPin(event, selection.start)) start = index
    if (matchesPin(event, selection.end)) {
      if (selection.start && (start === null || start >= index)) return null
      end = index
    }
  }
  return end === null ? null : { start, index: end }
}

export function elapsed(window: AuditEvent[]) {
  if (window.length < 2 || window.some((event, i) => i > 0 && window[i - 1].at > event.at)) return null
  const difference = window[window.length - 1].at - window[0].at
  return Number.isSafeInteger(difference) ? difference : null
}

// The materialized state can enter awaiting_approval at simulation.completed, before a
// request is issued. Count only the time after a request and inside the selected interval.
export function reviewWait(trace: AuditEvent[], start: number, index: number) {
  let waiting = false
  let ms = 0
  for (let i = 0; i < index; i++) {
    const e = trace[i]
    waiting =
      e.data.status === 'awaiting_approval' &&
      (waiting || e.kind === 'approval.requested' || e.kind === 'runtime.approval_requested')
    if (waiting && i >= start) ms += trace[i + 1].at - e.at
  }
  return ms
}

// Allowlist only the identity and timing metadata needed for the independent archive check.
// No workspace name, actors, request text, model outputs, tool arguments or receipts.
export function rangeManifest(kind: BranchKind, id: string, window: AuditEvent[]) {
  return {
    format: 'blackbox.replay-range.v1',
    source: { kind, id },
    elapsed_ms: elapsed(window),
    events: window.map(({ sequence, hash, kind, at }) => ({ sequence, hash, kind, at })),
  }
}
