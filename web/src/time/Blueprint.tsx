import { tr } from '../i18n'
// The three switch paths are planned conditions, never execution progress.
// Four equally sized source rows end at 7/8. Each destination lands at the
// centre of its row. Non-scaling strokes preserve line weight as text wraps.
export function BranchDiagram({ selected }: { selected?: number }) {
  return (
    <div className="plan-conduit">
      <svg
        className="drill-diagram"
        aria-hidden="true"
        viewBox="0 0 160 336"
        fill="none"
        preserveAspectRatio="none"
      >
        <path className="plan-gate" d="M0 294H36M30 282V306M36 282V306" />
        {[
          'M36 294H58Q68 294 68 284V66Q68 56 78 56H160',
          'M36 294H58Q68 294 68 284V178Q68 168 78 168H160',
          'M36 294H58Q68 294 68 287Q68 280 78 280H160',
        ]
          .map((d, i) => ({ d, i }))
          .sort((a, b) => Number(a.i === selected) - Number(b.i === selected))
          .map(({ d, i }) => (
            <g
              key={i}
              className={selected === undefined ? '' : selected === i ? 'diagram-selected' : 'diagram-muted'}
            >
              <path d={d} />
              <path d={`M153 ${49 + 112 * i}l7 7-7 7`} />
            </g>
          ))}
      </svg>
    </div>
  )
}
export function PairRoutes() {
  return (
    <span className="pair-routes">
      <svg aria-hidden="true" viewBox="0 0 60 56" fill="none">
        <path d="M0 28H18Q26 28 26 20Q26 12 34 12H53M18 28Q26 28 26 36Q26 44 34 44H53" />
        <circle cx="55" cy="12" r="3" />
        <circle cx="55" cy="44" r="3" />
      </svg>
      <span>
        {tr('Baseline ')}
        <code>v1</code>
      </span>
      <span>
        {tr('Candidate ')}
        <code>v2</code>
      </span>
    </span>
  )
}
