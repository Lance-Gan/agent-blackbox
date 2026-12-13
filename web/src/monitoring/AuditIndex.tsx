import { counted, tr, phrase } from '../i18n'
import { useState } from 'react'
import { ArrowUpRight, OctagonAlert } from 'lucide-react'
import { clock } from '../format'
import { Identifier } from '../design/Identifier'
import { eventTitle, phase } from '../time/model'
import type { AuditEvent } from '../types'

function exception(item: AuditEvent) {
  const state = phase(item)
  return state === 'fault' || state === 'stop'
}

// This axis is ordered by the visible page, not by elapsed time or by
// presumed chain continuity. Filtering may leave gaps in the sequence.
export function AuditIndex({ rows, open }: { rows: AuditEvent[]; open: (event: AuditEvent) => void }) {
  const [selected, choose] = useState<number>()
  const focus = rows.find((row) => row.sequence === selected) ?? rows.find(exception) ?? rows[0]
  if (!focus) return null
  const position = rows.indexOf(focus)
  const exceptions = rows.filter(exception)
  const next = rows.slice(position + 1).find(exception) ?? exceptions[0]
  return (
    <section className="audit-index" aria-label={tr('Event index')}>
      <div className="audit-range">
        <div>
          <span>{tr('Order on page')}</span>
          <code>
            #{rows[0].sequence} → #{rows.at(-1)!.sequence}
          </code>
          <span className="spacer" />
          {next && next !== focus ? (
            <button type="button" className="text-button" onClick={() => choose(next.sequence)}>
              <OctagonAlert size={13} />
              {tr('Error or stop ')}
              {counted(exceptions.length, ' items')}
              {exceptions.length > 1 ? tr(' · Next') : ''}
            </button>
          ) : (
            <span>
              {next ? tr('Only error or stop on this page selected') : tr('No errors or stops on this page')}
            </span>
          )}
        </div>
        <div className="audit-track">
          <div aria-hidden="true">
            {rows.map((row) => (
              <i key={row.sequence} data-phase={phase(row)} data-chosen={focus === row || undefined} />
            ))}
          </div>
          <input
            type="range"
            min={0}
            max={rows.length - 1}
            value={position}
            aria-label={tr('Locate event by position on page')}
            aria-valuetext={phrase(
              'Item {0}, event #{1}, {2}',
              position + 1,
              focus.sequence,
              eventTitle(focus),
            )}
            onChange={(e) => choose(rows[Number(e.target.value)].sequence)}
            disabled={rows.length === 1}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                open(focus)
              }
            }}
          />
        </div>
      </div>
      <button type="button" className="audit-point" onClick={() => open(focus)}>
        <span>
          <code>#{focus.sequence}</code>
          <time dateTime={new Date(focus.at).toISOString()}>{clock(focus.at, true)}</time>
        </span>
        <b>{eventTitle(focus)}</b>
        <Identifier name={focus.kind} />
        <ArrowUpRight size={16} />
      </button>
    </section>
  )
}
