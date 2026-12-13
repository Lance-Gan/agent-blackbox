import { tr } from './i18n'
import { atUrl } from './time/model'
import { useState } from 'react'
import { ChartGantt, ChevronRight } from 'lucide-react'
import type { AuditEvent, Run } from './types'
import { active, clock, duration, events } from './format'
import { Fields, Json, Loading, Modal, useWorkspace } from './ui'

export function EventIntervals({ run, trace }: { run: Run; trace: AuditEvent[] }) {
  const { board } = useWorkspace()
  const [sequence, setSequence] = useState<number>()
  if (!trace.length) return <Loading text={tr('Loading event')} />
  const start = trace[0].at
  const last = trace.at(-1)!.at
  const end = Math.max(last, active(run) ? board.now : (run.finished_at ?? last))
  const span = Math.max(1, end - start)
  const selected = trace.find((event) => event.sequence === sequence)
  return (
    <div className="intervals">
      <header>
        <strong>
          <ChartGantt size={16} />
          {tr('Event interval')}
        </strong>
        <span>
          {clock(start)} – {clock(end)}
        </span>
        <b>{duration(end - start)}</b>
      </header>
      <div className="interval-log">
        {trace.map((e, i) => {
          const previous = trace[i - 1]?.at ?? start
          const elapsed = Math.max(0, e.at - previous)
          return (
            <button key={e.sequence} onClick={() => setSequence(e.sequence)}>
              <span>{events()[e.kind] ?? e.kind}</span>
              <span className="interval-track">
                <i
                  style={{
                    left: Math.max(0, ((previous - start) / span) * 100) + '%',
                    width: (elapsed / span) * 100 + '%',
                  }}
                />
              </span>
              <code>{duration(elapsed)}</code>
              <ChevronRight size={13} />
            </button>
          )
        })}
        {active(run) && (
          <div>
            <span>{tr('Waited')}</span>
            <span className="interval-track">
              <i
                style={{
                  left: ((last - start) / span) * 100 + '%',
                  width: ((end - last) / span) * 100 + '%',
                }}
              />
            </span>
            <code>{duration(end - last)}</code>
          </div>
        )}
      </div>
      <p>{tr('Time since the previous event, including queues, retries and manual waits.')}</p>
      {selected && (
        <Modal
          size="inspector"
          title={events()[selected.kind] ?? selected.kind}
          subtitle={selected.kind}
          onClose={() => setSequence(undefined)}
        >
          <div className="modal-content">
            <Fields
              rows={[
                [tr('Event number'), '#' + selected.sequence],
                [tr('Recorded'), clock(selected.at, true)],
                [tr('Agent'), selected.actor],
              ]}
            />
            <Json label={tr('Event data')} value={selected.data} />
            <a className="btn" href={atUrl('order', run.id, selected)}>
              {tr('Open this event in Time Machine')}
              <ChevronRight size={15} />
            </a>
          </div>
        </Modal>
      )}
    </div>
  )
}
