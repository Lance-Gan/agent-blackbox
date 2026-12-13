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
    <aside className="approval-evidence" aria-label="订单审批依据">
      <header>
        <span>{priority ? '本页最早到期' : '所选申请'}</span>
        <code>{intent.order_id}</code>
      </header>
      <div className="evidence-limit">
        <div>
          <ShieldAlert size={16} />
          <h3>{explain(decision.rule)}</h3>
        </div>
        <small>本次申请</small>
        <strong>{money(intent.amount_cents)}</strong>
        <RefundThreshold limit={limit} requested={intent.amount_cents} prior={snapshot.refunded_cents} />
      </div>
      <section>
        <h3>提交时的模拟结果</h3>
        <p>可退余额 · 业务写入 {simulation.writes} 次</p>
        <div className="evidence-balance">
          <span>
            <span className="sr-only">原可退 </span>
            {money(simulation.before_cents, true)}
          </span>
          <ArrowRight size={16} aria-hidden />
          <strong>
            <span className="sr-only">预计剩余 </span>
            {money(simulation.after_cents, true)}
          </strong>
        </div>
      </section>
      <dl>
        <div>
          <dt>提议工具</dt>
          <dd>
            <Identifier name={proposal.tool} />
          </dd>
        </div>
        <div>
          <dt>策略版本</dt>
          <dd>
            <code>v{decision.version}</code>
          </dd>
        </div>
        <div>
          <dt>申请时间</dt>
          <dd>{clock(item.created_at, true)}</dd>
        </div>
        <div>
          <dt>申请指纹</dt>
          <dd>
            <Fingerprint hash={item.fingerprint} />
          </dd>
        </div>
      </dl>
      <a className="text-button" href={atUrl('order', item.run_id)}>
        <History size={14} />
        回放审批过程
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
  if (!trace.data) return <Loading text="正在定位申请事件" />
  const index = trace.data.findIndex(
    (event) => event.kind === 'approval.requested' && event.data.approval_id === item.id,
  )
  if (index < 0)
    return (
      <Callout tone="warn">
        未定位到这次申请的事件，已停止展示历史片段。
        <button className="text-button" onClick={() => void trace.refetch()}>
          重新读取
        </button>
      </Callout>
    )
  return <ExecutionRegister trace={trace.data.slice(0, index + 1)} id={item.run_id} throughRequest />
}
