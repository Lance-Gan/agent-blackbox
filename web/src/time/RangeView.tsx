import { ArrowRight, ArrowUpRight, ChevronDown, Clock3, Download, Fingerprint } from 'lucide-react'
import type { BranchKind } from '../../../sdk/typescript/src/simulation'
import { auditUrl } from '../eventPin'
import { clock, duration } from '../format'
import { counted, locale, phrase, tr } from '../i18n'
import type { AuditEvent } from '../types'
import { CopyButton, exportJson } from '../ui'
import { eventTitle, phase } from './model'
import { elapsed, rangeManifest, rangeUrl, reviewWait } from './range'
import './range.css'

type SelectionProps = {
  trace: AuditEvent[]
  start: number
  index: number
  seek: (i: number) => void
  setStart: (i: number) => void
  pause: () => void
}

function Endpoint({
  trace,
  start,
  index,
  seek,
  setStart,
  pause,
  first,
}: SelectionProps & { first: boolean }) {
  const pos = first ? start : index
  const point = trace[pos]
  const mark = first ? 'A' : 'B'
  const caption = first ? tr('Start event') : tr('End event')
  return (
    <div className="tm-endpoint">
      <label>
        <span className="tm-endpoint-id">{mark}</span>
        <span className="tm-endpoint-title">
          <small>
            {caption} · #{point.sequence}
          </small>
          <b>{eventTitle(point)}</b>
        </span>
        <ChevronDown size={15} />
        <select
          aria-label={caption}
          value={pos}
          onFocus={pause}
          onChange={(e) => (first ? setStart : seek)(Number(e.currentTarget.value))}
        >
          {trace.map(
            (event, i) =>
              (first ? i < index : i > start) && (
                <option key={event.sequence} value={i}>
                  #{event.sequence} · {eventTitle(event)}
                </option>
              ),
          )}
        </select>
      </label>
      <a className="text-button muted" href={auditUrl(point)} title={point.hash}>
        <Fingerprint size={14} />
        {phrase('Audit #{0}', point.sequence)} · {clock(point.at)}
        <ArrowUpRight size={13} />
      </a>
    </div>
  )
}

function Distribution({
  events,
  kind,
  id,
  review,
}: {
  events: AuditEvent[]
  kind: BranchKind
  id: string
  review: number
}) {
  const total = elapsed(events)
  if (total === null)
    return (
      <p className="tm-skew">{tr('Timestamps are out of order. Only the event sequence is reliable.')}</p>
    )
  const spans = events.slice(1).map((end, i) => ({ start: events[i], end, ms: end.at - events[i].at }))
  const recovery =
    spans.length === 1 && phase(spans[0].start) === 'fault' && phase(spans[0].end) === 'recovery'
  const longest = spans.reduce((before, current) => (current.ms > before.ms ? current : before))
  return (
    <div className="tm-distribution">
      <div className={'tm-gap-strip' + (spans.length === 1 ? ' single' : '')} aria-hidden>
        {spans.map(({ start, end, ms }) => (
          <i
            className={phase(start)}
            key={start.sequence}
            style={{ flexGrow: total === 0 ? 1 : ms }}
            title={`#${start.sequence} → #${end.sequence} · ${ms} ms`}
          />
        ))}
      </div>
      <div className="tm-gap-info">
        <span>
          <Clock3 size={14} />
          {recovery ? tr('Time to recovery') : tr('Recorded interval')}{' '}
          <b>{total.toLocaleString(locale())} ms</b>
        </span>
        {review > 0 && (
          <span>
            {tr('Time spent awaiting review')} <b>{duration(review)}</b>
          </span>
        )}
        {spans.length > 1 && total > 0 && (
          <a className="text-button" href={rangeUrl(kind, id, longest.start, longest.end)}>
            {tr('Longest gap')} · #{longest.start.sequence} → #{longest.end.sequence} · {duration(longest.ms)}
            <ArrowUpRight size={14} />
          </a>
        )}
      </div>
    </div>
  )
}

export function RangeView(props: SelectionProps & { kind: BranchKind; id: string; fields: number }) {
  const { trace, start, index, kind, id, fields, pause } = props
  const events = trace.slice(start, index + 1)
  const first = trace[start]
  const last = trace[index]
  const total = elapsed(events)
  const name = 'range-' + id + '-' + first.sequence + '-' + last.sequence
  const command = `blackbox replay-check ${name}.json history.ndjson --checkpoint head.json --start-hash ${first.hash} --end-hash ${last.hash}`
  return (
    <section className="tm-range" aria-label={tr('Event comparison')}>
      <div className="tm-endpoints">
        <Endpoint {...props} first />
        <div className="tm-span" role="status">
          <b>{total === null ? '—' : duration(total)}</b>
          <ArrowRight size={16} />
          <span>{counted(events.length, ' events')}</span>
        </div>
        <Endpoint {...props} first={false} />
      </div>
      <Distribution events={events} kind={kind} id={id} review={reviewWait(trace, start, index)} />
      <div className="tm-range-meta">
        <span>{phrase('Fields changed · {0}', fields)}</span>
        <span>
          {phrase(
            'Review events · {0}',
            events.filter(
              (e) =>
                e.kind.startsWith('approval.') ||
                /^runtime\.(approval_requested|approved|rejected)$/.test(e.kind),
            ).length,
          )}
        </span>
        <span>
          {phrase(
            'Recoveries · {0}',
            events.filter((e) => e.kind === 'lease.recovered' || e.kind === 'runtime.recovered').length,
          )}
        </span>
        <span className="spacer" />
        <button
          className="btn compact"
          onClick={() => {
            pause()
            exportJson(name, rangeManifest(kind, id, events))
          }}
        >
          <Download size={14} />
          {tr('Export event index')}
        </button>
      </div>
      <details
        className="tm-range-help"
        onToggle={(e) => {
          if (e.currentTarget.open) pause()
        }}
      >
        <summary>{tr('How to verify this range offline')}</summary>
        <p>
          {tr(
            'Export the index and check it against a full audit archive with a trusted checkpoint. The index contains only the source ID, event references, types and timing.',
          )}
        </p>
        <div>
          <code>{command}</code>
          <CopyButton value={command} label={tr('Copy verification command')} />
        </div>
        <p>
          {tr(
            'The interval includes waits between recorded events. Gaps do not measure tool latency. Moving to or before A closes the comparison.',
          )}
        </p>
      </details>
    </section>
  )
}
