import { useState, type ReactNode } from 'react'
import { Check, Wallet } from 'lucide-react'
import { useApi } from './api'
import { cents, clock, money } from './format'
import type { BudgetReport, BudgetBalance, RefundBudget } from './types'
import { Callout, ErrorNote, Loading, Modal } from './ui'

function yuan(value?: number | null) {
  return value == null ? '' : String(value / 100)
}
function valid(value: string) {
  return value === '' || (Number.isInteger(cents(value)) && cents(value) <= 1_000_000_000)
}
export function cap(value?: number | null) {
  return value == null ? '不限' : money(value, true)
}
export function filterBudget(input: RefundBudget | null, names: string[]): RefundBudget | null {
  const agent_cents = Object.fromEntries(
    Object.entries(input?.agent_cents ?? {}).filter(([name]) => names.includes(name)),
  )
  if (input?.workspace_cents == null && !Object.keys(agent_cents).length) return null
  return { workspace_cents: input?.workspace_cents ?? null, agent_cents }
}

function BudgetRow({
  title,
  data,
  draft,
  onChange,
  disabled,
  workspace = false,
  readOnly = false,
}: {
  title: string
  data?: BudgetBalance
  draft: string
  onChange: (value: string) => void
  disabled: boolean
  workspace?: boolean
  readOnly?: boolean
}) {
  const used = (data?.confirmed_cents ?? 0) + (data?.reserved_cents ?? 0)
  const changed = draft !== yuan(data?.limit_cents)
  return (
    <div className={'budget-row' + (workspace ? ' budget-workspace' : '')}>
      <div className="budget-heading">
        <div>
          <strong title={title}>{title}</strong>
          {readOnly && <span className="badge gray">只读</span>}
          <small>{data ? '当前上限 ' + cap(data.limit_cents) : '新增 Agent，生效后核算'}</small>
        </div>
        <label>
          <span>24 小时上限（元）</span>
          <input
            inputMode="decimal"
            aria-label={title + ' 24 小时上限'}
            aria-invalid={!valid(draft)}
            disabled={disabled}
            placeholder="不限"
            value={draft}
            onChange={(e) => onChange(e.target.value)}
          />
        </label>
      </div>
      {data && (
        <div className="budget-amounts">
          <span>
            已核验<b>{money(data.confirmed_cents, true)}</b>
          </span>
          <span>
            预占中<b>{money(data.reserved_cents, true)}</b>
          </span>
          <span>
            {readOnly ? '退款权限' : '可用预算'}
            <b>{readOnly ? '已禁用' : cap(data.remaining_cents)}</b>
          </span>
        </div>
      )}
      {!valid(draft) ? (
        <small className="budget-issue">请输入 0 至 1,000 万元，最多 2 位小数。</small>
      ) : (
        changed &&
        data &&
        draft !== '' && (
          <small className={cents(draft) < used ? 'budget-issue' : ''}>
            {cents(draft) < used
              ? '已使用金额超过新上限。保存后将拦截新的退款。'
              : '按当前用量计算，变更后可用 ' + money(cents(draft) - used, true)}
          </small>
        )
      )}
    </div>
  )
}

export function BudgetDialog({
  names,
  readOnly,
  value,
  admin,
  revision,
  close,
  apply,
}: {
  names: string[]
  readOnly: string[]
  value: RefundBudget | null
  admin: boolean
  revision: number
  close: () => void
  apply: (next: RefundBudget | null) => void
}) {
  const report = useApi<BudgetReport>('/v1/refund-budget', true, 8000)
  const [workspace, setWorkspace] = useState(yuan(value?.workspace_cents))
  const [agents, setAgents] = useState(
    () => new Map(Object.entries(value?.agent_cents ?? {}).map(([name, n]) => [name, yuan(n)])),
  )
  const data = report.data
  const stale = Boolean(data && revision !== data.revision)
  const ready = Boolean(
    data &&
    !report.error &&
    !stale &&
    valid(workspace) &&
    names.every((name) => valid(agents.get(name) ?? '')),
  )
  function submit() {
    if (!ready || !admin) return
    const agent_cents = Object.fromEntries(
      [...agents.entries()]
        .filter(([name, v]) => names.includes(name) && v !== '')
        .map(([name, v]) => [name, cents(v)]),
    )
    apply(filterBudget({ workspace_cents: workspace === '' ? null : cents(workspace), agent_cents }, names))
    close()
  }
  return (
    <Modal
      title="滚动 24 小时退款预算"
      size="wide"
      subtitle="跨订单累计计算，工作区和 Agent 的上限同时生效。"
      onClose={close}
    >
      <div className="modal-content">
        {report.error ? (
          <ErrorNote error={report.error} />
        ) : !data ? (
          <Loading />
        ) : (
          <>
            <div className="budget-caption">
              <Wallet size={16} />
              实际用量 · 策略 v{data.revision}
              <span className="spacer" />
              {clock(data.as_of)} 更新
            </div>
            <BudgetRow
              workspace
              title="工作区"
              data={data.workspace}
              draft={workspace}
              onChange={setWorkspace}
              disabled={!admin}
            />
            {names.map((name) => (
              <BudgetRow
                key={name}
                title={name}
                readOnly={readOnly.includes(name)}
                data={Object.hasOwn(data.agents, name) ? data.agents[name] : undefined}
                draft={agents.get(name) ?? ''}
                onChange={(text) => setAgents(new Map(agents).set(name, text))}
                disabled={!admin}
              />
            ))}
            {stale ? (
              <Callout tone="warn">工作区策略已变更，请重新加载后调整预算。</Callout>
            ) : (
              <Callout>
                未核验的写入持续预占额度，核验成功后计入 24 小时用量。
                {admin && '留空不限，填 0 暂停退款。应用后需保存策略。'}
              </Callout>
            )}
          </>
        )}
      </div>
      <footer className="modal-actions">
        <button type="button" className="btn" onClick={close}>
          {admin ? '取消' : '返回'}
        </button>
        {admin && (
          <button type="button" className="btn primary" disabled={!ready} onClick={submit}>
            <Check size={16} />
            应用到草稿
          </button>
        )}
      </footer>
    </Modal>
  )
}

export function BudgetHint({
  agent,
  amount,
  enabled = true,
  children,
}: {
  agent: string
  amount: number
  enabled?: boolean
  children?: ReactNode
}) {
  const response = useApi<BudgetReport>('/v1/refund-budget', enabled, 8000)
  const data = response.data
  if (!enabled) return children ?? null
  if (response.error) return <Callout tone="warn">暂时无法读取退款预算。执行前网关会重新核算。</Callout>
  if (!data) return <Callout>正在核算可用预算</Callout>
  const workspace = data.workspace.remaining_cents
  const individual = Object.hasOwn(data.agents, agent) ? data.agents[agent].remaining_cents : null
  const available = Math.min(workspace ?? Infinity, individual ?? Infinity)
  if (!Number.isFinite(available)) return children ?? null
  return (
    <>
      <Callout tone={amount > available ? 'warn' : 'soft'}>
        当前 24 小时可用预算 {money(available, true)} · {workspace === available ? '工作区' : 'Agent'}上限
        {amount > available ? '。当前预算不足，执行前会再次核算。' : '。执行时会重新核算。'}
      </Callout>
      {amount <= available && children}
    </>
  )
}
