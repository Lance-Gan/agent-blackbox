import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ComparedKey } from '../design/Compare'
import { useQueries } from '@tanstack/react-query'
import { ArrowUpRight, Check, GitFork, History, SlidersHorizontal, Split, Minus } from 'lucide-react'
import { request } from '../api'
import { sourceUrl } from '../benchmarks/model'
import { pinQuery } from '../eventPin'
import { canSubmit } from '../format'
import { title, symbol } from '../runtime/model'
import { Callout, ErrorNote, Loading, useWorkspace } from '../ui'
import { atUrl, branchUrl, labError } from './model'
import type { DecisionPoint, DecisionSource } from '../../../sdk/typescript/src/benchmarks'
import type { BranchDetail } from '../../../sdk/typescript/src/simulation'
import './decisions.css'

type Turn = {
  points: (DecisionPoint | undefined)[]
  state: 'same' | 'different' | 'shorter' | 'context'
  sameContext: boolean
}

// Align committed proposals, not observations or attempts. Recovering a lease,
// retrying a read or stopping before a proposal must not shift subsequent turns.
function align(sources: DecisionSource[]): Turn[] {
  const total = Math.max(0, ...sources.map((s) => s.points.length))
  return Array.from({ length: total }, (_, i) => {
    const points = sources.map((source) => source.points[i])
    const complete = points.every(Boolean)
    const sameContext = complete && new Set(points.map((p) => p.context_hash)).size === 1
    const sameChoice = complete && new Set(points.map((p) => p.original)).size === 1
    return {
      points,
      sameContext,
      state: !complete ? 'shorter' : !sameChoice ? 'different' : sameContext ? 'same' : 'context',
    }
  })
}

const marks = {
  same: { name: '选择相同', Icon: Check },
  different: { name: '选择不同', Icon: Split },
  shorter: { name: '提议数量不同', Icon: Minus },
  context: { name: '选择相同，输入不同', Icon: SlidersHorizontal },
}

function Proposal({
  row,
  point,
  letter,
  models,
  tools,
}: {
  row: BranchDetail
  point?: DecisionPoint
  letter: string
  models: string[]
  tools: string[]
}) {
  const { me } = useWorkspace()
  const Icon = point ? symbol(point.original) : Minus
  const option = point?.options.find((o) => o.tool === point.original)
  return (
    <article className="dv-proposal">
      <div className="dv-row">
        <span className="dv-letter">{letter}</span>
        <ComparedKey value={row.model} values={models} />
        {point && (
          <a
            className="text-button"
            aria-label={'回放 ' + letter + ' 提议 #' + point.event.sequence}
            href={atUrl('session', row.id, point.event)}
          >
            <History size={14} /> #{point.event.sequence} <ArrowUpRight size={13} />
          </a>
        )}
      </div>
      <div className="dv-pick">
        <Icon size={16} />
        <div>
          <b>{point ? title(point.original) : '本轮无提议'}</b>
          {point && <ComparedKey value={point.original} values={tools} />}
        </div>
        {option && (
          <span>
            {option.effect === 'read' ? '读取' : '写入提议'} · {option.units} 单位
          </span>
        )}
      </div>
      {point ? (
        <>
          <dl>
            <div>
              <dt>已观察</dt>
              <dd>{point.observed.map(title).join(' → ') || '暂无'}</dd>
            </div>
            <div>
              <dt>候选</dt>
              <dd>
                {point.options.map((o, i) => (
                  <span key={o.tool}>
                    {i > 0 ? '、' : ''}
                    {title(o.tool)}
                    {o.blocked && <span title={labError(o.blocked)}>（受限）</span>}
                  </span>
                ))}
              </dd>
            </div>
          </dl>
          <div className="dv-row dv-foot">
            <code title={point.context_hash}>输入 {point.context_hash.slice(0, 12)}</code>
            {canSubmit(me.role) && (
              <a
                href={'#lab/decisions/new/' + row.id + pinQuery(point.event)}
                className="text-button"
                aria-label={'评估本轮选择 · 分支 ' + letter}
              >
                评估本轮选择 <ArrowUpRight size={13} />
              </a>
            )}
          </div>
        </>
      ) : (
        <>
          <p>{row.reason ? labError(row.reason) : '该分支没有更多已记录的工具提议。'}</p>
          <div className="dv-row dv-foot">
            <a className="text-button" href={branchUrl(row.id)}>
              查看分支报告 <ArrowUpRight size={13} />
            </a>
          </div>
        </>
      )}
    </article>
  )
}

function Rounds({ rows, sources }: { rows: BranchDetail[]; sources: DecisionSource[] }) {
  const turns = align(sources)
  const first = turns.findIndex((t) => t.state === 'different' || t.state === 'shorter')
  const [index, choose] = useState(Math.max(0, first))
  const selected = turns[index]
  const label = useId()
  const group = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const container = group.current
    const target = container?.querySelector('button[aria-pressed=true]')
    if (!container || !target) return
    const box = container.getBoundingClientRect()
    const bounds = target.getBoundingClientRect()
    if (bounds.right > box.right || bounds.left < box.left)
      container.scrollLeft += (bounds.right + bounds.left - box.right - box.left) / 2
  }, [index])
  if (!selected) return <Callout>这些分支没有记录工具提议，请查看下方的拦截或终止原因。</Callout>
  return (
    <section className="panel dv-panel" aria-label="逐轮工具选择">
      <div className="dv-top">
        <h2>
          <GitFork size={17} />
          工具选择
        </h2>
        {first < 0 ? (
          <span>各轮工具选择一致</span>
        ) : (
          <button className="text-button" onClick={() => choose(first)}>
            第 {first + 1} 轮 · {turns[first].state === 'shorter' ? '首次缺少提议' : '首次选择不同'}
          </button>
        )}
      </div>
      <div role="group" aria-label="选择提议轮次" className="dv-turns" ref={group}>
        {turns.map((t, i) => {
          const { Icon, name } = marks[t.state]
          return (
            <div key={i} className="dv-turn">
              <button
                className={t.state}
                onClick={() => choose(i)}
                aria-pressed={index === i}
                aria-describedby={label + i}
              >
                <span className="dv-round">
                  <Icon size={14} />第 {i + 1} 轮 <small>· {name}</small>
                </span>
              </button>
              <span className="dv-tracks" id={label + i}>
                {t.points.map((proposal, n) => (
                  <span key={rows[n].id} title={proposal?.original}>
                    <code>{'ABC'[n]}</code>
                    {proposal ? title(proposal.original) : '无提议'}
                  </span>
                ))}
              </span>
            </div>
          )
        })}
      </div>
      <p role="status" className="dv-note">
        第 {index + 1} 轮 ·{' '}
        {selected.state === 'shorter'
          ? '部分分支已结束。只比较有记录的提议，不将缺失的选择记为错误。'
          : selected.sameContext
            ? '本轮模型输入一致，包含目标、候选和此前的观察。'
            : '本轮模型输入不同。请核对候选和此前的观察，不能将差异仅归因于模型版本。'}
      </p>
      <div className="dv-pair">
        {rows.map((row, i) => (
          <Proposal
            row={row}
            key={row.id}
            point={selected.points[i]}
            letter={'ABC'[i]}
            models={rows.map((r) => r.model)}
            tools={selected.points.flatMap((p) => (p ? [p.original] : []))}
          />
        ))}
      </div>
    </section>
  )
}

export function Decisions({ rows }: { rows: BranchDetail[] }) {
  const items = useQueries({
    queries: rows.map((row) => {
      const path = sourceUrl(row.id)
      return {
        queryKey: [path],
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          request<DecisionSource>(path, 'GET', undefined, undefined, signal),
      }
    }),
  })
  const error = items.find((item) => item.error)
  if (error) return <ErrorNote error={error.error} retry={() => void error.refetch()} />
  if (!items.every((item) => item.data)) return <Loading text="正在核对已记录的工具提议" />
  const sources = items.map((i) => i.data!)
  if (sources.some((s, i) => s.id !== rows[i].id || s.points.some((p) => p.source !== s.id || !p.sandbox)))
    return <Callout tone="warn">无法将提议与所选沙箱分支对应，已停止逐轮比较。</Callout>
  return <Rounds rows={rows} sources={sources} key={sources.map((s) => s.id).join('/')} />
}
