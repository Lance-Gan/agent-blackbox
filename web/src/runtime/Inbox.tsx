import { counted, tr } from '../i18n'
import { useState } from 'react'
import { ArrowUpRight, ChevronDown, ChevronUp, UserRoundCheck } from 'lucide-react'
import { useApi } from '../api'
import { clock, shortId, timeLabel } from '../format'
import { ErrorNote, Loading, useWorkspace, StatusPill } from '../ui'
import type { SessionSummary, SessionStatus } from '../../../sdk/typescript/src/runtime'
import { sessions, title } from './model'
import './inbox.css'

export function SessionBadge({ status }: { status: SessionStatus }) {
  if (status === 'awaiting_input') return <span className="badge blue">{tr('Awaiting proposal')}</span>
  return <StatusPill status={status} />
}

function PendingTool({ item }: { item: SessionSummary }) {
  return (
    <a className="session-inbox" href={'#agents/' + item.id}>
      <span className="inbox-id">
        <code title={item.id}>{shortId(item.id)}</code>
        <time
          dateTime={new Date(item.created_at).toISOString()}
          title={tr('Session started ') + clock(item.created_at, true)}
        >
          {timeLabel(item.created_at)}
        </time>
      </span>
      <span className="inbox-target">
        <b title={item.target}>{title(item.target)}</b>
        <code title={item.agent}>{item.agent}</code>
      </span>
      <small title={item.objective}>{item.objective}</small>
      <span className="sr-only">
        {tr('Check session ')}
        {item.id}
      </span>
      <ArrowUpRight size={15} aria-hidden="true" />
    </a>
  )
}

export function SessionInbox() {
  const { board } = useWorkspace()
  const [expanded, expand] = useState(false)
  const list = useApi<SessionSummary[]>(
    sessions + '?status=awaiting_approval&limit=10',
    board.session_pending > 0,
  )
  if (!board.session_pending) return null
  // The count covers the workspace. Only the loaded slice can be expanded here.
  const rows = list.data ?? []
  const limit = 3
  const more = !list.error && rows.length > limit
  return (
    <section className="panel tool-inbox">
      <header className="panel-head wrap">
        <h2>
          <UserRoundCheck size={17} />
          {tr('Agent tool requests · ')}
          <span className="queue-total">{board.session_pending}</span>
        </h2>
        <span className="spacer" />
        {more && (
          <button
            className="text-button"
            aria-controls="pending-tools"
            aria-expanded={expanded}
            onClick={() => expand(!expanded)}
          >
            {expanded ? (
              <>
                {tr('Collapse ')}
                <ChevronUp size={14} />
              </>
            ) : (
              <>
                {tr('Show ')}
                {counted(rows.length, ' items ')}
                <ChevronDown size={14} />
              </>
            )}
          </button>
        )}
        <a className="text-button" href="#agents?status=awaiting_approval">
          {tr('View all ')}
          <ArrowUpRight size={13} />
        </a>
      </header>
      {list.error ? (
        <ErrorNote error={list.error} retry={() => void list.refetch()} />
      ) : !list.data ? (
        <Loading />
      ) : !rows.length ? (
        <p className="inbox-empty">
          {tr('Pending sessions changed.')}
          <button className="text-button" onClick={() => void list.refetch()}>
            {tr('Reload evidence')}
          </button>
        </p>
      ) : (
        <div className="inbox-register" id="pending-tools">
          {(expanded ? rows : rows.slice(0, limit)).map((item) => (
            <PendingTool item={item} key={item.id} />
          ))}
        </div>
      )}
    </section>
  )
}
