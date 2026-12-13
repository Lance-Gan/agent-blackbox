import type { ReactNode } from 'react'
import { GitCompareArrows, type LucideIcon } from 'lucide-react'
import './guide.css'

export function ExperimentGuide({
  label,
  title,
  description,
  steps,
  children,
}: {
  label: string
  title: string
  description: string
  steps: [LucideIcon, string, string][]
  children: ReactNode
}) {
  return (
    <section className="experiment-guide">
      <div>
        <div>
          <span className="guide-kicker">
            <GitCompareArrows size={16} />
            {label}
          </span>
          <h2>{title}</h2>
          <p>{description}</p>
          <div className="button-row">{children}</div>
        </div>
        <ol>
          {steps.map(([Icon, name, detail]) => (
            <li key={name}>
              <span>
                <Icon size={17} />
              </span>
              <div>
                <b>{name}</b>
                <small>{detail}</small>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  )
}
