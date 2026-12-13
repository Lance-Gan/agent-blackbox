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
  if (value === 'error') return { title: '请求异常', Icon: TriangleAlert, tone: 'error' }
  if (value == null) return { title: '等待结果', Icon: Minus, tone: 'waiting' }
  return value ? { title: '通过', Icon: Check, tone: 'pass' } : { title: '未通过', Icon: X, tone: 'fail' }
}

function describe({ baseline, candidate }: Pair) {
  if (baseline == null || candidate == null) return '等待结果'
  if (baseline === 'error' || candidate === 'error') return '请求异常'
  if (baseline === candidate) return candidate ? '均通过' : '均未通过'
  return candidate ? '改善' : '退步'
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
    pairs.find((p) => describe(p) === '退步') ??
    pairs.find((p) => p.candidate === 'error') ??
    pairs.find((p) => p.candidate === false) ??
    pairs.find((p) => describe(p) === '改善') ??
    pairs[0]
  if (!current) return null
  return (
    <div className="outcome-map">
      <div className="pair-map" role="group" aria-label="基线与候选判分矩阵">
        <div className="pair-labels" aria-hidden="true">
          <span>序号</span>
          <span>基线</span>
          <span>候选</span>
        </div>
        <div className="pair-scroll">
          {pairs.map((pair) => {
            const name = `第 ${position(pair)} 项，${pair.label}，基线${result(pair.baseline).title}，候选${result(pair.candidate).title}`
            return (
              <button
                key={pair.index}
                title={name}
                aria-label={name + '，查看证据'}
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
          第 {position(current)} 项 · {describe(current)}
          <b>{current.label}</b>
        </span>
        <span>
          核对证据 <ArrowUpRight size={14} />
        </span>
      </button>
    </div>
  )
}
