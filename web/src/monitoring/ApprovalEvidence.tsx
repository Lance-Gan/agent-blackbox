import { counted, tr } from '../i18n'
import { useTrace } from '../api'
import { ErrorNote, Loading, Callout } from '../ui'
import { ExecutionRegister } from './ExecutionRegister'
import { ArrowRight, History, ShieldAlert } from 'lucide-react'
import { limitsFor, money, clock, explain } from '../format'
import { Identifier, Fingerprint } from '../design/Identifier'
import { RefundThreshold } from '../design/RefundThreshold'
import { atUrl } from '../time/model'
import type { Approval } from '../types'

// Compute everything from the submitted evidence. A later policy revision or
// changed order must not alter the explanation for a historical review.
export function ApprovalEvidence({ item, priority }: { item: Approval; priority: boolean }) {
  const { intent, policy, snapshot, simulation, decision, proposal } = item.evidence
  const limit = limitsFor(policy, intent.agent).auto
  return (
    <aside className="approval-evidence" aria-label={tr('Refund evidence')}>
      <header>
        <span>{priority ? tr('Expires first on page') : tr('Selected request')}</span>
        <code>{intent.order_id}</code>
      </header>
      <div className="evidence-limit">
        <div>
          <ShieldAlert size={16} />
          <h3>{explain(decision.rule)}</h3>
        </div>
        <small>{tr('This request')}</small>
        <strong>{money(intent.amount_cents)}</strong>
        <RefundThreshold limit={limit} requested={intent.amount_cents} prior={snapshot.refunded_cents} />
      </div>
      <section>
        <h3>{tr('Simulation at submission')}</h3>
        <p>
          {tr('Refundable balance · Writes ')}
          {counted(simulation.writes, ' times')}
        </p>
        <div className="evidence-balance">
          <span>
            <span className="sr-only">{tr('Before ')}</span>
            {money(simulation.before_cents, true)}
          </span>
          <ArrowRight size={16} aria-hidden />
          <strong>
            <span className="sr-only">{tr('Projected ')}</span>
            {money(simulation.after_cents, true)}
          </strong>
        </div>
      </section>
      <dl>
        <div>
          <dt>{tr('Proposed tool')}</dt>
          <dd>
            <Identifier name={proposal.tool} />
          </dd>
        </div>
        <div>
          <dt>{tr('Policy version')}</dt>
          <dd>
            <code>v{decision.version}</code>
          </dd>
        </div>
        <div>
          <dt>{tr('Requested')}</dt>
          <dd>{clock(item.created_at, true)}</dd>
        </div>
        <div>
          <dt>{tr('Request fingerprint')}</dt>
          <dd>
            <Fingerprint hash={item.fingerprint} />
          </dd>
        </div>
      </dl>
      <a className="text-button" href={atUrl('order', item.run_id)}>
        <History size={14} />
        {tr('Replay review')}
        <ArrowRight size={13} />
      </a>
    </aside>
  )
}

// A run may have been returned for review several times. Never guess which
// request a later event belongs to, or fall forward when the pin is missing.
export function ApplicationHistory({ item }: { item: Approval }) {
  const trace = useTrace(item.run_id)
  if (trace.error) return <ErrorNote error={trace.error} retry={() => void trace.refetch()} />
  if (!trace.data) return <Loading text={tr('Finding the request event')} />
  const index = trace.data.findIndex(
    (event) => event.kind === 'approval.requested' && event.data.approval_id === item.id,
  )
  if (index < 0)
    return (
      <Callout tone="warn">
        {tr('No matching request event. The history excerpt is hidden.')}
        <button className="text-button" onClick={() => void trace.refetch()}>
          {tr('Reload evidence')}
        </button>
      </Callout>
    )
  return <ExecutionRegister trace={trace.data.slice(0, index + 1)} id={item.run_id} throughRequest />
}
