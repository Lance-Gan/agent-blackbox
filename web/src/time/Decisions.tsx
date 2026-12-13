import { counted, phrase, byLocale, tr } from '../i18n'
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

const marks = byLocale(() => ({
  same: { name: tr('Same choice'), Icon: Check },
  different: { name: tr('Different choices'), Icon: Split },
  shorter: { name: tr('Different proposal count'), Icon: Minus },
  context: { name: tr('Same choice, different inputs'), Icon: SlidersHorizontal },
}))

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
            aria-label={tr('Replay ') + letter + tr(' proposal #') + point.event.sequence}
            href={atUrl('session', row.id, point.event)}
          >
            <History size={14} /> #{point.event.sequence} <ArrowUpRight size={13} />
          </a>
        )}
      </div>
      <div className="dv-pick">
        <Icon size={16} />
        <div>
          <b>{point ? title(point.original) : tr('No proposal this turn')}</b>
          {point && <ComparedKey value={point.original} values={tools} />}
        </div>
        {option && (
          <span>
            {option.effect === 'read' ? tr('Read') : tr('Write proposal')} · {counted(option.units, ' units')}
          </span>
        )}
      </div>
      {point ? (
        <>
          <dl>
            <div>
              <dt>{tr('Observed')}</dt>
              <dd>{point.observed.map(title).join(' → ') || tr('Not available')}</dd>
            </div>
            <div>
              <dt>{tr('Candidate')}</dt>
              <dd>
                {point.options.map((o, i) => (
                  <span key={o.tool}>
                    {i > 0 ? tr(', ') : ''}
                    {title(o.tool)}
                    {o.blocked && <span title={labError(o.blocked)}>{tr(' (restricted)')}</span>}
                  </span>
                ))}
              </dd>
            </div>
          </dl>
          <div className="dv-row dv-foot">
            <code title={point.context_hash}>
              {tr('Input ')}
              {point.context_hash.slice(0, 12)}
            </code>
            {canSubmit(me.role) && (
              <a
                href={'#lab/decisions/new/' + row.id + pinQuery(point.event)}
                className="text-button"
                aria-label={tr('Evaluate this choice · Branch ') + letter}
              >
                {tr('Evaluate this choice ')}
                <ArrowUpRight size={13} />
              </a>
            )}
          </div>
        </>
      ) : (
        <>
          <p>{row.reason ? labError(row.reason) : tr('No more recorded proposals for this branch.')}</p>
          <div className="dv-row dv-foot">
            <a className="text-button" href={branchUrl(row.id)}>
              {tr('Open branch report ')}
              <ArrowUpRight size={13} />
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
  if (!selected)
    return <Callout>{tr('No proposals were recorded. Check the stop or block reason below.')}</Callout>
  return (
    <section className="panel dv-panel" aria-label={tr('Tool choices by turn')}>
      <div className="dv-top">
        <h2>
          <GitFork size={17} />
          {tr('Tool decisions')}
        </h2>
        {first < 0 ? (
          <span>{tr('All choices match')}</span>
        ) : (
          <button className="text-button" onClick={() => choose(first)}>
            {phrase('Turn {0}', first + 1)} ·{' '}
            {turns[first].state === 'shorter' ? tr('First missing proposal') : tr('First divergence')}
          </button>
        )}
      </div>
      <div role="group" aria-label={tr('Select proposal turn')} className="dv-turns" ref={group}>
        {turns.map((t, i) => {
          const { Icon, name } = marks()[t.state]
          return (
            <div key={i} className="dv-turn">
              <button
                className={t.state}
                onClick={() => choose(i)}
                aria-pressed={index === i}
                aria-describedby={label + i}
              >
                <span className="dv-round">
                  <Icon size={14} />
                  {phrase('Turn {0}', i + 1)} <small>· {name}</small>
                </span>
              </button>
              <span className="dv-tracks" id={label + i}>
                {t.points.map((proposal, n) => (
                  <span key={rows[n].id} title={proposal?.original}>
                    <code>{'ABC'[n]}</code>
                    {proposal ? title(proposal.original) : tr('No proposal')}
                  </span>
                ))}
              </span>
            </div>
          )
        })}
      </div>
      <p role="status" className="dv-note">
        {phrase('Turn {0}', index + 1)}{' '}
        {selected.state === 'shorter'
          ? tr(
              'Some branches ended earlier. Only recorded proposals are compared. Missing choices do not count as errors.',
            )
          : selected.sameContext
            ? tr('Both models saw the same target, choices and observations for this turn.')
            : tr(
                'Inputs differ. Check the options and prior observations before attributing this change to a model version.',
              )}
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
  if (!items.every((item) => item.data)) return <Loading text={tr('Checking recorded tool proposals')} />
  const sources = items.map((i) => i.data!)
  if (sources.some((s, i) => s.id !== rows[i].id || s.points.some((p) => p.source !== s.id || !p.sandbox)))
    return (
      <Callout tone="warn">
        {tr('Comparison stopped because the proposals do not match the selected sandbox branches.')}
      </Callout>
    )
  return <Rounds rows={rows} sources={sources} key={sources.map((s) => s.id).join('/')} />
}
