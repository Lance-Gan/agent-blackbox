import { phrase, byLocale, tr } from './i18n'
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
  type MouseEvent,
} from 'react'
import {
  Check,
  ChevronRight,
  Copy,
  LoaderCircle,
  RefreshCw,
  ShieldAlert,
  X,
  Inbox,
  TriangleAlert,
  Box,
  ChevronLeft,
} from 'lucide-react'
import { ApiError, message } from './api'
import { clock as localTime } from './format'
import { statuses, tones } from './format'
import type { Status, Me, Observation, Overview } from './types'
import mark from './mark.svg'
import darkMark from './mark-dark.svg'

export type Workspace = {
  me: Me
  board: Overview
  notify: (text: string, error?: boolean) => void
  select: (runId: string) => void
  create: () => void
  launch: (agent?: string, tool?: string) => void
  review: (id: string) => void
  replay: (id: string, point: Observation) => void
}
export const Context = createContext<Workspace | null>(null)
export function useWorkspace() {
  const context = useContext(Context)
  if (!context) throw Error('Missing workspace')
  return context
}
export function StatusPill({ status }: { status: Status }) {
  return (
    <span className={'badge ' + tones[status]}>
      <span className="badge-dot" />
      {statuses()[status]}
    </span>
  )
}
export function Logo({ onSelect }: { onSelect?: () => void }) {
  return (
    <a className="brand" onClick={onSelect} href="#overview" aria-label={tr('Blackbox overview')}>
      <img width="34" height="34" className="brand-light" src={mark} alt="" />
      <img width="34" height="34" className="brand-dark" src={darkMark} alt="" />
      <span>Blackbox</span>
    </a>
  )
}
type TriggerProps = Omit<
  ComponentPropsWithoutRef<'button'>,
  'type' | 'tabIndex' | 'aria-haspopup' | 'onClick'
> & {
  open: () => void
}

export function DialogTrigger({ open, children, ...props }: TriggerProps) {
  return (
    <button
      {...props}
      type="button"
      tabIndex={0}
      aria-haspopup="dialog"
      onClick={(event) => {
        // Native dialog.close() restores its opener only if it actually had focus.
        // A mouse click in WebKit leaves the previous control focused.
        event.currentTarget.focus({ preventScroll: true })
        open()
      }}
    >
      {children}
    </button>
  )
}

export function DialogSurface({
  children,
  onClose,
  className,
  id,
  label,
}: {
  children: ReactNode
  onClose: () => void
  className: string
  id?: string
  label?: string
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    node.querySelector<HTMLElement>('[data-focus-on-open]')?.focus({ preventScroll: true })
    return () => {
      node.close()
    }
  }, [])
  function outside(e: MouseEvent<HTMLDialogElement>) {
    if (e.target === dialog.current) {
      const rect = dialog.current!.getBoundingClientRect()
      if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)
        onClose()
    }
  }
  return (
    <dialog
      ref={dialog}
      className={className}
      aria-label={label}
      aria-labelledby={id}
      onClick={outside}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      {children}
    </dialog>
  )
}
export function Modal({
  title,
  children,
  onClose,
  size = 'normal',
  subtitle,
}: {
  title: string
  children: ReactNode
  onClose: () => void
  size?: 'normal' | 'wide' | 'search' | 'fullscreen' | 'inspector'
  subtitle?: string
}) {
  const id = useId()
  return (
    <DialogSurface
      id={id}
      className={'modal ' + (size === 'inspector' ? 'evidence-sheet' : size)}
      onClose={onClose}
    >
      <header className="modal-head">
        <div>
          <h2 id={id}>{title}</h2>
          {subtitle && <small>{subtitle}</small>}
        </div>
        <button type="button" className="icon-button" aria-label={tr('Close dialog')} onClick={onClose}>
          <X size={19} />
        </button>
      </header>
      {children}
    </DialogSurface>
  )
}
export function Loading({ text = tr('Loading data') }: { text?: string }) {
  return (
    <div className="empty" role="status">
      <LoaderCircle size={22} className="spin" />
      {text}
    </div>
  )
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Inbox size={30} />
      <strong>{title}</strong>
      {children}
    </div>
  )
}
function RetryAction({ until, retry }: { until?: number; retry?: () => void }) {
  const [now, update] = useState(Date.now)
  useEffect(() => {
    if (!until || until <= now) return
    const timer = setTimeout(() => update(Date.now()), Math.min(86400000, Math.max(0, until - Date.now())))
    return () => clearTimeout(timer)
  }, [now, until])
  const waiting = !!until && until > now
  return (
    <>
      {waiting && (
        <span>
          {tr('Retry at ')}
          <time dateTime={new Date(until).toISOString()}>{localTime(until, true)}</time>
        </span>
      )}
      {retry && (
        <button type="button" disabled={waiting} className="text-button" onClick={retry}>
          <RefreshCw size={14} />
          {tr('Retry')}
        </button>
      )}
    </>
  )
}

export function ErrorNote({
  error,
  retry,
  previous,
}: {
  error: unknown
  retry?: () => void
  previous?: number
}) {
  const limited = error instanceof ApiError && error.status === 429
  return (
    <div className={'alert error-note ' + (limited || previous ? 'warn' : 'danger')} role="alert">
      <TriangleAlert size={17} />
      <span>
        {limited && <code>HTTP 429 · </code>}
        {error instanceof TypeError && /fetch|network|load failed/i.test(error.message)
          ? tr('Cannot reach the service. Check your connection and try again.')
          : message(error)}
        {previous && (
          <span className="last-reading">
            {tr('Refresh failed. Showing the last results from ')}
            {localTime(previous, true)}
            {tr('. ')}
          </span>
        )}
      </span>
      <RetryAction until={limited ? error.retryAt : undefined} retry={retry} />
    </div>
  )
}
export function Callout({
  tone = 'soft',
  children,
}: {
  tone?: 'soft' | 'warn' | 'success' | 'danger'
  children: ReactNode
}) {
  return (
    <div className={'alert ' + tone}>
      {tone === 'warn' || tone === 'danger' ? (
        <ShieldAlert size={17} />
      ) : tone === 'success' ? (
        <Check size={17} />
      ) : (
        <Box size={17} />
      )}
      <div>{children}</div>
    </div>
  )
}
export function CopyButton({ value, label = tr('Copy') }: { value: string; label?: string }) {
  const workspace = useContext(Context)
  const [state, set] = useState<'ready' | 'copied' | 'denied'>('ready')
  useEffect(() => set('ready'), [value])
  useEffect(() => {
    if (state === 'ready') return
    const timer = window.setTimeout(() => set('ready'), state === 'copied' ? 1600 : 3200)
    return () => window.clearTimeout(timer)
  }, [state])
  const blocked = tr('Clipboard unavailable. Select and copy the text manually.')
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      set('copied')
    } catch {
      set('denied')
      workspace?.notify(blocked, true)
    }
  }
  const hint = state === 'copied' ? tr('Copied') : state === 'denied' ? blocked : label
  return (
    <button type="button" className="icon-button tiny" aria-label={hint} title={hint} onClick={copy}>
      {state === 'copied' ? (
        <Check size={14} />
      ) : state === 'denied' ? (
        <TriangleAlert size={14} />
      ) : (
        <Copy size={14} />
      )}
    </button>
  )
}
export function Json({ value, label }: { value: unknown; label?: string }) {
  const json = JSON.stringify(value ?? null, null, 2)
  return (
    <section className="json">
      <header>
        <span>{label ?? 'JSON'}</span>
        <CopyButton value={json} />
      </header>
      <pre tabIndex={0} role="region" aria-label={(label ?? 'JSON') + tr(' content')}>
        {json}
      </pre>
    </section>
  )
}
export function Fields({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="fields">
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}
export function Pager({
  offset,
  size,
  count,
  onPage,
  hasNext = count >= size,
}: {
  offset: number
  size: number
  count: number
  onPage: (offset: number) => void
  hasNext?: boolean
}) {
  if (offset === 0 && !hasNext) return null
  return (
    <div className="pager">
      <span>{phrase('Page {0}', Math.floor(offset / size) + 1)}</span>
      <button
        className="btn compact"
        disabled={offset === 0}
        onClick={() => onPage(Math.max(0, offset - size))}
      >
        <ChevronLeft size={15} />
        {tr('Previous page')}
      </button>
      <button className="btn compact" disabled={!hasNext} onClick={() => onPage(offset + size)}>
        {tr('Next page')}
        <ChevronRight size={15} />
      </button>
    </div>
  )
}
export function exportJson(name: string, value: unknown) {
  const link = document.createElement('a')
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }))
  link.download = name + '.json'
  link.href = url
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1500)
}
export function useAction() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null)
  const mutex = useRef(false)
  async function act(callback: () => Promise<void>) {
    if (mutex.current) return
    mutex.current = true
    setBusy(true)
    setError(null)
    try {
      await callback()
    } catch (err) {
      setError(err)
    } finally {
      mutex.current = false
      setBusy(false)
    }
  }
  return { busy, error, act }
}

const reviewLabels = byLocale<Record<string, string>>(() => ({
  pending: tr('Pending review'),
  approved: tr('Approved'),
  rejected: tr('Rejected'),
  expired: tr('Expired'),
  invalidated: tr('Invalidated'),
  cancelled: tr('Cancelled'),
}))

export function ApprovalState({ state }: { state: string }) {
  const tone =
    state === 'pending' ? 'amber' : state === 'approved' ? 'green' : state === 'rejected' ? 'red' : 'gray'
  return <span className={'badge ' + tone}>{reviewLabels()[state] ?? state}</span>
}
