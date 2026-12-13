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
          <b>所选题目跨越多个工具范围</b>
        </div>
        <p>可以比较模型表现。若要申请发布，请分别按 Agent、授权版本、目标和附加观察组织题目。</p>
      </div>
    )
  const { tools, missing, distinct } = stats
  const firstGap = missing[0]
  return (
    <details className={'dc-coverage' + (firstGap ? ' caution' : '')}>
      <summary className="dc-cov-summary">
        <ListChecks size={16} />
        <b>
          预期工具覆盖 {tools.length - missing.length} / {tools.length}
        </b>
        <span>
          {firstGap
            ? '缺少 ' + pickName(firstGap.name) + (missing.length > 1 ? ' 等 ' + missing.length + ' 项' : '')
            : distinct + ' 个不同输入'}
        </span>
        <ChevronDown size={14} className="dc-chevron" />
      </summary>
      <div className="dc-cov-body">
        <p>
          {firstGap
            ? '发布检查需要每个工具至少成为一次正确答案。可修改预期，或添加对应的历史提议。'
            : '所有工具都已设为预期选择。候选仍须逐题答对，发布时另行核验授权与费用。'}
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
                    <small>{indices.length ? '预期 ' + indices.length + ' 次' : '尚未覆盖'}</small>
                  </div>
                  {question ? (
                    <button className="text-button" type="button" onClick={() => jump(index)}>
                      {indices.length ? '检查' : '可选'} #{question.point.event.sequence}
                    </button>
                  ) : (
                    <span>需添加题目</span>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        {!jump && missing.length > 0 && <p>{missing.map((t) => pickName(t.name)).join('、')}</p>}
      </div>
    </details>
  )
}
