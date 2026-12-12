import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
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
import { message } from './api'
import { statuses, tones } from './format'
import type { Status, Me, Observation, Overview } from './types'
import mark from './mark.svg'

export type Workspace = {
  me: Me
  board: Overview
  notify: (text: string, error?: boolean) => void
  select: (runId: string) => void
  create: () => void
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
      {statuses[status]}
    </span>
  )
}
export function Logo() {
  return (
    <a className="brand" href="#overview" aria-label="Blackbox 运行总览">
      <img width="34" height="34" src={mark} alt="" />
      <span>Blackbox</span>
    </a>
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
  size?: 'normal' | 'wide' | 'search' | 'fullscreen'
  subtitle?: string
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const node = dialog.current!
    const before = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    node.showModal()
    return () => {
      node.close()
      document.body.style.overflow = before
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
      className={'modal ' + size}
      aria-labelledby={id}
      onClick={outside}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <header className="modal-head">
        <div>
          <h2 id={id}>{title}</h2>
          {subtitle && <small>{subtitle}</small>}
        </div>
        <button type="button" className="icon-button" aria-label="关闭对话框" onClick={onClose}>
          <X size={19} />
        </button>
      </header>
      {children}
    </dialog>
  )
}
export function Loading({ text = '正在读取数据' }: { text?: string }) {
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
export function ErrorNote({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <div className="alert danger" role="alert">
      <TriangleAlert size={17} />
      <span>{message(error)}</span>
      {retry && (
        <button className="text-button" onClick={retry}>
          <RefreshCw size={14} />
          重试
        </button>
      )}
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
export function CopyButton({ value, label = '复制' }: { value: string; label?: string }) {
  const [copied, set] = useState(false)
  function copy() {
    void navigator.clipboard
      .writeText(value)
      .then(() => {
        set(true)
        window.setTimeout(() => set(false), 1600)
      })
      .catch(() => set(false))
  }
  return (
    <button
      type="button"
      className="icon-button tiny"
      aria-label={copied ? '已复制' : label}
      title={copied ? '已复制' : label}
      onClick={copy}
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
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
      <pre>{json}</pre>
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
      <span>第 {Math.floor(offset / size) + 1} 页</span>
      <button
        className="btn compact"
        disabled={offset === 0}
        onClick={() => onPage(Math.max(0, offset - size))}
      >
        <ChevronLeft size={15} />
        上一页
      </button>
      <button className="btn compact" disabled={!hasNext} onClick={() => onPage(offset + size)}>
        下一页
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
