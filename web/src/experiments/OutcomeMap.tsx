import { tr, phrase } from '../i18n'
import { useState } from 'react'
import { ArrowUpRight, Check, Minus, TriangleAlert, X } from 'lucide-react'
import './outcome.css'

export type Verdict = boolean | 'error' | null | undefined
type Pair = {
  index: number
  label: string
  baseline: Verdict
  candidate: Verdict
}
function result(value: Verdict) {
  if (value === 'error') return { title: tr('Request error'), Icon: TriangleAlert, tone: 'error' }
  if (value == null) return { title: tr('Waiting for results'), Icon: Minus, tone: 'waiting' }
  return value
    ? { title: tr('Pass'), Icon: Check, tone: 'pass' }
    : { title: tr('Did not pass'), Icon: X, tone: 'fail' }
}

function describe({ baseline, candidate }: Pair) {
  if (baseline == null || candidate == null) return tr('Waiting for results')
  if (baseline === 'error' || candidate === 'error') return tr('Request error')
  if (baseline === candidate) return candidate ? tr('Both passed') : tr('Neither passed')
  return candidate ? tr('Improved') : tr('Regressed')
}

function Stamp({ value }: { value: Verdict }) {
  const { tone, Icon } = result(value)
  return (
    <span className={'pair-stamp ' + tone}>
      <Icon size={14} strokeWidth={2.5} />
    </span>
  )
}

const position = (pair: Pair) => String(pair.index + 1).padStart(2, '0')

// Keep original case numbers when filtering. Each column opens the same evidence as its table row.
export function OutcomeMap({ pairs, open }: { pairs: Pair[]; open: (index: number) => void }) {
  const [preview, select] = useState<number>()
  const current =
    pairs.find((p) => p.index === preview) ??
    pairs.find((p) => describe(p) === tr('Regressed')) ??
    pairs.find((p) => p.candidate === 'error') ??
    pairs.find((p) => p.candidate === false) ??
    pairs.find((p) => describe(p) === tr('Improved')) ??
    pairs[0]
  if (!current) return null
  return (
    <div className="outcome-map">
      <div className="pair-map" role="group" aria-label={tr('Baseline and candidate scores')}>
        <div className="pair-labels" aria-hidden="true">
          <span>{tr('Sequence')}</span>
          <span>{tr('Baseline')}</span>
          <span>{tr('Candidate')}</span>
        </div>
        <div className="pair-scroll">
          {pairs.map((pair) => {
            const name = phrase(
              'Case {0}, {1}, baseline {2}, candidate {3}',
              position(pair),
              pair.label,
              result(pair.baseline).title,
              result(pair.candidate).title,
            )
            return (
              <button
                key={pair.index}
                title={name}
                aria-label={name + tr(', view evidence')}
                data-active={current.index === pair.index || undefined}
                onMouseEnter={() => select(pair.index)}
                onFocus={() => select(pair.index)}
                onClick={() => open(pair.index)}
              >
                <span>{position(pair)}</span>
                <Stamp value={pair.baseline} />
                <Stamp value={pair.candidate} />
              </button>
            )
          })}
        </div>
      </div>
      <button className="pair-summary" onClick={() => open(current.index)}>
        <span>
          {phrase('Case {0} · ', position(current))}
          {describe(current)}
          <b>{current.label}</b>
        </span>
        <span>
          {tr('Check evidence ')}
          <ArrowUpRight size={14} />
        </span>
      </button>
    </div>
  )
}
