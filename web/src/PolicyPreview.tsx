import { useEffect, useState } from 'react'
import { ArrowRight, Download, History, ShieldCheck, ArrowUpRight } from 'lucide-react'
import { request } from './api'
import { cap } from './Budgets'
import { clock, explain, money, shortId, tools, verdicts } from './format'
import { scopeLabel } from './grants'
import { Callout, CopyButton, ErrorNote, Fields, Loading, Modal, exportJson } from './ui'
import type { ImpactFinding, Policy, PolicyChange, PolicyImpact } from './types'

const dimensions = {
  execution: '执行开关',
  without_reference: '无业务号退款',
  approval_seconds: '审批有效期',
  auto_cents: '自动退款上限',
  hard_cents: '退款硬上限',
  budget_cents: '24 小时预算',
  access: '工具权限',
}
function display(field: PolicyChange['field'], value: PolicyChange['before']) {
  if (value === null) return '无限额'
  if (typeof value === 'string') return { none: '无权限', lookup: '仅查询', refund: '查询与退款' }[value]
  if (field === 'without_reference') return value ? '允许' : '禁止'
  if (field === 'execution') return value ? '运行中' : '已暂停'
  if (field === 'approval_seconds') return value + ' 秒'
  return money(value, true)
}
const effects = { relaxed: '放宽', tightened: '收紧', unchanged: '不变', unknown: '缺少证据' }
function finding(item: ImpactFinding) {
  return item.verdict ? verdicts[item.verdict] : '无法判断'
}

function Impact({ report }: { report: PolicyImpact }) {
  const [all, setAll] = useState(false)
  const visible = report.rows.filter((row) => all || row.effect !== 'unchanged')
  const loosened = report.changes.filter((change) => change.effect === 'relaxed').length
  return (
    <>
      <div className="impact-totals">
        {(
          [
            ['分析任务', report.examined],
            ['判定放宽', report.relaxed],
            ['判定收紧', report.tightened],
            ['缺少证据', report.unknown],
          ] as const
        ).map(([label, value]) => (
          <div key={label}>
            <span>{label}</span>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      {loosened > 0 || report.relaxed > 0 ? (
        <Callout tone="warn">
          有 {loosened} 项授权放宽。若以新请求提交，样本中有 {report.newly_automatic}{' '}
          笔退款会转为自动执行。原审批不会自动通过。
        </Callout>
      ) : null}
      <div className="impact-part">
        <h3>
          <ShieldCheck size={16} />
          授权变化 <small>{report.changes.length} 项</small>
        </h3>
        {report.changes.length === 0 ? (
          <p>工作区与每个 Agent 的有效授权均未变化。</p>
        ) : (
          <div className="impact-list">
            {report.changes.map((item) => (
              <div className="impact-row" key={(item.agent ?? '') + '/' + item.field}>
                <div>
                  <b>{item.agent ?? '工作区'}</b>
                  <small>{dimensions[item.field]}</small>
                </div>
                <span className="impact-delta">
                  {display(item.field, item.before)}
                  <ArrowRight size={13} />
                  <b>{display(item.field, item.after)}</b>
                </span>
                <span className={'badge ' + (item.effect === 'relaxed' ? 'amber' : 'violet')}>
                  {effects[item.effect]}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="impact-part">
        <h3>
          <History size={16} />
          历史样本{' '}
          <small>
            {report.more ? '最近 ' : ''}
            {report.examined} 条 · {clock(report.at, true)}
          </small>
          {report.unchanged > 0 && (
            <button className="text-button" onClick={() => setAll(!all)}>
              {all ? '隐藏不变项' : '显示全部'}
            </button>
          )}
        </h3>
        {visible.length ? (
          <div className="impact-list">
            {visible.map((row) => (
              <div key={row.run_id} className="impact-row sample">
                <div>
                  <b>
                    {tools[row.tool]}
                    {row.amount_cents > 0 ? ' · ' + money(row.amount_cents, true) : ''}
                  </b>
                  <a href={'#runs/' + row.run_id + '/replay'} target="_blank" rel="noopener noreferrer">
                    {shortId(row.run_id)}
                    <ArrowUpRight size={12} />
                  </a>
                </div>
                <div>
                  <span className="impact-delta">
                    {finding(row.before)}
                    <ArrowRight size={13} />
                    <b>{finding(row.after)}</b>
                  </span>
                  <small title={row.after.rule}>{explain(row.after.rule)}</small>
                </div>
                <span
                  className={
                    'badge ' +
                    { relaxed: 'amber', tightened: 'violet', unknown: 'gray', unchanged: 'gray' }[row.effect]
                  }
                >
                  {effects[row.effect]}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p>{report.examined ? '样本中没有判定变化。' : '尚无可用于比较的非沙箱任务。'}</p>
        )}
        <small>
          按同一订单快照与工具提议分别套用两版策略。未模拟实时余额、滚动预算占用、凭据和既有审批。未调用模型或业务系统。
        </small>
      </div>
    </>
  )
}

type Props = {
  revision: number
  proposal: Policy
  removingBudget: boolean
  busy: boolean
  error: unknown
  stale: boolean
  close: () => void
  save: (policy: Policy, hash: string) => void
}

export function PolicyPreview({
  revision,
  proposal,
  removingBudget,
  busy,
  error,
  stale,
  close,
  save,
}: Props) {
  // Freeze exactly what the administrator saw even while SSE refreshes the board.
  const [draft] = useState(() => ({ revision, policy: proposal }))
  const [report, setReport] = useState<PolicyImpact>()
  const [problem, setProblem] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setProblem(null)
    request<PolicyImpact>('/v1/policy/preview', 'POST', draft, undefined, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setReport(data)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setProblem(err)
      })
    return () => controller.abort()
  }, [draft, attempt])
  const policy = draft.policy
  return (
    <Modal
      size="wide"
      title="策略影响预览"
      subtitle={'v' + revision + ' → v' + (revision + 1) + ' · 确认后生效，未执行的任务会重新判定'}
      onClose={() => {
        if (!busy) close()
      }}
    >
      <div className="modal-content impact">
        {stale && <Callout tone="warn">当前版本已更新，请关闭预览并加载最新策略。</Callout>}
        {problem != null ? (
          <ErrorNote error={problem} retry={() => setAttempt(attempt + 1)} />
        ) : report ? (
          <Impact report={report} />
        ) : (
          <Loading text="正在对比授权与历史任务" />
        )}
        {removingBudget && <Callout tone="warn">本次保存将关闭工作区和所有 Agent 的跨订单预算限制。</Callout>}
        <details className="impact-detail">
          <summary>查看完整策略与发布摘要</summary>
          <Fields
            rows={[
              ['自动额度', money(policy.auto_limit_cents)],
              ['硬上限', money(policy.hard_limit_cents)],
              ['审批有效期', policy.approval_ttl_seconds + ' 秒'],
              ['退款业务号', policy.require_refund_reference ? '必填' : '选填'],
              ['工作区 24 小时预算', cap(policy.refund_budget?.workspace_cents)],
              ...Object.entries(policy.refund_budget?.agent_cents ?? {}).map(
                ([agent, value]): [string, string] => [agent + ' · 24 小时', cap(value)],
              ),
              ...policy.allowed_agents.map((name): [string, string] => [
                'Agent · ' + name,
                scopeLabel(policy, name),
              ]),
            ]}
          />
          {report && (
            <div className="impact-digest">
              <code>{report.proposed_hash}</code>
              <CopyButton value={report.proposed_hash} />
            </div>
          )}
          <button className="text-button" onClick={() => exportJson('policy-proposal', draft)}>
            <Download size={14} />
            导出策略草稿
          </button>
        </details>
        {error != null && <ErrorNote error={error} />}
      </div>
      <footer className="modal-actions">
        <button
          className="btn compact"
          disabled={!report}
          onClick={() => exportJson('policy-impact', report)}
        >
          <Download size={14} />
          导出预览
        </button>
        <span className="spacer" />
        <button className="btn" disabled={busy} onClick={close}>
          取消
        </button>
        <button
          className="btn primary"
          disabled={busy || !report || stale}
          onClick={() => report && save(policy, report.proposed_hash)}
        >
          确认生效
        </button>
      </footer>
    </Modal>
  )
}
