import { counted, tr } from '../i18n'
import { CheckCircle2, ChevronDown, ListChecks, TriangleAlert } from 'lucide-react'
import { pickName, type Entry } from './model'

export function coverage(rows: Entry[]) {
  const scope = rows[0]?.scope
  if (!scope) return null
  const distinct = new Set(rows.map(({ point }) => point.context_hash)).size
  if (rows.some((r) => r.scope?.fingerprint !== scope.fingerprint))
    return { kind: 'mixed' as const, distinct }
  const tools = scope.tools.map((name) => {
    const indices = rows.flatMap(({ label }, i) => (label.expected === name ? [i] : []))
    const offered = rows.findIndex(({ point }) => point.options.some((o) => o.tool === name && !o.blocked))
    return { name, indices, offered }
  })
  return { kind: 'single' as const, distinct, tools, missing: tools.filter((t) => !t.indices.length) }
}

export function Coverage({ rows, jump }: { rows: Entry[]; jump?: (index: number) => void }) {
  const stats = coverage(rows)
  if (!stats) return null
  if (stats.kind === 'mixed')
    return (
      <div className="dc-coverage caution">
        <div className="dc-cov-summary">
          <TriangleAlert size={15} />
          <b>{tr('Samples span multiple tool scopes')}</b>
        </div>
        <p>
          {tr(
            'Performance comparisons are available. For release, group samples by agent, grant version, target and additional observations.',
          )}
        </p>
      </div>
    )
  const { tools, missing, distinct } = stats
  const firstGap = missing[0]
  return (
    <details className={'dc-coverage' + (firstGap ? ' caution' : '')}>
      <summary className="dc-cov-summary">
        <ListChecks size={16} />
        <b>
          {tr('Expected tool coverage ')}
          {tools.length - missing.length} / {tools.length}
        </b>
        <span>
          {firstGap
            ? tr('Missing ') +
              pickName(firstGap.name) +
              (missing.length > 1 ? tr(' among ') + counted(missing.length, ' items') : '')
            : distinct + tr(' distinct inputs')}
        </span>
        <ChevronDown size={14} className="dc-chevron" />
      </summary>
      <div className="dc-cov-body">
        <p>
          {firstGap
            ? tr(
                'Each tool must be the correct answer at least once for release. Change expectations or add historical proposals.',
              )
            : tr(
                'All tools appear as expected choices. The candidate must still pass every sample. Release checks verify grants and costs separately.',
              )}
        </p>
        {jump && (
          <ul>
            {tools.map(({ name, indices, offered }) => {
              const index = indices[0] ?? offered
              const question = rows[index]
              return (
                <li key={name}>
                  {indices.length ? <CheckCircle2 size={15} /> : <TriangleAlert size={15} />}
                  <div>
                    <b>{pickName(name)}</b>
                    <small>
                      {indices.length ? tr('Expected ') + counted(indices.length, ' times') : tr('Uncovered')}
                    </small>
                  </div>
                  {question ? (
                    <button className="text-button" type="button" onClick={() => jump(index)}>
                      {indices.length ? tr('Check') : tr('Available')} #{question.point.event.sequence}
                    </button>
                  ) : (
                    <span>{tr('Add samples')}</span>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        {!jump && missing.length > 0 && <p>{missing.map((t) => pickName(t.name)).join(tr(', '))}</p>}
      </div>
    </details>
  )
}
