import { tr, phrase } from './i18n'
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
          <h2>{tr('Integrate a multistep agent')}</h2>
          <p>
            {tr(
              'Generate a request from tool contracts. Check dependencies, approvals and budgets, then download JSON and SDK examples from preflight.',
            )}
          </p>
        </div>
        <div>
          <a className="btn" href="#tools">
            {tr('Browse tools')}
          </a>
          {canSubmit(me.role) && (
            <button
              className="btn primary"
              type="button"
              onClick={() => launch(demo ? 'stock-reader' : undefined, demo ? 'inventory.check' : undefined)}
            >
              {tr('Configure & preview ')}
              <ArrowRight size={15} />
            </button>
          )}
        </div>
      </section>
      <div className="governance-grid">
        <section className="panel pad">
          <h2>
            <SquareTerminal size={18} />
            {tr('Developer setup')}
          </h2>
          <p className="subtext">
            {demo
              ? tr(
                  'The order example requests a ¥5,000 refund on the local ledger. Reuse the idempotency key when retrying.',
                )
              : snippet.label === 'MCP'
                ? tr('Start a read-only stdio server with a token scoped to one agent.')
                : tr(
                    'Replace the example order ID with an authorized order. Use an operator token for a read-only lookup.',
                  )}
          </p>
          <div className="api-address">
            <small>{tr('Service URL')}</small>
            <code>{location.origin}</code>
            <CopyButton value={location.origin} label={tr('Copy service URL')} />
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
            {tr('OpenAPI schema')}
            <ArrowUpRight size={13} />
          </a>
        </section>
        <section className="panel pad">
          <h2>
            <LockKeyhole size={18} />
            {tr('Environment details')}
          </h2>
          <Fields
            rows={[
              [tr('Organization'), board.workspace],
              [tr('Tenant ID'), me.tenant],
              [tr('Runtime version'), me.version ?? tr('Unavailable from server')],
              [tr('Deployment mode'), me.mode === 'demo' ? tr('Demo environment') : tr('Self-hosted')],
              [tr('Current role'), roles()[me.role]],
              [
                tr('Business connection'),
                me.target === 'ledger' ? tr('Local demo ledger') : me.target.split(':')[0].toUpperCase(),
              ],
              [tr('Order planner'), me.remote_model ?? tr('Local classifier v2')],
              [tr('Single sign-on'), me.sso ? tr('OIDC configured') : tr('Not configured')],
              [
                tr('Worker heartbeat'),
                board.worker_seen ? clock(board.worker_seen, true) : tr('None received'),
              ],
            ]}
          />
          {me.remote_model ? (
            <ReleaseNotice />
          ) : (
            <Callout>
              {me.mode === 'demo'
                ? tr('Demo workspaces disable external business connections, paid models and token issuance.')
                : tr('Model, gateway and webhook endpoints are configured at deployment.')}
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
  if (!state) return <Callout>{tr('Checking release criteria')}</Callout>
  return (
    <Callout tone={state.state === 'approved' ? 'success' : 'warn'}>
      <strong>
        {state.state === 'approved'
          ? tr('Remote model passed release checks')
          : state.state === 'open'
            ? tr('Remote model checks optional')
            : tr('Remote model paused')}
      </strong>
      {state.reason && <div>{explain(state.reason)}</div>}
      {state.failed_checks?.length ? (
        <div>
          {tr('Failed · ')}
          {state.failed_checks.join(tr(', '))}
        </div>
      ) : null}
      {state.pin && (
        <div title={state.pin.event_hash}>
          {tr('Evaluation ')}
          {shortId(state.pin.evaluation_id)}
          {state.expires_at ? ' · ' + phrase('Expires {0}', clock(state.expires_at, true)) : ''}
        </div>
      )}
      {!state.required && state.state === 'open' && (
        <div>{tr('You can require a reviewed evaluation in the deployment configuration.')}</div>
      )}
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
    <section className="panel" aria-label={tr('Credentials')}>
      <header className="panel-head wrap">
        <h2>
          <KeyRound size={17} />
          {tr('Credentials')}
        </h2>
        <div className="segmented">
          {(['token', 'session'] as const).map((k) => (
            <button key={k} aria-pressed={kind === k} onClick={() => reset(k)}>
              {k === 'token' ? tr('Access token') : tr('Sign-in sessions')}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <div className="search-field">
          <Search size={15} />
          <input
            aria-label={tr('Filter by subject')}
            placeholder={tr('Search subject ID')}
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
          aria-label={tr('Credential status')}
          value={state}
          onChange={(e) => {
            setState(e.target.value)
            setOffset(0)
          }}
        >
          <option value="">{tr('Any status')}</option>
          <option value="active">{tr('Active')}</option>
          <option value="expired">{tr('Expired')}</option>
          <option value="revoked">{tr('Revoked')}</option>
        </select>
        {!session && (
          <button className="btn compact" onClick={() => setDialog('issue')}>
            <Plus size={15} />
            {tr('Create token')}
          </button>
        )}
      </header>
      {tokens.error ? (
        <ErrorNote error={tokens.error} retry={() => void tokens.refetch()} />
      ) : tokens.isPending ? (
        <Loading />
      ) : !rows.length ? (
        <Empty title={session ? tr('No sign-in sessions found') : tr('No access tokens found')} />
      ) : (
        <div className="scroll-table">
          <table>
            <thead>
              <tr>
                <th>{tr('Principal')}</th>
                <th>{tr('Role')}</th>
                {!session && <th>{tr('Bound agent')}</th>}
                <th>{tr('Created')}</th>
                <th>{tr('Expiration')}</th>
                <th>{tr('Action')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => (
                <tr key={item.id}>
                  <td>
                    <div className="key-subject">
                      <span title={item.subject}>{item.subject}</span>
                      <CopyButton value={item.subject} label={tr('Copy subject ID')} />
                    </div>
                    <small className="table-detail" title={item.id}>
                      {shortId(item.id)}
                    </small>
                  </td>
                  <td>{roles()[item.role]}</td>
                  {!session && <td>{item.agent ?? '—'}</td>}
                  <td>{clock(item.created_at, true)}</td>
                  <td>{item.expires_at ? clock(item.expires_at, true) : tr('Not set')}</td>
                  <td>
                    {item.revoked_at ? (
                      tr('Revoked')
                    ) : item.expires_at && item.expires_at <= board.now ? (
                      tr('Expired')
                    ) : item.current ? (
                      <span className="badge green">{tr('Current sign-in')}</span>
                    ) : (
                      <button className="text-button red-text" onClick={() => setDialog(item)}>
                        {session ? tr('End session') : tr('Revoke')}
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
        notify(session ? tr('Sign-in session ended.') : tr('Access token revoked.'))
        close()
      }
      void refresh()
    })
  }
  return (
    <Modal
      title={
        dialog === 'issue'
          ? tr('Access token issued')
          : session
            ? tr('Sign-in session ended')
            : tr('Revoke token')
      }
      onClose={() => {
        if (!busy) close()
      }}
    >
      <div className="modal-content">
        {secret ? (
          <>
            <Callout tone="warn">{tr('Shown once. Save this token in a secret manager now.')}</Callout>
            <div className="secret">
              <code>{secret}</code>
              <CopyButton value={secret} />
            </div>
          </>
        ) : dialog === 'issue' ? (
          <>
            <label>
              {tr('Subject ID')}
              <input
                value={subject}
                maxLength={64}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="service-refund"
              />
            </label>
            {subject && !valid && (
              <small className="red-text">
                {tr('Start with a letter or digit. Use only letters, digits, underscores, hyphens and dots.')}
              </small>
            )}
            <div className="form-row">
              <label>
                {tr('Access role')}
                <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
                  {(['viewer', 'operator', 'reviewer'] as const).map((item) => (
                    <option key={item} value={item}>
                      {roles()[item]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {tr('Lifetime')}
                <select value={ttl} onChange={(e) => setTtl(Number(e.target.value))}>
                  <option value={3600}>{tr('1 hour')}</option>
                  <option value={86400}>{tr('24 hours')}</option>
                  <option value={604800}>{tr('7 days')}</option>
                  <option value={2592000}>{tr('30 days')}</option>
                </select>
              </label>
            </div>
            {role === 'operator' && (
              <label>
                {tr('Restrict to agent')}
                <select value={agent} onChange={(e) => setAgent(e.target.value)}>
                  {missing && (
                    <option value={agent} disabled>
                      {agent}
                      {tr(' · Disabled')}
                    </option>
                  )}
                  {names.map((name) => (
                    <option key={name} value={name}>
                      {name} ·{' '}
                      {board.policy.allowed_agents.includes(name)
                        ? toolAgents.includes(name)
                          ? tr('Orders & sessions')
                          : tr('Order')
                        : tr('Session')}
                    </option>
                  ))}
                  <option value="">{tr('Unrestricted')}</option>
                </select>
              </label>
            )}
            {role === 'operator' && catalog.error && (
              <ErrorNote error={catalog.error} retry={() => void catalog.refetch()} />
            )}
            {missing && <Callout tone="warn">{tr('This grant expired. Choose an agent again.')}</Callout>}
            <Callout>
              {role === 'operator' && agent
                ? tr(
                    'Only the specified agent can use this token through the SDK or API. Console access is disabled.',
                  )
                : tr(
                    'This token allows console access. For integrations, use an operator token scoped to one agent.',
                  )}
            </Callout>
          </>
        ) : (
          <>
            <Fields
              rows={[
                [tr('Principal'), dialog.subject],
                [tr('Role'), roles()[dialog.role]],
                [tr('Created'), clock(dialog.created_at, true)],
              ]}
            />
            <Callout tone="warn">
              {session
                ? tr('Ending this session requires signing in through your organization again.')
                : tr('Requests using this token will be denied.')}
              {tr(
                'The gateway checks credentials before dispatching pending writes. This action cannot be undone.',
              )}
            </Callout>
          </>
        )}
        {error != null && <ErrorNote error={error} />}
      </div>
      <footer className="modal-actions">
        <button className="btn" disabled={busy} onClick={close}>
          {secret ? tr('Close') : tr('Cancel')}
        </button>
        {!secret && (
          <button
            className="btn primary"
            disabled={busy || missing || (dialog === 'issue' && !valid)}
            onClick={submit}
          >
            {dialog === 'issue'
              ? tr('Confirm creation')
              : session
                ? tr('Confirm end')
                : tr('Confirm revocation')}
          </button>
        )}
      </footer>
    </Modal>
  )
}
