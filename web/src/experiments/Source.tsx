import { useState } from 'react'
import { ArrowLeft, ChevronRight, GitFork, Search, Layers3, Plus } from 'lucide-react'
import type { AgentSession } from '../../../sdk/typescript/src/runtime'
import type { RuntimeCase } from '../../../sdk/typescript/src/experiments'
import { useApi } from '../api'
import { sessions, title, useCatalog } from '../runtime/model'
import { SessionBadge } from '../runtime/Inbox'
import type { AuditEvent, RunCursor } from '../types'
import { clock, shortId, timeLabel } from '../format'
import { Callout, Empty, ErrorNote, Loading, Modal, Pager, useWorkspace } from '../ui'
import { atUrl, eventTitle, requestedIndex, sessionAt } from '../time/model'
import { useSessionSearch } from '../time/search'
import { expected, presets, single, summarize } from './model'

type Selection = { remaining: number; add: (cases: RuntimeCase[]) => void }

export function SelectSession({ pick, close }: { pick: (id: string) => void; close: () => void }) {
  const [q, set] = useState('')
  const [history, page] = useState<RunCursor[]>([])
  const size = 6
  const data = useSessionSearch(q, size, { before: history.at(-1), sandbox: false })
  const after = data.data?.next_cursor
  const { launch } = useWorkspace()
  return (
    <div className="modal-content ev-select">
      <div className="search-field">
        <Search size={15} />
        <input
          data-focus-on-open
          type="search"
          maxLength={128}
          aria-label="筛选评估来源"
          placeholder="会话 ID、任务目标、工具或 SKU"
          value={q}
          onChange={(e) => {
            set(e.target.value)
            page([])
          }}
        />
      </div>
      {data.error ? (
        <ErrorNote error={data.error} retry={() => void data.refetch()} />
      ) : !data.data ? (
        <Loading />
      ) : !data.data.items.length ? (
        <Empty title={q ? '没有符合条件的历史会话' : '还没有业务会话'}>
          {!q && (
            <button
              className="btn"
              onClick={() => {
                close()
                launch()
              }}
            >
              发起 Agent 会话
            </button>
          )}
        </Empty>
      ) : (
        <>
          <div>
            {data.data.items.map((row) => (
              <button className="ev-source" key={row.id} disabled={!row.count} onClick={() => pick(row.id)}>
                <div>
                  <b>
                    {title(row.target)} · {row.agent}
                  </b>
                  <small>{row.objective}</small>
                  <small>
                    <code>{shortId(row.id)}</code> · {timeLabel(row.created_at)} ·{' '}
                    {row.count ? row.count + ' 次调用' : '缺少读取记录'}
                  </small>
                </div>
                <SessionBadge status={row.status} />
                <ChevronRight size={15} />
              </button>
            ))}
          </div>
          <Pager
            count={data.data.items.length}
            offset={history.length * size}
            size={size}
            hasNext={!!after}
            onPage={(n) => {
              if (n < history.length * size) page(history.slice(0, -1))
              else if (after) page([...history, after])
            }}
          />
        </>
      )}
    </div>
  )
}

function ChooseEvidence({
  row,
  trace,
  revision,
  remaining,
  add,
  pinned,
}: { row: AgentSession; trace: AuditEvent[]; revision: number; pinned: boolean } & Selection) {
  const [hash, choose] = useState(
    () => trace[pinned ? requestedIndex(trace, trace.length - 1) : trace.length - 1]?.hash,
  )
  const first = trace.findIndex((e) => e.data.observation)
  const index = trace.findIndex((e) => e.hash === hash)
  if (first < 0 || index < first)
    return (
      <Callout tone="warn">
        找不到与链接匹配且包含读取结果的事件。
        <a className="text-button" href={atUrl('session', row.id)}>
          核对历史
        </a>
      </Callout>
    )
  const event = trace[index]
  const frame = sessionAt(row, trace.slice(0, index + 1))
  const one = single(frame, event, revision)
  const cases = presets(frame, one)
  return (
    <>
      <div className="ev-source-summary">
        <b>
          {title(row.target)} · {row.agent}
        </b>
        <code>
          {shortId(row.id)} · 授权 v{revision}
        </code>
        <p>{row.objective}</p>
      </div>
      <label>
        来源时间点
        <select value={hash} onChange={(e) => choose(e.target.value)}>
          {trace.slice(first).map((e) => (
            <option key={e.hash} value={e.hash}>
              #{e.sequence} · {eventTitle(e)} · {clock(e.at)}
            </option>
          ))}
        </select>
      </label>
      <div className="ev-source-facts">
        <h3>
          <GitFork size={15} />
          将使用的读取结果
        </h3>
        <p>
          {frame.history
            .filter((h) => row.binding.tools.some((t) => t.name === h.tool && t.effect === 'read'))
            .map((h) => title(h.tool))
            .join(' → ')}
        </p>
        <small>只有该时间点前已记录的读取结果可用。切换到更早的事件可能导致后续调用缺少历史值。</small>
      </div>
      <div className="ev-prepared">
        <h3>推荐用例</h3>
        {cases.map((c) => (
          <div key={c.label}>
            <span>{c.label}</span>
            <small>
              {summarize(c)} · {expected[c.expected]}
            </small>
          </div>
        ))}
      </div>
      <div className="button-row ev-actions">
        <button className="btn" onClick={() => add([one])}>
          <Plus size={15} />
          只添加当前输入
        </button>
        <button className="btn primary" disabled={remaining < 3} onClick={() => add(cases)}>
          <Layers3 size={15} />
          添加 3 个用例
        </button>
      </div>
      {remaining < 3 && <small>当前还能添加 {remaining} 项，请选择单条输入。</small>}
    </>
  )
}
function Evidence({ id, pinned, ...props }: { id: string; pinned: boolean } & Selection) {
  const session = useApi<AgentSession>(sessions + '/' + id)
  const log = useApi<AuditEvent[]>(sessions + '/' + id + '/events')
  const catalog = useCatalog()
  const error = session.error ?? log.error ?? catalog.error
  if (error)
    return (
      <ErrorNote
        error={error}
        retry={() => {
          void session.refetch()
          void log.refetch()
          void catalog.refetch()
        }}
      />
    )
  if (!session.data || !log.data || !catalog.data) return <Loading />
  const profile = catalog.data.profiles.find((p) => p.agent === session.data!.agent)
  if (!profile?.grant.enabled) return <Callout tone="warn">该会话的 Agent 当前没有执行授权。</Callout>
  return (
    <ChooseEvidence
      row={session.data}
      trace={log.data}
      revision={profile.revision}
      pinned={pinned}
      {...props}
    />
  )
}
export function Source({
  initial,
  close,
  ...selection
}: { initial?: string; close: () => void } & Selection) {
  const [id, pick] = useState(initial)
  const [direct, setDirect] = useState(!!initial)
  return (
    <Modal title={id ? '选择历史快照' : '选择业务会话'} onClose={close} size="wide">
      {id ? (
        <div className="modal-content">
          <button
            className="text-button muted"
            onClick={() => {
              pick(undefined)
              setDirect(false)
            }}
          >
            <ArrowLeft size={14} />
            更换会话
          </button>
          <Evidence id={id} pinned={direct} {...selection} />
        </div>
      ) : (
        <SelectSession pick={pick} close={close} />
      )}
    </Modal>
  )
}
