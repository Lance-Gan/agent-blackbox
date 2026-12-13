import { phrase, tr } from './i18n'
import { useState } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  BookCheck,
  CheckCircle2,
  CircleAlert,
  Download,
  Fingerprint,
  GitBranch,
  History,
  Link2,
  ShieldCheck,
  SquareArrowOutUpRight,
} from 'lucide-react'
import { request, useApi } from './api'
import { auditUrl, matchesPin, readPin, type EventPin } from './eventPin'
import { clock, events, shortId } from './format'
import { atUrl, validId } from './time/model'
import type { AuditEvent } from './types'
import { Callout, CopyButton, ErrorNote, exportJson, Json, Loading, useAction, useWorkspace } from './ui'
import './eventInspector.css'

type Origin = { id: string; name: string; url: string; replay?: string }
export function related(event: AuditEvent): Origin | undefined {
  const { session_id, benchmark_id, experiment_id } = event.data
  if (event.run_id && validId(event.run_id)) {
    return {
      id: event.run_id,
      name: tr('Orders'),
      url: '#runs/' + event.run_id,
      replay: atUrl('order', event.run_id, event),
    }
  }
  if (typeof session_id === 'string' && /^ses_[a-f0-9]{32}$/.test(session_id)) {
    return {
      id: session_id,
      name: tr('Agent sessions'),
      url: '#agents/' + session_id,
      replay: atUrl('session', session_id, event),
    }
  }
  if (typeof benchmark_id === 'string' && /^bench_[a-f0-9]{32}$/.test(benchmark_id))
    return { id: benchmark_id, name: tr('Model comparison'), url: '#lab/decisions/report/' + benchmark_id }
  if (typeof experiment_id === 'string' && /^trial_[a-f0-9]{32}$/.test(experiment_id))
    return { id: experiment_id, name: tr('Session regression'), url: '#lab/sessions/report/' + experiment_id }
}
type Integrity = {
  matched_event?: EventPin
  valid: boolean
  checked: number
  hash?: string
  first_invalid: number | null
}

function Check({ event }: { event: AuditEvent }) {
  const [integrity, save] = useState<Integrity>()
  const { act, busy, error } = useAction()
  const verify = () =>
    void act(async () => {
      save(undefined)
      save(
        await request<Integrity>('/v1/audit/verify?sequence=' + event.sequence + '&event_hash=' + event.hash),
      )
    })
  const valid =
    integrity &&
    integrity.valid &&
    !!integrity.matched_event &&
    matchesPin(event, integrity.matched_event) &&
    integrity.checked >= event.sequence &&
    (integrity.checked !== event.sequence || integrity.hash === event.hash)
  return (
    <div className="ei-check">
      <div>
        {integrity ? (
          valid ? (
            <CheckCircle2 size={20} />
          ) : (
            <CircleAlert size={20} />
          )
        ) : (
          <ShieldCheck size={20} />
        )}
        <div role="status">
          <strong>
            {!integrity
              ? tr('Link matches the event digest')
              : valid
                ? tr('Audit chain verified')
                : integrity.first_invalid
                  ? tr('Event #') + integrity.first_invalid + tr(' failed verification')
                  : tr('Verification does not cover this event')}
          </strong>
          <p>
            {valid
              ? tr('Verified from the first event through #') +
                integrity.checked +
                tr(', including this event.')
              : integrity
                ? tr('Check the independently retained chain head and source archive.')
                : tr(
                    'The server checks the full workspace chain without downloading every event to your browser.',
                  )}
          </p>
        </div>
        <button className="btn compact" disabled={busy} onClick={verify}>
          <BookCheck size={15} />
          {busy ? tr('Verifying') : integrity ? tr('Verify again') : tr('Verify integrity')}
        </button>
      </div>
      {error != null && <ErrorNote error={error} />}
      {valid && integrity.hash && (
        <div className="ei-head">
          <span>{tr('Verified chain head')}</span>
          <code>{integrity.hash}</code>
          <CopyButton label={tr('Copy verified chain head')} value={integrity.hash} />
        </div>
      )}
    </div>
  )
}

function Entry({ event }: { event: AuditEvent }) {
  const origin = related(event)
  return (
    <>
      <section className="panel ei-card">
        <header>
          <div className="ei-meta">
            <span className="eyebrow">
              <Fingerprint size={15} />
              {tr('Event #')}
              {event.sequence} · {event.tenant}
            </span>
            <h2>{events()[event.kind] ?? event.kind}</h2>
            <code>{event.kind}</code>
          </div>
          <div className="ei-actions">
            <div>
              <Link2 size={15} />
              {tr('Event link')}
              <CopyButton value={location.href} label={tr('Copy event link')} />
            </div>
            <button className="btn compact" onClick={() => exportJson('event-' + event.sequence, event)}>
              <Download size={15} />
              {tr('Export event')}
            </button>
          </div>
        </header>
        <dl>
          <div>
            <dt>{tr('Actor')}</dt>
            <dd>{event.actor}</dd>
          </div>
          <div>
            <dt>{tr('Recorded')}</dt>
            <dd>{clock(event.at, true)}</dd>
          </div>
          <div>
            <dt>{tr('Related object')}</dt>
            <dd>
              {origin ? (
                <a className="text-button" href={origin.url}>
                  {origin.name} · {shortId(origin.id)} <SquareArrowOutUpRight size={13} />
                </a>
              ) : (
                tr('Workspace')
              )}
            </dd>
          </div>
        </dl>
        <div className="ei-hashes">
          {[
            [tr('Event hash'), event.hash],
            [tr('Previous hash'), event.previous_hash],
          ].map(([name, value]) => (
            <div key={name}>
              <span>{name}</span>
              <code>{value}</code>
              <CopyButton value={value} label={phrase('Copy {0}', name)} />
            </div>
          ))}
        </div>
        <Check event={event} />
      </section>
      <section className="panel ei-body">
        <header className="panel-head wrap">
          <h2>
            <GitBranch size={17} />
            {tr('Raw record')}
          </h2>
          <span className="spacer" />
          {event.sequence > 1 && (
            <a
              className="text-button muted"
              href={auditUrl({ sequence: event.sequence - 1, hash: event.previous_hash })}
            >
              <ArrowLeft size={13} />
              {tr('Previous in chain')}
            </a>
          )}
          {origin?.replay ? (
            <a className="btn compact primary" href={origin.replay}>
              <History size={14} />
              {tr('Replay here')}
            </a>
          ) : (
            origin && (
              <a className="btn compact primary" href={origin.url}>
                {tr('Open report')}
                <ArrowUpRight size={14} />
              </a>
            )
          )}
        </header>
        <div>
          <Json label={'#' + event.sequence + tr(' · Event data')} value={event.data} />
        </div>
      </section>
    </>
  )
}

export function EventInspector({ query }: { query: string }) {
  const { me } = useWorkspace()
  const pin = readPin(query)
  const path = pin ? '/v1/events?after=' + (pin.sequence - 1) + '&through=' + pin.sequence + '&limit=1' : ''
  const item = useApi<AuditEvent[]>(path, !!pin)
  const event = item.data?.[0]
  return (
    <>
      <div className="section-toolbar sl-top">
        <a className="text-button muted" href="#audit">
          <ArrowLeft size={14} />
          {tr('All audit events')}
        </a>
        <h2>{tr('Event verification')}</h2>
      </div>
      {!pin ? (
        <Callout tone="warn">{tr('Invalid event number or hash. Reopen from the source record.')}</Callout>
      ) : item.error ? (
        <ErrorNote error={item.error} retry={() => void item.refetch()} />
      ) : !item.data ? (
        <Loading text={tr('Fetching original event')} />
      ) : item.data.length !== 1 || !event || event.tenant !== me.tenant || !matchesPin(event, pin) ? (
        <Callout tone="warn">
          {tr(
            'Cannot verify the event and hash in this workspace. Check your identity and the original link.',
          )}
        </Callout>
      ) : (
        <Entry key={event.hash} event={event} />
      )}
    </>
  )
}
