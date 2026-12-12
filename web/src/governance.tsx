import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  BookCheck,
  CheckCircle2,
  ChevronRight,
  Code2,
  Download,
  FileJson,
  KeyRound,
  LockKeyhole,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  SquareTerminal,
  Webhook,
} from 'lucide-react'
import { refresh, request, useApi } from './api'
import { cents } from './actions'
import { GrantEditor, loadGrants, scopeLabel, serializeGrants, validGrant } from './grants'
import { agentLabel, clock, events, explain, limitsFor, money, roles, shortId, timeLabel } from './format'
import {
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
import type { Approval, AuditEvent, Delivery, Policy, Role, Token } from './types'

const reviewLabels: Record<string, string> = {
  pending: '待审批',
  approved: '已通过',
  rejected: '已拒绝',
  expired: '已过期',
  invalidated: '已失效',
  cancelled: '已取消',
}

export function Approvals() {
  const { review } = useWorkspace()
  const [state, setState] = useState('pending'),
    [offset, setOffset] = useState(0)
  const page = useApi<Approval[]>('/v1/approvals?state=' + state + '&limit=25&offset=' + offset)
  return (
    <section className="panel">
      <div className="panel-head wrap">
        <h2>
          <ShieldCheck size={18} />
          审批队列
        </h2>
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
                setState(key)
              }}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      {page.error ? (
        <ErrorNote error={page.error} />
      ) : page.isPending ? (
        <Loading />
      ) : !page.data.length ? (
        <Empty title="当前没有审批记录">
          <a className="text-button" href="#overview">
            返回运行总览
          </a>
        </Empty>
      ) : (
        <div className="approval-cards">
          {page.data.map((item) => (
            <article className="approval-card" key={item.id}>
              <div className="approval-summary">
                <span className={'icon-tile ' + (item.state === 'pending' ? 'amber' : 'gray')}>
                  <ShieldAlert size={20} />
                </span>
                <div>
                  <h3>
                    {item.evidence.intent.order_id}{' '}
                    <span
                      className={
                        'badge ' +
                        (item.state === 'pending' ? 'amber' : item.state === 'approved' ? 'green' : 'gray')
                      }
                    >
                      {reviewLabels[item.state]}
                    </span>
                  </h3>
                  <small>
                    {agentLabel(item.evidence.intent.agent)} · {timeLabel(item.created_at)}
                  </small>
                </div>
                <span className="spacer" />
                <strong>{money(item.evidence.intent.amount_cents)}</strong>
              </div>
              <p>{item.evidence.intent.reason}</p>
              <Fields
                rows={[
                  ['命中策略', explain(item.evidence.decision.rule)],
                  ['策略上限', money(limitsFor(item.evidence.policy, item.evidence.intent.agent).auto, true)],
                  ['申请人', item.evidence.submitter],
                  item.state === 'pending'
                    ? ['过期时间', clock(item.expires_at, true)]
                    : ['审批人', item.reviewer ?? '—'],
                ]}
              />
              {item.comment && <p className="review-notes">审批意见 · {item.comment}</p>}
              <div className="button-row">
                <a href={'#runs/' + item.run_id} className="text-button">
                  运行详情
                  <ArrowUpRight size={14} />
                </a>
                <span className="spacer" />
                <button
                  className={'btn compact ' + (item.state === 'pending' ? 'primary' : '')}
                  onClick={() => review(item.id)}
                >
                  {item.state === 'pending' ? '审核操作' : '查看依据'}
                  <ChevronRight size={14} />
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
      <Pager size={25} count={page.data?.length ?? 0} offset={offset} onPage={setOffset} />
    </section>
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
  const [agents, setAgents] = useState(initial.allowed_agents.join(', '))
  const [drafts, setDrafts] = useState(() => loadGrants(initial))
  const [confirm, setConfirm] = useState<'save' | 'toggle' | null>(null)
  const { busy, error, act } = useAction()
  const names = agents
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const grants = serializeGrants(names, drafts)
  const proposed: Policy = {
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
    setAgents(policy.allowed_agents.join(', '))
    setDrafts(loadGrants(policy))
    setLoaded(rev)
  }
  function save() {
    void act(async () => {
      const data = await request<{ policy: Policy; revision: number }>('/v1/policy', 'PUT', {
        revision: loaded,
        policy: confirm === 'toggle' ? { ...initial, suspended: !initial.suspended } : proposed,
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
      {stale && (
        <div className="alert warn">
          策略已更新。
          <button className="text-button" onClick={() => sync(initial, board.revision)}>
            加载最新版本
          </button>
        </div>
      )}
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
      {confirm && (
        <Modal
          title={
            confirm === 'save'
              ? '发布新版本策略？'
              : initial.suspended
                ? '恢复工作区执行？'
                : '暂停工作区执行？'
          }
          onClose={() => setConfirm(null)}
        >
          <div className="modal-content">
            <Callout tone="warn">
              {confirm === 'save'
                ? '新版本将立即生效。未执行的任务将按新策略重新判定。'
                : initial.suspended
                  ? '恢复后可处理新任务，已拦截的任务不会重新启动。'
                  : '未执行的操作将被拦截。已派发的写入仍可能完成，平台会继续核验回执。'}
            </Callout>
            {confirm === 'save' && (
              <Fields
                rows={[
                  ['版本', 'v' + loaded + ' → v' + (loaded + 1)],
                  ['自动额度', money(cents(auto))],
                  ['硬上限', money(cents(hard))],
                  ['有效期', ttl + ' 秒'],
                  ...names.map((name): [string, string] => [name, scopeLabel(proposed, name)]),
                ]}
              />
            )}
            {error != null && <ErrorNote error={error} />}
          </div>
          <footer className="modal-actions">
            <button className="btn" onClick={() => setConfirm(null)}>
              取消
            </button>
            <button className="btn primary" disabled={busy} onClick={save}>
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
  const { me } = useWorkspace()
  const [selected, setSelected] = useState<AuditEvent | null>(null)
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
      <section className="panel">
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
              placeholder="事件、主体、序号或运行 ID"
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
          <ErrorNote error={page.error} />
        ) : page.isPending || searching ? (
          <Loading />
        ) : !list.length ? (
          <Empty title="没有匹配的事件" />
        ) : (
          <div className="scroll-table">
            <table>
              <thead>
                <tr>
                  <th>序号</th>
                  <th>事件</th>
                  <th>操作主体</th>
                  <th>运行 ID</th>
                  <th>记录时间</th>
                  <th>摘要</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((event) => (
                  <tr key={event.sequence} onClick={() => setSelected(event)}>
                    <td>
                      <code>#{event.sequence}</code>
                    </td>
                    <td>
                      <button className="table-title" onClick={() => setSelected(event)}>
                        <span>
                          <b>{events[event.kind] ?? event.kind}</b>
                          <code>{event.kind}</code>
                        </span>
                      </button>
                    </td>
                    <td>{event.actor}</td>
                    <td>
                      <code>{event.run_id ? shortId(event.run_id) : '—'}</code>
                    </td>
                    <td className="numeric">{timeLabel(event.at)}</td>
                    <td>
                      <code>{event.hash.slice(0, 10)}…</code>
                    </td>
                    <td>
                      <ChevronRight size={15} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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
                  '关联运行',
                  selected.run_id ? (
                    <a className="text-button" href={'#runs/' + selected.run_id}>
                      {shortId(selected.run_id)}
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
        </Modal>
      )}
    </>
  )
}

export function Settings() {
  const { me, board, notify } = useWorkspace()
  const admin = me.role === 'admin' && me.mode !== 'demo'
  const tokens = useApi<Token[]>('/v1/tokens', admin)
  const deliveries = useApi<Delivery[]>('/v1/deliveries', admin)
  const [dialog, setDialog] = useState<'issue' | Token | null>(null)
  const [secret, setSecret] = useState('')
  const [subject, setSubject] = useState('')
  const [agent, setAgent] = useState('')
  const [role, setRole] = useState<Role>('operator')
  const { busy, error, act } = useAction()
  const [example, setExample] = useState<'python' | 'curl'>('python')
  const snippet =
    example === 'curl'
      ? "curl -X POST '" +
        location.origin +
        "/v1/runs' \\\n  -H 'Content-Type: application/json' \\\n  -H 'Idempotency-Key: demo-order-001' \\\n  " +
        (me.mode === 'demo' ? "-H 'X-Blackbox-Client: console'" : '-H "Authorization: Bearer $BB_TOKEN"') +
        ' \\\n  -d \'{"intent":{"order_id":"ORD-7829","amount_cents":500000}}\''
      : "from blackbox_sdk import Blackbox\n\nclient = Blackbox('" +
        location.origin +
        "'" +
        (me.mode === 'demo' ? ', demo=True' : ', token=token') +
        ")\nrun = client.refund('ORD-7829', 500000, key='demo-order-001')\nprint(client.get_run(run['id']))"
  function submit() {
    void act(async () => {
      if (dialog === 'issue') {
        const result = await request<Token & { token: string }>('/v1/tokens', 'POST', {
          subject,
          role,
          agent: role === 'operator' && agent ? agent : null,
          ttl_seconds: 86400,
        })
        setSecret(result.token)
      } else if (dialog) {
        await request('/v1/tokens/' + dialog.id, 'DELETE')
        setDialog(null)
        notify('访问令牌已撤销。')
      }
      void refresh()
    })
  }
  return (
    <>
      <div className="governance-grid">
        <section className="panel pad">
          <h2>
            <SquareTerminal size={18} />
            开发者接入
          </h2>
          <p className="subtext">示例使用整数分提交退款。同一业务请求重试时复用相同的幂等键。</p>
          <div className="segmented">
            {(['python', 'curl'] as const).map((value) => (
              <button key={value} aria-pressed={example === value} onClick={() => setExample(value)}>
                {value === 'python' ? 'Python SDK' : 'cURL'}
              </button>
            ))}
          </div>
          <section className="json code-block">
            <header>
              <Code2 size={14} />
              <CopyButton value={snippet} />
            </header>
            <pre>{snippet}</pre>
          </section>
          <a className="text-button" href="/openapi.json" target="_blank" rel="noreferrer">
            <FileJson size={15} />
            OpenAPI 定义
            <ArrowUpRight size={13} />
          </a>
        </section>
        <section className="panel pad">
          <h2>
            <LockKeyhole size={18} />
            运行环境
          </h2>
          <Fields
            rows={[
              ['组织', board.workspace],
              ['租户 ID', me.tenant],
              ['部署模式', me.mode === 'demo' ? '演示环境' : '自托管'],
              ['当前角色', roles[me.role]],
              ['业务连接', me.target === 'ledger' ? '本地账本' : me.target.split(':')[0].toUpperCase()],
              ['规划器', me.remote_model ?? '本地分类器 v2'],
              ['单点登录', me.sso ? 'OIDC 已配置' : '未配置'],
              ['执行器心跳', board.worker_seen ? clock(board.worker_seen, true) : '尚未接收'],
            ]}
          />
          <Callout>
            {me.mode === 'demo'
              ? '演示工作区不启用外部业务连接、付费模型及令牌签发。'
              : '模型、网关和 Webhook 端点由部署环境配置。'}
          </Callout>
        </section>
      </div>
      {admin && (
        <>
          <section className="panel">
            <header className="panel-head">
              <h2>
                <KeyRound size={17} />
                访问令牌
              </h2>
              <span className="spacer" />
              <button
                className="btn compact"
                onClick={() => {
                  setDialog('issue')
                  setSubject('')
                  setAgent('')
                  setRole('operator')
                }}
              >
                <Plus size={15} />
                创建令牌
              </button>
            </header>
            {tokens.error ? (
              <ErrorNote error={tokens.error} />
            ) : (
              <div className="scroll-table">
                <table>
                  <thead>
                    <tr>
                      <th>主体</th>
                      <th>权限</th>
                      <th>绑定 Agent</th>
                      <th>到期时间</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tokens.data?.map((item) => (
                      <tr key={item.id}>
                        <td>{item.subject}</td>
                        <td>{roles[item.role]}</td>
                        <td>{item.agent ?? '—'}</td>
                        <td>{clock(item.expires_at, true)}</td>
                        <td>
                          {item.revoked_at ? (
                            '已撤销'
                          ) : (
                            <button className="text-button red-text" onClick={() => setDialog(item)}>
                              撤销
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <section className="panel">
            <header className="panel-head">
              <h2>
                <Webhook size={18} />
                Webhook 投递
              </h2>
            </header>
            {deliveries.error ? (
              <ErrorNote error={deliveries.error} />
            ) : !deliveries.data?.length ? (
              <Empty title="暂无投递记录" />
            ) : (
              <div className="scroll-table">
                <table>
                  <thead>
                    <tr>
                      <th>事件</th>
                      <th>状态</th>
                      <th>尝试次数</th>
                      <th>错误</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deliveries.data.map((d) => (
                      <tr key={d.id}>
                        <td>#{d.sequence}</td>
                        <td>{d.state}</td>
                        <td>{d.attempts}</td>
                        <td>{d.error ?? '—'}</td>
                        <td>
                          {d.state === 'dead' && (
                            <button
                              className="text-button"
                              disabled={busy}
                              onClick={() =>
                                void act(async () => {
                                  await request('/v1/deliveries/' + d.id + '/retry', 'POST')
                                  notify('已重新入队')
                                  void refresh()
                                })
                              }
                            >
                              <RefreshCw size={14} />
                              重新投递
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {!dialog && error != null && <ErrorNote error={error} />}
          </section>
        </>
      )}
      {dialog && (
        <Modal
          title={dialog === 'issue' ? '创建访问令牌' : '撤销访问令牌'}
          onClose={() => {
            setSecret('')
            setDialog(null)
          }}
        >
          <div className="modal-content">
            {secret ? (
              <>
                <Callout tone="warn">仅展示一次。请立即将令牌保存在密钥管理系统中。</Callout>
                <div className="secret">
                  <code>{secret}</code>
                  <CopyButton value={secret} />
                </div>
              </>
            ) : dialog === 'issue' ? (
              <>
                <label>
                  主体 ID
                  <input
                    value={subject}
                    maxLength={64}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder="service-refund"
                  />
                </label>
                <label>
                  角色
                  <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
                    {(['viewer', 'operator', 'reviewer'] as Role[]).map((r) => (
                      <option key={r} value={r}>
                        {roles[r]}
                      </option>
                    ))}
                  </select>
                </label>
                {role === 'operator' && (
                  <label>
                    限制 Agent
                    <select value={agent} onChange={(e) => setAgent(e.target.value)}>
                      <option value="">不限制</option>
                      {board.policy.allowed_agents.map((a) => (
                        <option key={a}>{a}</option>
                      ))}
                    </select>
                  </label>
                )}
                <Callout>令牌将在 24 小时后到期。服务接入建议绑定单个 Agent。</Callout>
              </>
            ) : (
              <Callout tone="warn">
                撤销 {dialog.subject} 的访问权限并阻止该令牌尚未执行的写入。此操作无法撤回。
              </Callout>
            )}
            {error != null && <ErrorNote error={error} />}
          </div>
          <footer className="modal-actions">
            <button
              className="btn"
              onClick={() => {
                setDialog(null)
                setSecret('')
              }}
            >
              {secret ? '关闭' : '取消'}
            </button>
            {!secret && (
              <button
                className="btn primary"
                disabled={busy || (dialog === 'issue' && !subject.trim())}
                onClick={submit}
              >
                确认{dialog === 'issue' ? '创建' : '撤销'}
              </button>
            )}
          </footer>
        </Modal>
      )}
    </>
  )
}
