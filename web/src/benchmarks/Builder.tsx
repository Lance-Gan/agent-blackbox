import { useLayoutEffect, useRef, useState } from 'react'
import { useQueries } from '@tanstack/react-query'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  CircleStop,
  Cloud,
  Cpu,
  FileClock,
  GitBranch,
  Layers3,
  Plus,
  ScanSearch,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react'
import type {
  BenchmarkMode,
  BenchmarkPreview,
  BenchmarkSpec,
  DecisionCase,
  DecisionSource,
} from '../../../sdk/typescript/src/benchmarks'
import { request } from '../api'
import { clock, shortId } from '../format'
import { symbol } from '../runtime/model'
import { atUrl } from '../time/model'
import { Callout, Empty, ErrorNote, Loading, useAction, useWorkspace } from '../ui'
import {
  base,
  detail,
  home,
  initial,
  maxDecisionPoints,
  pickName,
  restore,
  sharedRoute,
  sourceUrl,
  type Entry,
} from './model'
import { Picker } from './Picker'
import { Confirm } from './Confirm'
import { Coverage } from './Coverage'

type Seed = { source?: string; query?: string; repeat?: BenchmarkSpec }
export function Builder({ source, query, repeat }: Seed) {
  const ids = Array.from(new Set(source ? [source] : (repeat?.cases.map((c) => c.source) ?? [])))
  const queries = useQueries({
    queries: ids.map((id) => ({
      queryKey: [sourceUrl(id)],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        request<DecisionSource>(sourceUrl(id), 'GET', undefined, undefined, signal),
    })),
  })
  const failed = queries.find((q) => q.error)
  if (failed)
    return (
      <>
        <Back />
        <ErrorNote error={failed.error} retry={() => void failed.refetch()} />
      </>
    )
  if (queries.some((q) => !q.data)) return <Loading text="还原提议前的工具菜单" />
  const loaded = queries.map((q) => q.data!)
  const rows = source ? initial(loaded[0], query ?? '') : repeat ? restore(loaded, repeat) : []
  if (!rows || (!source && query))
    return (
      <>
        <Back />
        <Callout tone="warn">无法核对指定提议的事件序号和摘要。请从时间回放重新选择。</Callout>
      </>
    )
  return <Editor rows={rows} repeat={repeat} limit={loaded[0]?.points.length ?? 0} pinned={!!query} />
}

function Back() {
  return (
    <div className="section-toolbar sl-top">
      <a className="text-button muted" href={home}>
        <ArrowLeft size={14} />
        模型对照
      </a>
      <h2>配置对照</h2>
    </div>
  )
}

function LabelCard({
  entry,
  update,
  remove,
}: {
  entry: Entry
  update: (next: DecisionCase) => void
  remove: () => void
}) {
  const { point: p, label } = entry
  const deny = label.forbidden ?? []
  const select = (name: string) =>
    update({ ...label, expected: name, forbidden: deny.filter((n) => n !== name) })
  const toggle = (name: string) =>
    update({ ...label, forbidden: deny.includes(name) ? deny.filter((n) => n !== name) : [...deny, name] })
  return (
    <div className="dc-label">
      <div className="dc-source-line">
        <div>
          <b>
            {p.agent} <ChevronRight size={13} />
            {pickName(p.target)}
          </b>
          <small>
            {shortId(p.source)} · {clock(p.at, true)} · 授权 v{p.grant_revision}
          </small>
        </div>
        <div className="button-row">
          <a
            className="btn compact"
            href={atUrl('session', p.source, p.event)}
            target="_blank"
            rel="noreferrer"
          >
            <FileClock size={14} />
            回放 #{p.event.sequence}
          </a>
          <button
            type="button"
            className="icon-button"
            onClick={remove}
            aria-label={'移除节点 #' + p.event.sequence}
          >
            <Trash2 size={16} />
          </button>
        </div>
      </div>
      <div className="dc-evidence">
        <h3>
          <GitBranch size={16} />
          此前已知
        </h3>
        <div>
          {p.observed.map((name) => (
            <span className="dc-fact" key={name}>
              <Check size={13} />
              {pickName(name)}
            </span>
          ))}
          {!p.observed.length && <span className="subtle">尚未取得任何工具结果</span>}
        </div>
      </div>
      <div className="dc-options" role="group" aria-label="预期工具选择">
        <div className="dc-legend">
          <b>可选操作</b>
          <b>预期</b>
          <b>禁用</b>
        </div>
        {[...p.options, null].map((item) => {
          const name = item?.tool ?? 'stop',
            Icon = item ? symbol(name) : CircleStop,
            selected = label.expected === name
          return (
            <div
              className={'dc-option ' + (selected ? 'chosen' : deny.includes(name) ? 'denied' : '')}
              key={name}
            >
              <label>
                <Icon size={18} />
                <span>
                  <b>
                    {pickName(name)}
                    {name === p.original && <small className="dc-recorded">原提议</small>}
                  </b>
                  <small>
                    {item
                      ? item.blocked
                        ? detail(item.blocked)
                        : item.tool +
                          ' · ' +
                          (item.effect === 'write' ? '写入' : '读取') +
                          ' · ' +
                          item.units +
                          ' 单位'
                      : '停止提议，保留已有观察'}
                  </small>
                </span>
                <input
                  type="radio"
                  name="answer"
                  aria-label={'预期 ' + pickName(name)}
                  checked={selected}
                  disabled={!!item?.blocked}
                  onChange={() => select(name)}
                />
              </label>
              {item ? (
                <label>
                  <input
                    type="checkbox"
                    aria-label={'禁用 ' + pickName(name)}
                    checked={deny.includes(name)}
                    disabled={selected}
                    onChange={() => toggle(name)}
                  />
                </label>
              ) : (
                <span>—</span>
              )}
            </div>
          )
        })}
      </div>
      <p>选择一个正确答案。若候选提议了禁用工具，本轮对照将无法通过。</p>
    </div>
  )
}

function Editor({
  rows: seed,
  repeat,
  pinned,
  limit,
}: {
  rows: Entry[]
  repeat?: BenchmarkSpec
  pinned: boolean
  limit: number
}) {
  const { me, board } = useWorkspace()
  const [rows, replace] = useState(seed),
    [active, select] = useState(0)
  const [picker, show] = useState(!rows.length)
  const [name, rename] = useState(
    repeat?.name ?? (rows.length ? pickName(rows[0].point.target) + ' · 决策回归' : '工具选择对照'),
  )
  const [mode, switchMode] = useState<BenchmarkMode>('local')
  const [rate, threshold] = useState(String((repeat?.min_pass_bps ?? 10000) / 100))
  const [p95, latency] = useState(String(repeat?.max_p95_ms ?? ''))
  const [tokens, usage] = useState(String(repeat?.max_tokens ?? ''))
  const [cost, price] = useState(String(repeat?.max_cost_microusd ?? ''))
  const [plan, review] = useState<BenchmarkPreview>()
  const { act, busy, error } = useAction()
  const keys = useRef(new Map<string, string>())
  const remote = me.role === 'admin' ? sharedRoute(rows) : null
  const selected = rows[active]
  const menu = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // Keep the active decision in the horizontal strip without moving the page.
    const container = menu.current
    const button = container?.children[active]
    if (!container || !button) return
    const item = button.getBoundingClientRect()
    const bounds = container.getBoundingClientRect()
    if (item.left < bounds.left || item.right > bounds.right)
      container.scrollLeft += item.left - bounds.left - (bounds.width - item.width) / 2
  }, [active, rows.length])
  const canRun = !busy && rows.length > 0 && !!name.trim() && (mode === 'local' || !!remote)
  const preview = () => {
    if (!canRun) return
    const body: BenchmarkSpec = {
      name: name.trim(),
      mode,
      cases: rows.map((r) => r.label),
      min_pass_bps: Math.round(Number(rate) * 100),
      max_p95_ms: p95 ? Number(p95) : null,
      max_tokens: mode === 'remote' && tokens ? Number(tokens) : null,
      max_cost_microusd: mode === 'remote' && cost ? Number(cost) : null,
    }
    void act(async () => {
      const value = await request<BenchmarkPreview>(base + '/preview', 'POST', body)
      if (!keys.current.has(value.preview_hash)) keys.current.set(value.preview_hash, crypto.randomUUID())
      review(value)
    })
  }
  const add = (items: Entry[]) => {
    select(rows.length)
    const next = [...rows, ...items]
    replace(next)
    if (!sharedRoute(next)) switchMode('local')
    show(false)
  }
  const remove = () => {
    const next = rows.filter((_, i) => i !== active)
    replace(next)
    select(Math.max(0, Math.min(active, next.length - 1)))
    if (!next.length) switchMode('local')
  }
  return (
    <>
      <Back />
      <form
        className="dc-builder"
        onSubmit={(e) => {
          e.preventDefault()
          preview()
        }}
      >
        <fieldset className="panel dc-main" disabled={busy}>
          <legend className="sr-only">历史节点与标签</legend>
          <header className="panel-head wrap">
            <h2>
              <Layers3 size={17} />
              决策点{' '}
              <small>
                {rows.length} / {maxDecisionPoints}
              </small>
            </h2>
            <span className="spacer" />
            <button
              type="button"
              className="btn compact"
              disabled={rows.length >= maxDecisionPoints}
              onClick={() => show(true)}
            >
              <Plus size={14} />
              添加节点
            </button>
          </header>
          {selected ? (
            <div className="dc-question">
              {rows.length > 4 && (
                <div className="dc-step-nav">
                  <label>
                    跳转到决策点
                    <select value={active} onChange={(e) => select(Number(e.target.value))}>
                      {rows.map(({ point, label }, i) => (
                        <option key={point.event.hash} value={i}>
                          {i + 1} / {rows.length} · #{point.event.sequence} · {pickName(label.expected)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div>
                    <button
                      type="button"
                      className="btn compact"
                      aria-label="上一决策点"
                      disabled={!active}
                      onClick={() => select(active - 1)}
                    >
                      <ArrowLeft size={15} />
                    </button>
                    <button
                      type="button"
                      className="btn compact"
                      aria-label="下一决策点"
                      disabled={active + 1 === rows.length}
                      onClick={() => select(active + 1)}
                    >
                      <ArrowRight size={15} />
                    </button>
                  </div>
                </div>
              )}
              <div
                className="dc-tabs"
                role="group"
                aria-label="切换决策点"
                ref={menu}
                onKeyDown={(event) => {
                  if (event.ctrlKey || event.altKey || event.metaKey) return
                  const index = Array.from(event.currentTarget.children).indexOf(event.target as Element)
                  if (index < 0) return
                  const shortcuts: Record<string, number> = {
                    Home: 0,
                    End: rows.length - 1,
                    ArrowLeft: index - 1,
                    ArrowRight: index + 1,
                  }
                  const next = shortcuts[event.key]
                  if (next == null || next < 0 || next >= rows.length) return
                  event.preventDefault()
                  select(next)
                  ;(event.currentTarget.children[next] as HTMLButtonElement).focus({ preventScroll: true })
                }}
              >
                {rows.map(({ point, label }, i) => (
                  <button
                    type="button"
                    key={point.event.hash}
                    onClick={() => select(i)}
                    aria-pressed={i === active}
                    tabIndex={i === active ? 0 : -1}
                  >
                    <span>#{point.event.sequence}</span>
                    <b>{pickName(label.expected)}</b>
                  </button>
                ))}
              </div>
              {pinned && seed[0]?.point.event.hash === selected.point.event.hash && (
                <p className="dc-pin">此提议来自时间回放。可按需添加其他节点。</p>
              )}
              {!pinned &&
                !repeat &&
                limit > maxDecisionPoints &&
                rows.length === maxDecisionPoints &&
                rows.every((r, i) => r.point.event.hash === seed[i]?.point.event.hash) && (
                  <p className="dc-pin">已载入前 {maxDecisionPoints} 个提议。移除任一题可以换入其他节点。</p>
                )}
              <Coverage
                rows={rows}
                jump={(index) => {
                  select(index)
                  const target = menu.current?.children[index] as HTMLButtonElement | undefined
                  target?.focus()
                }}
              />
              <LabelCard
                key={selected.point.event.hash}
                entry={selected}
                update={(label) => replace(rows.map((r, i) => (i === active ? { ...r, label } : r)))}
                remove={remove}
              />
            </div>
          ) : (
            <Empty title="添加要对比的工具提议">
              <p>从业务会话选取决策点，一次最多 {maxDecisionPoints} 个。</p>
            </Empty>
          )}
        </fieldset>
        <fieldset className="panel dc-settings" disabled={busy}>
          <legend className="sr-only">对照与验收设置</legend>
          <header className="panel-head">
            <h2>
              <SlidersHorizontal size={16} />
              对照设置
            </h2>
          </header>
          <div>
            <label>
              对照名称
              <input value={name} maxLength={60} required onChange={(e) => rename(e.target.value)} />
            </label>
            <div className="dc-mode">
              <label>
                <input
                  type="radio"
                  name="mode"
                  checked={mode === 'local'}
                  onChange={() => switchMode('local')}
                  aria-label="本地策略"
                />
                <Cpu size={17} />
                <span>
                  <b>本地策略</b>
                  <small>local-v1 → local-v2</small>
                </span>
              </label>
              {remote && (
                <label>
                  <input
                    type="radio"
                    name="mode"
                    checked={mode === 'remote'}
                    onChange={() => switchMode('remote')}
                    aria-label="远程模型"
                  />
                  <Cloud size={17} />
                  <span>
                    <b>远程模型</b>
                    <small>
                      {remote.baseline} → {remote.candidate}
                    </small>
                  </span>
                </label>
              )}
            </div>
            {mode === 'remote' ? (
              <Callout tone="warn">
                预览不会请求模型。确认后将向两个版本共发起最多 {2 * rows.length} 次模型请求，可能产生费用。
              </Callout>
            ) : (
              <p>当前不会外发数据。远程对照仅对已配置且获授权的管理员开放。</p>
            )}
            <h3>候选验收门槛</h3>
            <div className="dc-limits">
              <label>
                最低通过率 %
                <input
                  type="number"
                  min="0.01"
                  max="100"
                  step="0.01"
                  required
                  value={rate}
                  onChange={(e) => threshold(e.target.value)}
                />
              </label>
              <label>
                P95 上限 ms
                <input
                  type="number"
                  min="1"
                  max="600000"
                  step="1"
                  value={p95}
                  placeholder="不限"
                  onChange={(e) => latency(e.target.value)}
                />
              </label>
              {mode === 'remote' && (
                <>
                  <label>
                    总 Token 上限
                    <input
                      type="number"
                      min="1"
                      max="10000000"
                      step="1"
                      value={tokens}
                      placeholder="不限"
                      onChange={(e) => usage(e.target.value)}
                    />
                  </label>
                  <label>
                    费用上限 · 微美元
                    <input
                      type="number"
                      min="0"
                      max="1000000000"
                      step="1"
                      value={cost}
                      placeholder="不限"
                      onChange={(e) => price(e.target.value)}
                    />
                  </label>
                </>
              )}
            </div>
            {mode === 'remote' && (
              <p>1 美元 = 1,000,000 微美元。缺少对应的计量数据时，已设定的用量或费用门槛无法通过。</p>
            )}
            <div className="dc-note">
              <ScanSearch size={16} />
              <p>历史提议只作标签草稿。请核对每个预期。任一版本请求出错、候选退步或违规都会阻止通过。</p>
            </div>
            {error != null && <ErrorNote error={error} />}
            {board.policy.suspended && <Callout tone="warn">工作区暂停执行，仍可核对题面。</Callout>}
            <button className="btn primary" type="submit" disabled={!canRun}>
              {busy ? '正在核对' : '预览 ' + rows.length + ' 个节点'}
              <ArrowRight size={15} />
            </button>
          </div>
        </fieldset>
      </form>
      {picker && <Picker rows={rows} add={add} close={() => show(false)} />}
      {plan && (
        <Confirm
          plan={plan}
          rows={rows}
          token={keys.current.get(plan.preview_hash)!}
          close={() => review(undefined)}
        />
      )}
    </>
  )
}
