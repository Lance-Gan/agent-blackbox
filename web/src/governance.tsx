import { AuditIndex } from './monitoring/AuditIndex'
import { Identifier, Fingerprint } from './design/Identifier'
import { ApplicationHistory, ApprovalEvidence } from './monitoring/ApprovalEvidence'
import { atUrl } from './time/model'
import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  BookCheck,
  CheckCircle2,
  ChevronRight,
  History,
  Download,
  Pause,
  Play,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Wallet,
} from 'lucide-react'
import { refresh, request, useApi } from './api'
import { BudgetDialog, cap, filterBudget } from './Budgets'
import { GrantEditor, loadGrants, serializeGrants, validGrant } from './grants'
import { PolicyLimits } from './PolicyLimits'
import { PolicyPreview } from './PolicyPreview'
import {
  agentLabel,
  canReview,
  cents,
  clock,
  events,
  explain,
  limitsFor,
  money,
  shortId,
  timeLabel,
} from './format'
import {
  ApprovalState,
  Callout,
  CopyButton,
  Empty,
  ErrorNote,
  Fields,
  Json,
  Loading,
  Modal,
  Pager,
  exportJson,
  useAction,
  useWorkspace,
} from './ui'
import type { Approval, AuditEvent, Policy, RefundBudget } from './types'

import { auditUrl, eventQuery } from './eventPin'
import { EventInspector, related } from './EventInspector'
import { SessionInbox } from './runtime/Inbox'

function ApprovalRow({
  item,
  expanded,
  selected,
  onToggle,
}: {
  item: Approval
  expanded: boolean
  selected: boolean
  onToggle: () => void
}) {
  const { review, me, board } = useWorkspace()
  const { intent, policy, snapshot, decision, submitter } = item.evidence
  const pending = item.state === 'pending'
  const limit = limitsFor(policy, intent.agent).auto
  const excess = snapshot.refunded_cents + intent.amount_cents - limit
  const reviewable = pending && canReview(me.role) && me.subject !== submitter && !board.policy.suspended
  return (
    <article className="approval-card" data-selected={selected || undefined}>
      <div className="approval-line">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={'facts-' + item.id}
          className="approval-summary"
          onClick={onToggle}
        >
          <ChevronRight size={15} />
          <span>
            <b>{intent.order_id}</b>
            <small>
              {agentLabel(intent.agent)} · {submitter}
            </small>
          </span>
        </button>
        <div className="queue-value">
          <b>{money(intent.amount_cents)}</b>
          <small>自动额度 {money(limit, true)}</small>
        </div>
        <div className="queue-rule">
          <span>
            <ShieldAlert size={14} /> {explain(decision.rule)}
          </span>
          <small>{excess > 0 ? '累计超额 ' + money(excess, true) : '策略 v' + decision.version}</small>
        </div>
        <div className="queue-state">
          <ApprovalState state={item.state} />
          <small title={clock(pending ? item.expires_at : item.created_at, true)}>
            {pending ? timeLabel(item.expires_at) + ' 到期' : timeLabel(item.created_at) + ' 申请'}
          </small>
        </div>
        <div className="queue-actions">
          <a
            href={'#runs/' + item.run_id}
            title="运行详情"
            aria-label={'运行详情 ' + intent.order_id}
            className="icon-button"
          >
            <ArrowUpRight size={16} />
          </a>
          <button className={'btn compact ' + (reviewable ? 'primary' : '')} onClick={() => review(item.id)}>
            {reviewable ? '审核操作' : '查看依据'}
            <ChevronRight size={14} />
          </button>
        </div>
      </div>
      <div id={'facts-' + item.id} hidden={!expanded}>
        {expanded && (
          <div className="approval-facts">
            <div>
              <span className="eyebrow">申请理由</span>
              <p>{intent.reason}</p>
              {item.comment && <p className="review-notes">审批意见 · {item.comment}</p>}
              <div className="button-row">
                <a href={'#runs/' + item.run_id} className="text-button">
                  运行详情
                  <ArrowUpRight size={13} />
                </a>
                <a href={atUrl('order', item.run_id)} className="text-button">
                  时间回放
                  <History size={13} />
                </a>
              </div>
            </div>
            <Fields
              rows={[
                ['申请时间', clock(item.created_at, true)],
                ['已退金额', money(snapshot.refunded_cents, true)],
                ['策略版本', 'v' + decision.version],
                pending ? ['过期时间', clock(item.expires_at, true)] : ['审批人', item.reviewer ?? '—'],
              ]}
            />
          </div>
        )}
      </div>
    </article>
  )
}

export function Approvals() {
  const [expanded, expand] = useState<string>()
  const [state, setState] = useState('pending'),
    [offset, setOffset] = useState(0)
  const page = useApi<Approval[]>('/v1/approvals?state=' + state + '&limit=25&offset=' + offset)
  const reviewed = page.data?.find((item) => item.id === expanded)
  const urgent = page.data
    ?.filter((item) => item.state === 'pending')
    .sort((a, b) => a.expires_at - b.expires_at)[0]
  const selected = reviewed ?? urgent ?? page.data?.[0]
  return (
    <>
      {state === 'pending' && <SessionInbox />}
      <section className="panel approval-queue">
        <div className="panel-head wrap">
          <h2>
            <ShieldCheck size={18} />
            退款审批队列
          </h2>
          {page.data && <small>本页 {page.data.length} 笔</small>}
          <span className="spacer" />
          <div className="segmented">
            {[
              ['pending', '待处理'],
              ['approved', '已通过'],
              ['rejected', '已拒绝'],
              ['all', '全部'],
            ].map(([key, name]) => (
              <button
                key={key}
                aria-pressed={state === key}
                onClick={() => {
                  setOffset(0)
                  expand(undefined)
                  setState(key)
                }}
              >
                {name}
              </button>
            ))}
          </div>
        </div>
        {page.error ? (
          <ErrorNote error={page.error} retry={() => void page.refetch()} />
        ) : page.isPending ? (
          <Loading />
        ) : !page.data.length ? (
          <Empty title="当前没有审批记录">
            <a className="text-button" href="#overview">
              返回运行总览
            </a>
          </Empty>
        ) : (
          <div className="approval-desk">
            <div className="approval-cards">
              <div className="approval-line approval-labels" aria-hidden="true">
                <span>订单 / 申请人</span>
                <span>退款金额</span>
                <span>命中策略</span>
                <span>审批状态</span>
                <span>操作</span>
              </div>
              {page.data.map((item) => (
                <ApprovalRow
                  key={item.id}
                  item={item}
                  selected={selected === item}
                  expanded={expanded === item.id}
                  onToggle={() => expand(expanded === item.id ? undefined : item.id)}
                />
              ))}
            </div>
            {selected && <ApprovalEvidence item={selected} priority={!reviewed && selected === urgent} />}
            {selected && <ApplicationHistory key={selected.id} item={selected} />}
          </div>
        )}
        <Pager
          size={25}
          count={page.data?.length ?? 0}
          offset={offset}
          onPage={(n) => {
            expand(undefined)
            setOffset(n)
          }}
        />
      </section>
    </>
  )
}

export function Policies() {
  const { board, me, notify } = useWorkspace()
  const admin = me.role === 'admin'
  const initial = board.policy
  const [loaded, setLoaded] = useState(board.revision)
  const [auto, setAuto] = useState(String(initial.auto_limit_cents / 100))
  const [hard, setHard] = useState(String(initial.hard_limit_cents / 100))
  const [ttl, setTtl] = useState(String(initial.approval_ttl_seconds))
  const [requireReference, setRequireReference] = useState(Boolean(initial.require_refund_reference))
  const [agents, setAgents] = useState(initial.allowed_agents.join(', '))
  const [budget, setBudget] = useState<RefundBudget | null>(initial.refund_budget ?? null)
  const [showBudget, setShowBudget] = useState(false)
  const [drafts, setDrafts] = useState(() => loadGrants(initial))
  const [confirm, setConfirm] = useState<'save' | 'toggle' | null>(null)
  const { busy, error, act } = useAction()
  const names = agents
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const grants = serializeGrants(names, drafts)
  const nextBudget = filterBudget(budget, names)
  const proposed: Policy = {
    require_refund_reference: requireReference,
    refund_budget: nextBudget,
    agent_grants: grants,
    auto_limit_cents: cents(auto),
    hard_limit_cents: cents(hard),
    approval_ttl_seconds: Number(ttl),
    allowed_agents: names,
    suspended: initial.suspended,
  }
  const valid =
    Number.isInteger(cents(auto)) &&
    Number.isInteger(cents(hard)) &&
    cents(auto) <= cents(hard) &&
    cents(hard) <= 1_000_000_000 &&
    Number.isInteger(Number(ttl)) &&
    Number(ttl) >= 30 &&
    Number(ttl) <= 86400 &&
    names.length > 0 &&
    names.length <= 100 &&
    names.every((n) => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(n)) &&
    new Set(names).size === names.length &&
    Object.values(grants).every(validGrant)
  const stale = loaded !== board.revision
  function sync(policy: Policy, rev: number) {
    setAuto(String(policy.auto_limit_cents / 100))
    setHard(String(policy.hard_limit_cents / 100))
    setTtl(String(policy.approval_ttl_seconds))
    setRequireReference(Boolean(policy.require_refund_reference))
    setAgents(policy.allowed_agents.join(', '))
    setDrafts(loadGrants(policy))
    setBudget(policy.refund_budget ?? null)
    setLoaded(rev)
  }
  function save(policy: Policy, expected_hash?: string) {
    void act(async () => {
      const data = await request<{ policy: Policy; revision: number }>('/v1/policy', 'PUT', {
        revision: loaded,
        policy,
        expected_hash,
      })
      sync(data.policy, data.revision)
      setConfirm(null)
      notify('策略 v' + data.revision + ' 已生效。')
      void refresh()
    })
  }
  return (
    <>
      <section className="panel panel-head wrap">
        <h2>
          <ShieldCheck size={18} />
          执行策略 <span className="badge violet">v{board.revision}</span>
        </h2>
        <span className="spacer" />
        <span className={'badge ' + (initial.suspended ? 'red' : 'green')}>
          <span className="badge-dot" />
          {initial.suspended ? '已暂停' : '执行保护已启用'}
        </span>
        <button
          type="button"
          className="btn compact"
          disabled={stale || !valid}
          onClick={() => setShowBudget(true)}
        >
          <Wallet size={15} />
          退款预算{nextBudget ? ' · 已设置' : ''}
        </button>
        {admin && (
          <button
            className={'btn compact ' + (initial.suspended ? 'primary' : 'destructive')}
            onClick={() => setConfirm('toggle')}
            disabled={stale}
          >
            {initial.suspended ? <Play size={14} /> : <Pause size={14} />}
            {initial.suspended ? '恢复执行' : '暂停执行'}
          </button>
        )}
      </section>
      {showBudget && (
        <BudgetDialog
          names={names}
          readOnly={names.filter((name) => limitsFor(proposed, name).readOnly)}
          value={nextBudget}
          revision={loaded}
          admin={admin}
          close={() => setShowBudget(false)}
          apply={(value) => {
            setBudget(value)
            notify('退款预算已加入草稿，请保存策略后生效。')
          }}
        />
      )}
      {stale && (
        <div className="alert warn">
          策略已更新。
          <button className="text-button" onClick={() => sync(initial, board.revision)}>
            加载最新版本
          </button>
        </div>
      )}
      <PolicyLimits current={initial} draft={valid ? proposed : undefined} />
      <div className="governance-grid">
        <section className="panel pad form-panel">
          <h2>退款授权范围</h2>
          <p className="subtext">金额按同一订单的累计退款额计算，包含本次申请。</p>
          <fieldset disabled={!admin}>
            <div className="form-row">
              <label>
                自动退款上限（元）
                <input inputMode="decimal" value={auto} onChange={(e) => setAuto(e.target.value)} />
              </label>
              <label>
                退款硬上限（元）
                <input inputMode="decimal" value={hard} onChange={(e) => setHard(e.target.value)} />
              </label>
            </div>
            <div className="form-row">
              <label>
                审批有效期（秒）
                <input
                  type="number"
                  min={30}
                  max={86400}
                  value={ttl}
                  onChange={(e) => setTtl(e.target.value)}
                />
              </label>
              <label>
                退款业务号
                <select
                  value={requireReference ? 'required' : 'optional'}
                  onChange={(event) => setRequireReference(event.target.value === 'required')}
                >
                  <option value="optional">选填 · 提供时去重</option>
                  <option value="required">必填 · 工作区内唯一</option>
                </select>
              </label>
            </div>
            {requireReference && <small>缺少业务号的未派发退款会被拦截。已派发的操作继续核验。</small>}
            <label>
              允许调用的 Agent
              <textarea value={agents} rows={2} onChange={(e) => setAgents(e.target.value)} />
              <small>使用英文逗号分隔。只能包含字母、数字、点、下划线和短横线。</small>
            </label>
          </fieldset>
          {!valid && (
            <Callout tone="danger">
              请检查金额、有效期（30 至 86400 秒）和 Agent 名单。自动额度不能高于硬上限。
            </Callout>
          )}
          {(nextBudget || initial.refund_budget) && (
            <Callout>
              工作区 24 小时预算 · {cap(nextBudget?.workspace_cents)} ·{' '}
              {Object.keys(nextBudget?.agent_cents ?? {}).length} 个 Agent 单独限额
            </Callout>
          )}
          {admin ? (
            <div className="button-row policy-buttons">
              <span className="spacer" />
              <button className="btn" onClick={() => sync(initial, board.revision)}>
                重置
              </button>
              <button
                className="btn primary"
                disabled={!valid || stale || busy}
                onClick={() => setConfirm('save')}
              >
                <Save size={16} />
                保存策略
              </button>
            </div>
          ) : (
            <Callout>只有管理员可以修改策略。</Callout>
          )}
        </section>
        <GrantEditor policy={proposed} values={drafts} update={setDrafts} disabled={!admin} />
      </div>
      <section className="panel pad rules">
        <div className="rule-header">
          <h2>策略判定顺序</h2>
          <p className="subtext">各 Agent 可进一步收紧以下工作区限制。</p>
        </div>
        <div className="rule-steps">
          {[
            ['01', '主体与工具', '仅允许授权 Agent 读取订单或申请退款。导出与删除始终被拒绝。'],
            ['02', '订单与支付状态', '订单必须可退款，累计金额不能超过已付余额。'],
            [
              '03',
              '自动授权',
              valid ? '累计不超过 ' + money(cents(auto), true) + ' 时允许执行。' : '请输入有效金额。',
            ],
            [
              '04',
              '审批与硬拦截',
              valid
                ? '超出自动额度须独立审批，超过 ' + money(cents(hard), true) + ' 一律拦截。'
                : '请输入有效金额。',
            ],
            ['05', '写入前复核', '策略或订单版本变化后，旧审批不能直接用于执行。'],
          ].map(([n, title, text]) => (
            <div className="rule" key={n}>
              <span>{n}</span>
              <div>
                <h3>{title}</h3>
                <p>{text}</p>
              </div>
            </div>
          ))}
        </div>
      </section>
      {confirm === 'save' && (
        <PolicyPreview
          revision={loaded}
          proposal={proposed}
          removingBudget={!!initial.refund_budget && !nextBudget}
          busy={busy}
          stale={stale}
          error={error}
          save={save}
          close={() => setConfirm(null)}
        />
      )}
      {confirm === 'toggle' && (
        <Modal
          title={initial.suspended ? '恢复工作区执行？' : '暂停工作区执行？'}
          onClose={() => {
            if (!busy) setConfirm(null)
          }}
        >
          <div className="modal-content">
            <Callout tone="warn">
              {initial.suspended
                ? '恢复后可处理新任务，已拦截的任务不会重新启动。'
                : '未执行的操作将被拦截。已派发的写入仍可能完成，平台会继续核验回执。'}
            </Callout>
            {stale && <Callout tone="warn">策略已更新，请关闭并加载最新版本。</Callout>}
            {error != null && <ErrorNote error={error} />}
          </div>
          <footer className="modal-actions">
            <button className="btn" disabled={busy} onClick={() => setConfirm(null)}>
              取消
            </button>
            <button
              className="btn primary"
              disabled={busy || stale}
              onClick={() => save({ ...initial, suspended: !initial.suspended })}
            >
              确认生效
            </button>
          </footer>
        </Modal>
      )}
    </>
  )
}

type Integrity = { valid: boolean; checked: number; hash?: string; first_invalid: number | null }
export function Audit() {
  const query = eventQuery()
  return query ? <EventInspector key={query} query={query} /> : <AuditList />
}

function AuditList() {
  const { me } = useWorkspace()
  const [selected, setSelected] = useState<AuditEvent | null>(null)
  const origin = selected ? related(selected) : undefined
  const [query, setQuery] = useState('')
  const [term, setTerm] = useState('')
  const [cursors, setCursors] = useState<number[]>([])
  const [integrity, setIntegrity] = useState<Integrity | null>(null)
  const { busy, error, act } = useAction()
  const searching = query.trim() !== term
  useEffect(() => {
    if (!searching) return
    const timer = window.setTimeout(() => {
      setTerm(query.trim())
      setCursors([])
    }, 230)
    return () => window.clearTimeout(timer)
  }, [query, searching])
  const size = 50
  const params = new URLSearchParams({ limit: String(size + 1), descending: 'true' })
  if (cursors.length) params.set('through', String(cursors.at(-1)))
  if (term) {
    params.set('q', term)
    for (const [kind, label] of Object.entries(events)) {
      if (label.includes(term)) params.append('kind', kind)
    }
  }
  const page = useApi<AuditEvent[]>('/v1/events?' + params)
  const list = (page.data ?? []).slice(0, size)
  const changePage = (offset: number) => {
    if (offset < cursors.length * size) setCursors(cursors.slice(0, -1))
    else if (list.length) setCursors([...cursors, list.at(-1)!.sequence - 1])
  }
  const verify = () => void act(async () => setIntegrity(await request<Integrity>('/v1/audit/verify')))
  return (
    <>
      <section className="panel audit-panel">
        <header className="panel-head wrap">
          <h2>
            <BookCheck size={18} />
            事件审计
          </h2>
          <span className="spacer" />
          <div className="search-field">
            <Search size={15} />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="事件、主体、序号或对象 ID"
              aria-label="搜索全部审计事件"
              maxLength={128}
            />
          </div>
          <button
            className="btn compact"
            disabled={!list.length || searching}
            onClick={() => exportJson('audit', list)}
          >
            <Download size={15} />
            导出当前列表
          </button>
          <button className="btn primary compact" disabled={busy} onClick={verify}>
            <ShieldCheck size={16} />
            {busy ? '正在校验' : '校验完整性'}
          </button>
        </header>
        {error != null && <ErrorNote error={error} />}
        <div className="filter-rail" role="group" aria-label="审计快捷搜索">
          <Search size={14} />
          <span>常用搜索</span>
          {['审批', '策略', '拦截', '恢复', '模型'].map((word) => (
            <button
              key={word}
              className="quick-term"
              aria-pressed={query === word}
              onClick={() => setQuery(word === query ? '' : word)}
            >
              {word}
            </button>
          ))}
          {query && (
            <button className="text-button" onClick={() => setQuery('')}>
              清除搜索
            </button>
          )}
          <span className="spacer" />
          {list.length > 0 && !searching && <small>本页 {list.length} 条 · 倒序</small>}
        </div>
        {integrity && (
          <div className={'chain ' + (integrity.valid ? 'good' : 'bad')}>
            {integrity.valid ? <CheckCircle2 size={20} /> : <AlertTriangle size={20} />}
            <span>
              <strong>
                {integrity.valid
                  ? '哈希链校验通过 · ' + integrity.checked + ' 条事件'
                  : '事件 #' + integrity.first_invalid + ' 校验失败'}
              </strong>
              <small>验证到此次校验的末尾序号。建议将摘要另存至独立存储。</small>
            </span>
            {integrity.valid && integrity.hash && (
              <span className="copy-label">
                <code>{integrity.hash.slice(0, 14)}…</code>
                <CopyButton value={integrity.hash} />
              </span>
            )}
            {integrity.valid && integrity.hash && (
              <button
                className="btn compact"
                onClick={() =>
                  exportJson('checkpoint-' + me.tenant + '-' + integrity.checked, {
                    format: 'agent-blackbox-audit-v1',
                    tenant: me.tenant,
                    sequence: integrity.checked,
                    hash: integrity.hash,
                  })
                }
              >
                <Download size={14} />
                保存校验摘要
              </button>
            )}
          </div>
        )}
        {page.error ? (
          <ErrorNote error={page.error} retry={() => void page.refetch()} />
        ) : page.isPending || searching ? (
          <Loading />
        ) : !list.length ? (
          <Empty title="没有匹配的事件">
            {term ? (
              <button type="button" className="text-button" onClick={() => setQuery('')}>
                显示所有事件
              </button>
            ) : (
              <span>开始运行任务后，执行和治理事件将出现在这里。</span>
            )}
          </Empty>
        ) : (
          <>
            <AuditIndex rows={list} open={setSelected} />
            <div className="scroll-table">
              <table className="audit-table">
                <thead>
                  <tr>
                    <th>序号</th>
                    <th>事件</th>
                    <th>操作主体</th>
                    <th>关联对象</th>
                    <th>记录时间</th>
                    <th>摘要</th>
                    <th aria-label="事件详情" />
                  </tr>
                </thead>
                <tbody>
                  {list.map((event) => {
                    const entity = related(event)
                    return (
                      <tr key={event.sequence} onClick={() => setSelected(event)}>
                        <td>
                          <code className="audit-position">#{event.sequence}</code>
                        </td>
                        <td>
                          <button className="table-title" onClick={() => setSelected(event)}>
                            <span>
                              <b>{events[event.kind] ?? event.kind}</b>
                              <Identifier name={event.kind} />
                            </span>
                          </button>
                        </td>
                        <td className="audit-actor">{event.actor}</td>
                        <td>
                          {entity ? (
                            <a
                              className="audit-object"
                              href={entity.url}
                              onClick={(e) => e.stopPropagation()}
                              title={entity.name + ' · ' + entity.id}
                            >
                              <code>{shortId(entity.id)}</code>
                              <ArrowUpRight size={13} />
                            </a>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="numeric">{timeLabel(event.at)}</td>
                        <td>
                          <Fingerprint hash={event.hash} />
                        </td>
                        <td>
                          {entity?.replay && (
                            <a
                              className="icon-button"
                              href={entity.replay}
                              onClick={(e) => e.stopPropagation()}
                              title="在此刻回放"
                              aria-label={'在事件 #' + event.sequence + ' 回放'}
                            >
                              <History size={15} />
                            </a>
                          )}
                          <a
                            className="icon-button"
                            href={auditUrl(event)}
                            title="核对此事件"
                            aria-label={'核对事件 #' + event.sequence}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <ChevronRight size={15} />
                          </a>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
        {page.data && !searching && (
          <Pager
            count={list.length}
            size={size}
            offset={cursors.length * size}
            hasNext={page.data.length > size}
            onPage={changePage}
          />
        )}
      </section>
      {selected && (
        <Modal
          size="inspector"
          title={'#' + selected.sequence + ' · ' + (events[selected.kind] ?? selected.kind)}
          onClose={() => setSelected(null)}
          subtitle={clock(selected.at, true)}
        >
          <div className="modal-content">
            <Fields
              rows={[
                ['操作主体', selected.actor],
                ['事件类型', selected.kind],
                [
                  '关联对象',
                  origin ? (
                    <a className="text-button" href={origin.url}>
                      {origin.name} · {shortId(origin.id)}
                      <ArrowUpRight size={14} />
                    </a>
                  ) : (
                    '—'
                  ),
                ],
                ['前序摘要', <code>{selected.previous_hash}</code>],
                ['当前摘要', <code>{selected.hash}</code>],
              ]}
            />
            <Json label="审计内容" value={selected.data} />
          </div>
          <footer className="modal-actions">
            <a className="btn compact" href={auditUrl(selected)}>
              <BookCheck size={15} />
              核对此事件
            </a>
            {origin?.replay && (
              <a className="btn compact primary" href={origin.replay}>
                <ArrowUpRight size={15} />
                在此刻回放
              </a>
            )}
          </footer>
        </Modal>
      )}
    </>
  )
}
