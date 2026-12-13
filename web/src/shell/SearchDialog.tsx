import { counted, tr } from '../i18n'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Activity, ArrowUpRight, Cpu, Search } from 'lucide-react'
import { useRunSearch } from '../api'
import { runTitle, shortId } from '../format'
import { SessionBadge } from '../runtime/Inbox'
import { title } from '../runtime/model'
import { useSessionSearch } from '../time/search'
import { ErrorNote, Modal, StatusPill } from '../ui'
import { navigation } from './Navigation'

type Result = {
  id: string
  name: string
  detail: string
  icon: ReactNode
  badge: ReactNode
}

function Results({ close, pages }: { close: () => void; pages: boolean }) {
  const [value, set] = useState('')
  const [focus, setFocus] = useState(0)
  const [enter, setEnter] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  // Page terms are matched locally and never become run or session queries.
  const query = pages ? '' : value
  const list = useRunSearch(query, 12)
  const agents = useSessionSearch(query, 12)
  const all = [...(list.data?.items ?? []), ...(agents.data?.items ?? [])]
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, 12)
  const rows: Result[] = pages
    ? navigation()
        .filter(({ name, id, group }) =>
          (name + ' ' + id + ' ' + group).toLowerCase().includes(value.trim().toLowerCase()),
        )
        .map(({ id, name, group, icon: Icon }) => ({
          id,
          name,
          detail: group,
          icon: <Icon size={17} />,
          badge: <ArrowUpRight size={15} />,
        }))
    : all.map((run) => ({
        id: ('intent' in run ? 'runs/' : 'agents/') + run.id,
        name:
          (run.sandbox ? tr('Sandbox · ') : '') +
          ('intent' in run ? runTitle(run) : title(run.target) + ' · ' + run.agent),
        detail: shortId(run.id),
        icon: 'intent' in run ? <Activity size={17} /> : <Cpu size={17} />,
        badge: 'intent' in run ? <StatusPill status={run.status} /> : <SessionBadge status={run.status} />,
      }))
  const loading = !pages && (list.isPending || agents.isPending)
  const failed = !pages && (list.error || agents.error)
  const selected = rows[focus]?.id

  useEffect(() => {
    field.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    panel.current?.querySelector('.focused')?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  useEffect(() => {
    if (!enter || loading) return
    setEnter(false)
    if (selected && !failed) {
      location.hash = selected
      close()
    }
  }, [enter, selected, loading, failed, close])
  return (
    <>
      <div className="search-field big">
        <Search size={18} />
        <input
          data-focus-on-open
          ref={field}
          maxLength={128}
          aria-label={pages ? tr('Find workspace pages') : tr('Quick run search')}
          placeholder={pages ? tr('Search pages or groups') : tr('Search by task, order, agent or run ID')}
          value={value}
          onChange={(e) => {
            set(e.target.value)
            setEnter(false)
            setFocus(0)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              setFocus(Math.max(0, Math.min(rows.length - 1, focus + (e.key === 'ArrowDown' ? 1 : -1))))
            }
            if (e.key === 'Enter') {
              e.preventDefault()
              setEnter(true)
            }
          }}
        />
      </div>
      <div className="search-hits" ref={panel}>
        <small role="status">
          {pages
            ? tr('Workspace pages')
            : loading
              ? tr('Searching…')
              : value.trim()
                ? tr('Matches across all runs')
                : tr('Recent runs')}
          {!pages &&
            (list.data?.next_cursor || agents.data?.next_cursor || rows.length >= 12) &&
            tr(' · Latest 12 results')}
          {!loading && selected && (
            <span className="sr-only">
              {tr(', selected ')}
              {rows[focus].name}
              {tr(', item ')}
              {focus + 1}
              {tr(' of ')}
              {counted(rows.length, ' items')}
            </span>
          )}
        </small>
        {!pages && list.error && <ErrorNote error={list.error} retry={() => void list.refetch()} />}
        {!pages && agents.error && <ErrorNote error={agents.error} retry={() => void agents.refetch()} />}
        {!loading &&
          rows.map(({ id, name, detail, icon, badge }, i) => (
            <a key={id} href={'#' + id} onClick={close} className={focus === i ? 'focused' : ''}>
              {icon}
              <span>
                {name}
                <small>{detail}</small>
              </span>
              {badge}
            </a>
          ))}
        {!loading && !failed && !rows.length && (
          <p>{pages ? tr('No matching pages') : tr('No matching runs')}</p>
        )}
      </div>
    </>
  )
}

export function SearchDialog({ close }: { close: () => void }) {
  const [pages, setPages] = useState(false)
  return (
    <Modal title={tr('Quick search')} size="search" onClose={close}>
      <div className="quick-scope">
        <div className="segmented" role="group" aria-label={tr('Search scope')}>
          <button onClick={() => setPages(false)} aria-pressed={!pages}>
            {tr('Runs & sessions')}
          </button>
          <button onClick={() => setPages(true)} aria-pressed={pages}>
            {tr('Pages')}
          </button>
        </div>
      </div>
      <Results key={String(pages)} pages={pages} close={close} />
      <footer className="quick-keys">
        <kbd>↑</kbd>
        <kbd>↓</kbd>
        {tr('Select ')}
        <kbd>Enter</kbd>
        {tr('Open ')}
        <span className="spacer" />
        <kbd>Esc</kbd>
        {tr('Close')}
      </footer>
    </Modal>
  )
}
