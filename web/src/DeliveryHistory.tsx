import { useState } from 'react'
import { RefreshCw, Webhook } from 'lucide-react'
import { useApi, refresh, request } from './api'
import { clock, shortId } from './format'
import { CopyButton, Empty, ErrorNote, Loading, Pager, useAction, useWorkspace } from './ui'
import type { Delivery } from './types'

const states: Record<Delivery['state'], string> = {
  dead: '投递失败',
  pending: '等待投递',
  sending: '投递中',
  delivered: '已送达',
}
const colors = { dead: 'red', pending: 'amber', sending: 'violet', delivered: 'green' }
const PAGE = 10

export function DeliveryHistory() {
  const { notify } = useWorkspace()
  const { act, error, busy } = useAction()
  const [state, setState] = useState('')
  const [cursors, setCursors] = useState<number[]>([])
  const before = cursors.at(-1)
  const query = new URLSearchParams({ limit: String(PAGE + 1) })
  if (state) query.set('state', state)
  if (before) query.set('before', String(before))
  const page = useApi<Delivery[]>('/v1/deliveries?' + query, true, 10000)
  const items = page.data?.slice(0, PAGE) ?? []
  function changePage(offset: number) {
    if (offset < cursors.length * PAGE) setCursors(cursors.slice(0, -1))
    else if (items.length === PAGE) setCursors([...cursors, items[PAGE - 1].sequence])
  }
  function retry(id: string) {
    void act(async () => {
      await request('/v1/deliveries/' + id + '/retry', 'POST')
      notify('已使用原投递 ID 重新入队。')
      void refresh()
    })
  }
  return (
    <section className="panel" aria-label="Webhook 投递">
      <header className="panel-head wrap">
        <h2>
          <Webhook size={17} />
          Webhook 投递
        </h2>
        <span className="spacer" />
        <select
          aria-label="投递状态"
          className="compact-select"
          value={state}
          onChange={(e) => {
            setState(e.target.value)
            setCursors([])
          }}
        >
          <option value="">全部状态</option>
          {Object.entries(states).map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <button
          className="icon-button"
          aria-label="刷新投递记录"
          disabled={page.isFetching}
          onClick={() => void page.refetch()}
        >
          <RefreshCw size={16} className={page.isFetching ? 'spin' : ''} />
        </button>
      </header>
      {error != null && <ErrorNote error={error} />}
      {page.error ? (
        <ErrorNote error={page.error} retry={() => void page.refetch()} />
      ) : page.isPending ? (
        <Loading />
      ) : !items.length ? (
        <Empty title={state ? '没有符合条件的投递' : '暂无投递记录'} />
      ) : (
        <div className="scroll-table">
          <table>
            <thead>
              <tr>
                <th>事件</th>
                <th>投递 ID</th>
                <th>状态</th>
                <th>尝试次数</th>
                <th>错误</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td>#{item.sequence}</td>
                  <td>
                    <div className="key-subject">
                      <code title={item.id}>{shortId(item.id)}</code>
                      <CopyButton value={item.id} label="复制投递 ID" />
                    </div>
                  </td>
                  <td>
                    <span className={'badge ' + colors[item.state]}>{states[item.state]}</span>
                    {item.state === 'pending' && (
                      <small className="table-detail">计划于 {clock(item.due_at, true)}</small>
                    )}
                  </td>
                  <td>{item.attempts}</td>
                  <td>
                    <code>{item.error ?? '—'}</code>
                  </td>
                  <td>
                    {item.state === 'dead' ? (
                      <button className="text-button" disabled={busy} onClick={() => retry(item.id)}>
                        <RefreshCw size={14} />
                        重新投递
                      </button>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager
        size={PAGE}
        offset={cursors.length * PAGE}
        count={items.length}
        hasNext={(page.data?.length ?? 0) > PAGE}
        onPage={changePage}
      />
    </section>
  )
}
