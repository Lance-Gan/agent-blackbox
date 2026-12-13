import { useState } from 'react'
import { ArrowUpRight, ChevronUp, ChevronDown } from 'lucide-react'
import { Identifier, Fingerprint } from '../design/Identifier'
import { clock, duration } from '../format'
import { atUrl, eventTitle, phase } from '../time/model'
import type { AuditEvent } from '../types'
import { Loading } from '../ui'

function eventTone(event: AuditEvent) {
  const type = phase(event)
  if (type === 'review' && /requested|approval_required/.test(event.kind)) return 'review'
  if (type === 'stop' || type === 'fault') return 'exception'
  if (type === 'recovery' || type === 'verified') return 'confirmed'
}

function sourceOf(event: AuditEvent, session: boolean) {
  if (!session) return event.kind
  const data = event.data
  const item = data.observation ?? data.proposal
  if (typeof item === 'object' && item !== null && 'tool' in item && typeof item.tool === 'string')
    return item.tool
  return typeof data.tool === 'string' ? data.tool : undefined
}

export function ExecutionRegister({
  trace,
  id,
  onInspect,
  session = false,
  throughRequest = false,
}: {
  trace: AuditEvent[]
  session?: boolean
  throughRequest?: boolean
  id: string
  onInspect?: (value?: string) => void
}) {
  const [all, toggle] = useState(false)
  if (!trace.length) return <Loading text="正在读取执行事件" />
  const start = trace[0].at
  const end = trace.at(-1)!.at
  const span = Math.max(0, end - start)
  const limit = session ? 4 : 9
  const from = all ? 0 : Math.max(0, trace.length - limit)
  return (
    <section className="event-register" aria-label="执行事件">
      <header>
        <h3>{throughRequest ? '截至申请时' : '事件序列'}</h3>
        <b>{trace.length}</b>
        <span className="reg-elapsed" title="首末两条事件的时间差，包含其间的等待时间">
          记录跨度 <code>{span ? duration(span) : '0 ms'}</code>
        </span>
        <span className="spacer" />
        {trace.length > limit && (
          <button className="text-button" aria-expanded={all} onClick={() => toggle(!all)}>
            {all ? '只看最近 ' + limit + ' 条' : '展开全部'}{' '}
            {all ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>
        )}
        <a
          className="text-button"
          href={
            throughRequest
              ? atUrl('order', id, trace.at(-1))
              : session
                ? atUrl('session', id)
                : '#runs/' + id + '/replay'
          }
        >
          逐帧回放
          <ArrowUpRight size={13} />
        </a>
      </header>
      <div className="reg-labels" aria-hidden>
        <span>事件号</span>
        <span>执行时间</span>
        <span>动作</span>
        <span>事件类型</span>
        <span title="上一事件至此事件的记录间隔，按首末记录的总跨度绘制">相邻事件间隔</span>
        <span>间隔</span>
        <span>事件哈希</span>
      </div>
      <div className={session ? 'reg-rows live-rail' : 'reg-rows'} onPointerLeave={() => onInspect?.()}>
        {trace.slice(from).map((event, i) => {
          const prev = trace[i + from - 1]?.at ?? start
          const delta = Math.max(0, event.at - prev)
          const clamp = (ms: number) => Math.min(100, Math.max(0, (100 * ms) / Math.max(1, span)))
          return (
            <a
              key={event.sequence}
              className="reg-event"
              data-tone={eventTone(event)}
              href={atUrl(session ? 'session' : 'order', id, event)}
              onPointerEnter={() => onInspect?.(sourceOf(event, session))}
              onFocus={() => onInspect?.(sourceOf(event, session))}
              onBlur={() => onInspect?.()}
            >
              <code>
                <span className="sr-only">回到事件 </span>#{event.sequence}
              </code>
              <time dateTime={new Date(event.at).toISOString()} title={clock(event.at, true)}>
                {clock(event.at)}
              </time>
              <span title={eventTitle(event)} className="reg-action">
                <i />
                {eventTitle(event)}
              </span>
              <Identifier name={event.kind} />
              <span className="reg-span" aria-hidden>
                <i
                  style={{
                    left: `min(calc(100% - 2px), ${clamp(prev - start)}%)`,
                    width: clamp(delta) + '%',
                  }}
                />
              </span>
              <code>{i + from === 0 ? '—' : duration(delta)}</code>
              <Fingerprint hash={event.hash} />
            </a>
          )
        })}
      </div>
    </section>
  )
}
