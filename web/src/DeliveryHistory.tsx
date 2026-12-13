import { byLocale, tr } from './i18n'
import { useState } from 'react'
import { RefreshCw, Webhook } from 'lucide-react'
import { useApi, refresh, request } from './api'
import { clock, shortId } from './format'
import { CopyButton, Empty, ErrorNote, Loading, Pager, useAction, useWorkspace } from './ui'
import type { Delivery } from './types'

const states = byLocale<Record<Delivery['state'], string>>(() => ({
  dead: tr('Delivery failed'),
  pending: tr('Awaiting delivery'),
  sending: tr('Delivering'),
  delivered: tr('Delivered'),
}))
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
      notify(tr('Requeued with the original delivery ID.'))
      void refresh()
    })
  }
  return (
    <section className="panel" aria-label={tr('Webhook deliveries')}>
      <header className="panel-head wrap">
        <h2>
          <Webhook size={17} />
          {tr('Webhook deliveries')}
        </h2>
        <span className="spacer" />
        <select
          aria-label={tr('Delivery status')}
          className="compact-select"
          value={state}
          onChange={(e) => {
            setState(e.target.value)
            setCursors([])
          }}
        >
          <option value="">{tr('Any status')}</option>
          {Object.entries(states()).map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <button
          className="icon-button"
          aria-label={tr('Refresh deliveries')}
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
        <Empty title={state ? tr('No matching deliveries') : tr('No deliveries yet')} />
      ) : (
        <div className="scroll-table">
          <table>
            <thead>
              <tr>
                <th>{tr('Event')}</th>
                <th>{tr('Delivery ID')}</th>
                <th>{tr('Status')}</th>
                <th>{tr('Attempts')}</th>
                <th>{tr('Error')}</th>
                <th>{tr('Action')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td>#{item.sequence}</td>
                  <td>
                    <div className="key-subject">
                      <code title={item.id}>{shortId(item.id)}</code>
                      <CopyButton value={item.id} label={tr('Copy delivery ID')} />
                    </div>
                  </td>
                  <td>
                    <span className={'badge ' + colors[item.state]}>{states()[item.state]}</span>
                    {item.state === 'pending' && (
                      <small className="table-detail">
                        {tr('Scheduled for ')}
                        {clock(item.due_at, true)}
                      </small>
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
                        {tr('Redeliver')}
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
