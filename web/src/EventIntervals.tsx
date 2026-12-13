import { atUrl } from './time/model'
import { useState } from 'react'
import { ChartGantt, ChevronRight } from 'lucide-react'
import type { AuditEvent, Run } from './types'
import { active, clock, duration, events } from './format'
import { Fields, Json, Loading, Modal, useWorkspace } from './ui'

export function EventIntervals({ run, trace }: { run: Run; trace: AuditEvent[] }) {
  const { board } = useWorkspace()
  const [sequence, setSequence] = useState<number>()
  if (!trace.length) return <Loading text="正在读取事件" />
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
          事件间隔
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
              <span>{events[e.kind] ?? e.kind}</span>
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
            <span>已等待</span>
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
      <p>从上一事件到当前事件的间隔，包含排队、重试与人工等待。</p>
      {selected && (
        <Modal
          size="inspector"
          title={events[selected.kind] ?? selected.kind}
          subtitle={selected.kind}
          onClose={() => setSequence(undefined)}
        >
          <div className="modal-content">
            <Fields
              rows={[
                ['事件序号', '#' + selected.sequence],
                ['记录时间', clock(selected.at, true)],
                ['执行主体', selected.actor],
              ]}
            />
            <Json label="事件数据" value={selected.data} />
            <a className="btn" href={atUrl('order', run.id, selected)}>
              在时间机查看此事件
              <ChevronRight size={15} />
            </a>
          </div>
        </Modal>
      )}
    </div>
  )
}
