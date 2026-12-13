import { ArrowRight } from 'lucide-react'
import { difference } from './difference'

// Mark only the differing tokens. No whitespace or punctuation is inserted
// inside a key, so selection and copying preserve the original identifier.
export function ComparedKey({ value, values }: { value: string; values: string[] }) {
  const { head, change, tail } = difference(value, values)
  return (
    <code className="compared-key" title={value}>
      {head}
      {change && <mark>{change}</mark>}
      {tail}
    </code>
  )
}

export function VersionPair({ baseline, candidate }: { baseline: string; candidate: string }) {
  const versions = [baseline, candidate]
  return (
    <span className="version-pair">
      <span className="sr-only">基线 </span>
      <ComparedKey value={baseline} values={versions} />
      <ArrowRight size={14} aria-hidden="true" />
      <span className="sr-only">候选 </span>
      <ComparedKey value={candidate} values={versions} />
    </span>
  )
}
