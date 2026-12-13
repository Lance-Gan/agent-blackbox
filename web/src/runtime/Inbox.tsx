import { ChevronRight, PackageCheck, UserRoundCheck } from 'lucide-react'
import { useApi } from '../api'
import { timeLabel } from '../format'
import { ErrorNote, Loading, useWorkspace, StatusPill } from '../ui'
import type { SessionSummary, SessionStatus } from '../../../sdk/typescript/src/runtime'
import { sessions, title } from './model'

export function SessionBadge({ status }: { status: SessionStatus }) {
  if (status === 'awaiting_input') return <span className="badge blue">等待提议</span>
  return <StatusPill status={status} />
}

export function SessionInbox() {
  const { board } = useWorkspace()
  const list = useApi<SessionSummary[]>(
    sessions + '?status=awaiting_approval&limit=10',
    board.session_pending > 0,
  )
  if (!board.session_pending) return null
  return (
    <section className="panel">
      <header className="panel-head">
        <h2>
          <UserRoundCheck size={18} />
          Agent 工具审批 <span className="queue-total">{board.session_pending}</span>
        </h2>
        <span className="spacer" />
        <a className="text-button" href="#agents?status=awaiting_approval">
          查看全部
        </a>
      </header>
      {list.error ? (
        <ErrorNote error={list.error} />
      ) : !list.data ? (
        <Loading />
      ) : (
        list.data.map((item) => (
          <a className="session-inbox" key={item.id} href={'#agents/' + item.id}>
            <span className="icon-tile amber">
              <PackageCheck size={19} />
            </span>
            <span>
              <b>
                {title(item.target)} · {item.agent}
              </b>
              <small>{item.objective}</small>
            </span>
            <small>{timeLabel(item.created_at)}</small>
            <span className="text-button">
              核对会话
              <ChevronRight size={14} />
            </span>
          </a>
        ))
      )}
    </section>
  )
}
