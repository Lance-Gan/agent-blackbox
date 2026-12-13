import { useState } from 'react'
import type { RuntimeCatalog } from '../../sdk/typescript/src/runtime'
import {
  ArrowUpRight,
  Code2,
  FileJson,
  Workflow,
  ArrowRight,
  KeyRound,
  LockKeyhole,
  Plus,
  Search,
  SquareTerminal,
} from 'lucide-react'
import { refresh, request, useApi } from './api'
import { canSubmit, clock, explain, roles, shortId } from './format'
import {
  Callout,
  CopyButton,
  Empty,
  ErrorNote,
  Fields,
  Loading,
  Modal,
  Pager,
  useAction,
  useWorkspace,
} from './ui'
import { examples } from './examples'
import { DeliveryHistory } from './DeliveryHistory'
import type { ReleaseStatus, Token, Role } from './types'

// Highlight only known, generated examples. The clipboard always receives the untouched source.
function Example({ code }: { code: string }) {
  const tokens = code.split(
    /("(?:[^"\\]|\\.)*"|'[^'\n]*'|\b(?:const|from|import|export|new|await|if|throw|True|false|true|print|curl)\b|\b\d[\d_]*\b)/g,
  )
  return (
    <pre>
      {tokens.map((part, i) => {
        if (i % 2 === 0) return part
        return (
          <span
            key={i}
            className={
              /^['"]/.test(part) ? 'example-value' : /^\d/.test(part) ? 'example-number' : 'example-key'
            }
          >
            {part}
          </span>
        )
      })}
    </pre>
  )
}

export function Settings() {
  const { me, board, launch } = useWorkspace()
  const [index, setIndex] = useState(0)
  const demo = me.mode === 'demo'
  const choices = examples(location.origin, demo)
  const snippet = choices[index]
  return (
    <>
      <section className="panel runtime-onboard">
        <span className="icon-tile violet">
          <Workflow size={23} />
        </span>
        <div>
          <h2>接入多步 Agent</h2>
          <p>从工具契约生成请求，先核对依赖、审批和预算。在预检中下载 JSON 和对应的 SDK 调用示例。</p>
        </div>
        <div>
          <a className="btn" href="#tools">
            工具目录
          </a>
          {canSubmit(me.role) && (
            <button
              className="btn primary"
              type="button"
              onClick={() => launch(demo ? 'stock-reader' : undefined, demo ? 'inventory.check' : undefined)}
            >
              配置并预检 <ArrowRight size={15} />
            </button>
          )}
        </div>
      </section>
      <div className="governance-grid">
        <section className="panel pad">
          <h2>
            <SquareTerminal size={18} />
            开发者接入
          </h2>
          <p className="subtext">
            {demo
              ? '订单示例向本地账本提交 ¥5,000 退款。重试同一请求时请复用原幂等键。'
              : snippet.label === 'MCP'
                ? '使用绑定单个 Agent 的令牌启动只读 stdio 服务。'
                : '将示例订单号替换为已授权的订单，使用操作员令牌发起只读查询。'}
          </p>
          <div className="api-address">
            <small>服务地址</small>
            <code>{location.origin}</code>
            <CopyButton value={location.origin} label="复制服务地址" />
          </div>
          <div className="segmented snippet-tabs">
            {choices.map(({ label }, i) => (
              <button key={label} aria-pressed={index === i} onClick={() => setIndex(i)}>
                {label}
              </button>
            ))}
          </div>
          <section className="json code-block">
            <header>
              <Code2 size={14} />
              {snippet.label}
              <span className="spacer" />
              <CopyButton key={index} value={snippet.code} />
            </header>
            <Example code={snippet.code} />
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
              ['运行时版本', me.version ?? '服务端未报告'],
              ['部署模式', me.mode === 'demo' ? '演示环境' : '自托管'],
              ['当前角色', roles[me.role]],
              ['业务连接', me.target === 'ledger' ? '本地账本' : me.target.split(':')[0].toUpperCase()],
              ['订单规划器', me.remote_model ?? '本地分类器 v2'],
              ['单点登录', me.sso ? 'OIDC 已配置' : '未配置'],
              ['执行器心跳', board.worker_seen ? clock(board.worker_seen, true) : '尚未接收'],
            ]}
          />
          {me.remote_model ? (
            <ReleaseNotice />
          ) : (
            <Callout>
              {me.mode === 'demo'
                ? '演示工作区不启用外部业务连接、付费模型及令牌签发。'
                : '模型、网关和 Webhook 端点由部署环境配置。'}
            </Callout>
          )}
        </section>
      </div>
      {!demo && me.role === 'admin' && (
        <>
          <AccessPanel />
          <DeliveryHistory />
        </>
      )}
    </>
  )
}

function ReleaseNotice() {
  const release = useApi<ReleaseStatus>('/v1/model-release', true, 15000)
  if (release.error) return <ErrorNote error={release.error} />
  const state = release.data
  if (!state) return <Callout>正在核对模型上线条件</Callout>
  return (
    <Callout tone={state.state === 'approved' ? 'success' : 'warn'}>
      <strong>
        {state.state === 'approved'
          ? '远程模型已通过上线检查'
          : state.state === 'open'
            ? '远程模型未启用强制检查'
            : '远程模型暂停使用'}
      </strong>
      {state.reason && <div>{explain(state.reason)}</div>}
      {state.failed_checks?.length ? <div>未通过 · {state.failed_checks.join('、')}</div> : null}
      {state.pin && (
        <div title={state.pin.event_hash}>
          评估 {shortId(state.pin.evaluation_id)}
          {state.expires_at ? ' · ' + clock(state.expires_at, true) + ' 到期' : ''}
        </div>
      )}
      {!state.required && state.state === 'open' && <div>可在部署配置中要求验证已审核的评估记录。</div>}
    </Callout>
  )
}

const SIZE = 10
type Dialog = 'issue' | Token
function AccessPanel() {
  const { board } = useWorkspace()
  const [kind, setKind] = useState<Token['kind']>('token')
  const [query, setQuery] = useState('')
  const [state, setState] = useState('')
  const [offset, setOffset] = useState(0)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const params = new URLSearchParams({ kind, limit: String(SIZE + 1), offset: String(offset) })
  if (state) params.set('state', state)
  if (query.trim()) params.set('q', query.trim())
  const tokens = useApi<Token[]>('/v1/tokens?' + params, true, 15000)
  const rows = tokens.data?.slice(0, SIZE) ?? []
  function reset(k: Token['kind']) {
    setKind(k)
    setQuery('')
    setState('')
    setOffset(0)
  }
  const session = kind === 'session'
  return (
    <section className="panel" aria-label="凭据管理">
      <header className="panel-head wrap">
        <h2>
          <KeyRound size={17} />
          凭据管理
        </h2>
        <div className="segmented">
          {(['token', 'session'] as const).map((k) => (
            <button key={k} aria-pressed={kind === k} onClick={() => reset(k)}>
              {k === 'token' ? '访问令牌' : '登录会话'}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <div className="search-field">
          <Search size={15} />
          <input
            aria-label="筛选凭据主体"
            placeholder="搜索主体 ID"
            maxLength={64}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setOffset(0)
            }}
          />
        </div>
        <select
          className="compact-select"
          aria-label="凭据状态"
          value={state}
          onChange={(e) => {
            setState(e.target.value)
            setOffset(0)
          }}
        >
          <option value="">全部状态</option>
          <option value="active">有效</option>
          <option value="expired">已过期</option>
          <option value="revoked">已撤销</option>
        </select>
        {!session && (
          <button className="btn compact" onClick={() => setDialog('issue')}>
            <Plus size={15} />
            创建令牌
          </button>
        )}
      </header>
      {tokens.error ? (
        <ErrorNote error={tokens.error} retry={() => void tokens.refetch()} />
      ) : tokens.isPending ? (
        <Loading />
      ) : !rows.length ? (
        <Empty title={session ? '未找到登录会话' : '未找到访问令牌'} />
      ) : (
        <div className="scroll-table">
          <table>
            <thead>
              <tr>
                <th>主体</th>
                <th>权限</th>
                {!session && <th>绑定 Agent</th>}
                <th>创建时间</th>
                <th>到期时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => (
                <tr key={item.id}>
                  <td>
                    <div className="key-subject">
                      <span title={item.subject}>{item.subject}</span>
                      <CopyButton value={item.subject} label="复制主体 ID" />
                    </div>
                    <small className="table-detail" title={item.id}>
                      {shortId(item.id)}
                    </small>
                  </td>
                  <td>{roles[item.role]}</td>
                  {!session && <td>{item.agent ?? '—'}</td>}
                  <td>{clock(item.created_at, true)}</td>
                  <td>{item.expires_at ? clock(item.expires_at, true) : '未设置'}</td>
                  <td>
                    {item.revoked_at ? (
                      '已撤销'
                    ) : item.expires_at && item.expires_at <= board.now ? (
                      '已过期'
                    ) : item.current ? (
                      <span className="badge green">当前登录</span>
                    ) : (
                      <button className="text-button red-text" onClick={() => setDialog(item)}>
                        {session ? '结束会话' : '撤销'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager
        offset={offset}
        size={SIZE}
        count={rows.length}
        onPage={setOffset}
        hasNext={(tokens.data?.length ?? 0) > SIZE}
      />
      {dialog && (
        <CredentialDialog dialog={dialog} close={() => setDialog(null)} created={() => reset('token')} />
      )}
    </section>
  )
}

function CredentialDialog({
  dialog,
  close,
  created,
}: {
  dialog: Dialog
  close: () => void
  created: () => void
}) {
  const { board, notify } = useWorkspace()
  const { act, busy, error } = useAction()
  const [subject, setSubject] = useState('')
  const [role, setRole] = useState<Role>('operator')
  const [agent, setAgent] = useState(board.policy.allowed_agents[0] ?? '')
  const catalog = useApi<RuntimeCatalog>('/v1/runtime/catalog', dialog === 'issue' && role === 'operator')
  const toolAgents = catalog.data?.profiles.filter((p) => p.grant.enabled).map((p) => p.agent) ?? []
  const names = [...new Set([...board.policy.allowed_agents, ...toolAgents])]
  const missing = dialog === 'issue' && role === 'operator' && Boolean(agent) && !names.includes(agent)
  const [ttl, setTtl] = useState(86400)
  const [secret, setSecret] = useState('')
  const session = dialog !== 'issue' && dialog.kind === 'session'
  const valid = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(subject)
  function submit() {
    void act(async () => {
      if (dialog === 'issue') {
        const key = await request<{ token: string }>('/v1/tokens', 'POST', {
          role,
          subject,
          agent: role === 'operator' && agent ? agent : null,
          ttl_seconds: ttl,
        })
        setSecret(key.token)
        created()
      } else {
        await request('/v1/tokens/' + dialog.id, 'DELETE')
        notify(session ? '已结束登录会话。' : '访问令牌已撤销。')
        close()
      }
      void refresh()
    })
  }
  return (
    <Modal
      title={dialog === 'issue' ? '创建访问令牌' : session ? '结束登录会话' : '撤销访问令牌'}
      onClose={() => {
        if (!busy) close()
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
            {subject && !valid && (
              <small className="red-text">使用字母或数字开头，只允许字母、数字、下划线、连字符和句点。</small>
            )}
            <div className="form-row">
              <label>
                角色
                <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
                  {(['viewer', 'operator', 'reviewer'] as const).map((item) => (
                    <option key={item} value={item}>
                      {roles[item]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                有效期
                <select value={ttl} onChange={(e) => setTtl(Number(e.target.value))}>
                  <option value={3600}>1 小时</option>
                  <option value={86400}>24 小时</option>
                  <option value={604800}>7 天</option>
                  <option value={2592000}>30 天</option>
                </select>
              </label>
            </div>
            {role === 'operator' && (
              <label>
                限制 Agent
                <select value={agent} onChange={(e) => setAgent(e.target.value)}>
                  {missing && (
                    <option value={agent} disabled>
                      {agent} · 已停用
                    </option>
                  )}
                  {names.map((name) => (
                    <option key={name} value={name}>
                      {name} ·{' '}
                      {board.policy.allowed_agents.includes(name)
                        ? toolAgents.includes(name)
                          ? '订单和会话'
                          : '订单'
                        : '会话'}
                    </option>
                  ))}
                  <option value="">不限制</option>
                </select>
              </label>
            )}
            {role === 'operator' && catalog.error && (
              <ErrorNote error={catalog.error} retry={() => void catalog.refetch()} />
            )}
            {missing && <Callout tone="warn">该授权已失效，请重新选择 Agent。</Callout>}
            <Callout>
              {role === 'operator' && agent
                ? '此令牌只允许指定 Agent 通过 SDK 或 API 调用，无法登录控制台。'
                : '此令牌可登录控制台。服务接入建议使用绑定单个 Agent 的操作员令牌。'}
            </Callout>
          </>
        ) : (
          <>
            <Fields
              rows={[
                ['主体', dialog.subject],
                ['权限', roles[dialog.role]],
                ['创建时间', clock(dialog.created_at, true)],
              ]}
            />
            <Callout tone="warn">
              {session ? '结束此会话后需重新通过企业身份登录。' : '撤销后，使用此令牌的请求将被拒绝。'}
              尚未派发的业务写入会重新检查凭据。此操作无法撤回。
            </Callout>
          </>
        )}
        {error != null && <ErrorNote error={error} />}
      </div>
      <footer className="modal-actions">
        <button className="btn" disabled={busy} onClick={close}>
          {secret ? '关闭' : '取消'}
        </button>
        {!secret && (
          <button
            className="btn primary"
            disabled={busy || missing || (dialog === 'issue' && !valid)}
            onClick={submit}
          >
            {dialog === 'issue' ? '确认创建' : session ? '确认结束' : '确认撤销'}
          </button>
        )}
      </footer>
    </Modal>
  )
}
