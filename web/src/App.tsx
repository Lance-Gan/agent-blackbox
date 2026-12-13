import { tr, locale, useLocale } from './i18n'
import { LanguageButton, LanguageChoice } from './i18n/Language'
import { readPreference, savePreference } from './design/preferences'
import { SearchDialog } from './shell/SearchDialog'
import { OverviewSwitch } from './monitoring/Summary'
import { Navigation, navigation } from './shell/Navigation'
import { useAppearance } from './design/appearance'
import { PageBoundary } from './PageBoundary'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import {
  Activity,
  Cpu,
  Building2,
  Check,
  CheckCircle2,
  ChevronRight,
  ChevronDown,
  Command,
  FlaskConical,
  GitFork,
  Keyboard,
  KeyRound,
  Layers,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Radio,
  Search,
  ShieldCheck,
  SquareTerminal,
  TriangleAlert,
  Moon,
  Sun,
  Monitor,
} from 'lucide-react'
import {
  ApiError,
  demoKey,
  startDemo,
  hasBearer,
  queryClient,
  refresh,
  request,
  setBearer,
  useApi,
  useRealtime,
} from './api'
import { canSubmit, roles, shortId } from './format'
import type { Case, Me, Observation, Overview } from './types'
import {
  Context,
  DialogSurface,
  DialogTrigger,
  ErrorNote,
  Fields,
  Loading,
  Logo,
  Modal,
  useAction,
} from './ui'
import { CreateTask, ReplayDialog, ReviewDialog } from './actions'
import { OverviewPage, RunPage, RunsPage } from './overview'
import { Approvals, Audit, Policies } from './governance'
import { Settings } from './Settings'
import { Lab } from './lab'
import { OperationsPage } from './Operations'
const Experiments = lazy(() => import('./experiments/Experiments'))
const Benchmarks = lazy(() => import('./benchmarks/Benchmarks'))
const Machine = lazy(() => import('./time/Machine'))
const Simulation = lazy(() => import('./time/Lab'))

const LiveBoard = lazy(() => import('./runtime/LiveBoard'))
const Agents = lazy(() => import('./runtime/Agents'))
const Catalog = lazy(() => import('./runtime/Catalog'))
const Launch = lazy(() => import('./runtime/Launch'))

function Login({ retry }: { retry: () => void }) {
  const config = useApi<{ sso: boolean; demo: boolean }>('/auth/config')
  const [value, set] = useState('')
  const { act, busy, error } = useAction()
  return (
    <div className="login-shell">
      <main className="login-card">
        <div className="login-cover">
          <Logo />
          <svg className="login-print" viewBox="0 0 300 154" fill="none" aria-hidden>
            <path
              d="M0 77H48Q60 77 60 65V32Q60 20 72 20H104M48 77Q60 77 60 89V122Q60 134 72 134H104M120 20H150Q162 20 162 32V65Q162 77 174 77H214M120 134H150Q162 134 162 122V89Q162 77 174 77"
              stroke="currentColor"
            />
            <path d="M231 77H300" stroke="currentColor" strokeDasharray="3 4" />
            <g stroke="currentColor">
              <circle cx="112" cy="20" r="8" />
              <circle cx="112" cy="134" r="8" />
            </g>
            <path d="M215 58V96M223 58V96" stroke="var(--signal)" strokeWidth="3" />
          </svg>
          <div>
            <b>{tr('Agent runtime console')}</b>
            <p>{tr('Trace executions, review tool requests and verify outcomes.')}</p>
          </div>
        </div>
        <div className="login-entry">
          <LanguageButton />
          <Logo />
          <h1>{tr('Sign in to Blackbox')}</h1>
          <p>{tr('Use your organization account or a personal access token.')}</p>
          {config.data?.sso && (
            <a className="btn primary full" href="/auth/login">
              <Building2 size={17} />
              {tr('Continue with SSO')}
            </a>
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void act(async () => {
                setBearer(value.trim())
                try {
                  const me = await request<Me>('/v1/me')
                  if (me.agent) throw Error(tr('Agent tokens work only with the SDK or API.'))
                  queryClient.setQueryData(['/v1/me'], me)
                  retry()
                } catch (err) {
                  setBearer('')
                  throw err
                }
              })
            }}
          >
            <label>
              {tr('Access token')}
              <input
                type="password"
                placeholder="bb_…"
                value={value}
                required
                autoComplete="off"
                onChange={(e) => set(e.target.value)}
              />
            </label>
            {error != null && <ErrorNote error={error} />}
            <button disabled={busy} className="btn primary full">
              <KeyRound size={16} />
              {tr('Sign in')}
            </button>
          </form>
          <small>{tr("Your token stays in this tab's memory. Refreshing requires a new sign-in.")}</small>
        </div>
      </main>
    </div>
  )
}

type Dialog =
  | { type: 'create' | 'search' | 'help' | 'workspace' }
  | { type: 'review'; id: string }
  | { type: 'launch'; agent?: string; tool?: string }
  | { type: 'replay'; id: string; point: Observation }

function WorkspaceApp({ me, logout }: { me: Me; logout: () => void }) {
  // A list can replace its filters in place, then navigate back to its original hash.
  // A native navigation always opens a fresh list, even when that string is unchanged.
  const [{ hash, revision }, setRoute] = useState(() => ({
    hash: location.hash.slice(1) || 'overview',
    revision: 0,
  }))
  const [page, id] = hash.split('?')[0].split('/')
  const historical = page === 'time' || (page === 'runs' && !!id && hash.split('?')[0].endsWith('/replay'))
  const sessionHome = page === 'overview' && id === 'sessions'
  const current = navigation().find((item) => item.id === (historical ? 'time' : page)) ?? navigation()[0]
  const [modal, setModal] = useState<Dialog | null>(null)
  const [mobile, setMobile] = useState(false)
  const content = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (revision) heading.current?.focus({ preventScroll: true })
  }, [revision])
  useEffect(() => {
    if (!mobile) return
    const desktop = window.matchMedia('(min-width: 901px)')
    const resize = () => {
      if (desktop.matches) setMobile(false)
    }
    desktop.addEventListener('change', resize)
    return () => desktop.removeEventListener('change', resize)
  }, [mobile])
  const { theme, dark, choose } = useAppearance()
  const [mini, setMini] = useState(() => readPreference('bb:mini') === 'true')
  const [pinned, setPinned] = useState<string>()
  const [pendingCase, stageCase] = useState<Case>()
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const overview = useApi<Overview>('/v1/overview', true, 12_000)
  const board = overview.data
  const connection = useRealtime(board)
  const notify = useCallback((text: string, error = false) => {
    setNotice({ text, error })
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setNotice(null), 3800)
  }, [])
  useEffect(() => {
    const changed = () => {
      setMobile(false)
      if (location.hash !== '#lab') stageCase(undefined)
      const hash = location.hash.slice(1) || 'overview'
      setRoute((prev) => ({ hash, revision: prev.revision + 1 }))
      setModal(null)
      window.scrollTo(0, 0)
    }
    const hotkey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        if (!document.querySelector('dialog[open]')) setModal({ type: 'search' })
      }
    }
    window.addEventListener('hashchange', changed)
    window.addEventListener('keydown', hotkey)
    return () => {
      window.removeEventListener('hashchange', changed)
      window.removeEventListener('keydown', hotkey)
    }
  }, [])
  useEffect(() => {
    document.title = current.name + ' · Blackbox'
  }, [current])
  const welcome = useRef(false)
  const [demoReady, setDemoReady] = useState(me.mode !== 'demo')
  useEffect(() => {
    if (
      !board ||
      me.mode !== 'demo' ||
      welcome.current ||
      page !== 'overview' ||
      sessionHome ||
      board.policy.suspended
    )
      return
    welcome.current = true
    const seen = readPreference('bb:demo-run')
    if (seen && board.runs.some((r) => r.id === seen)) {
      setPinned((current) => current ?? seen)
      setDemoReady(true)
      return
    }
    // The overview is bounded. Reuse the same key to recover this browser's
    // own sample even if it has moved beyond the most recent page.
    const existing = readPreference('bb:demo-key')
    const key = existing || demoKey()
    if (!existing && !savePreference('bb:demo-key', key)) {
      // Reloading without a persistent idempotency key would enqueue a fresh request each time.
      setDemoReady(true)
      notify(
        tr(
          'Your browser could not store the demo ID. Automatic launch was skipped. You can still start a run manually.',
        ),
      )
      return
    }
    void startDemo(key)
      .then((run) => {
        savePreference('bb:demo-run', run.id)
        setPinned((current) => current ?? run.id)
        void refresh()
      })
      .catch(() => notify(tr('The demo could not start. Use New run to retry.'), true))
      .finally(() => setDemoReady(true))
  }, [board, me.mode, page, sessionHome, notify])
  if (!board)
    return (
      <div className="startup">
        <Logo />
        {overview.error ? (
          <ErrorNote error={overview.error} retry={() => void overview.refetch()} />
        ) : (
          <Loading text={tr('Connecting to the runtime')} />
        )}
      </div>
    )
  function select(runId: string) {
    setModal(null)
    setPinned(runId)
    if (page !== 'overview' || sessionHome) location.hash = 'runs/' + runId
    else window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  const live =
    connection === 'live' && Boolean(board.worker_seen) && board.now - (board.worker_seen ?? 0) < 60_000
  const launch = (agent?: string, tool?: string) => setModal({ type: 'launch', agent, tool })
  const create = () => setModal({ type: 'create' })
  const pendingCount = board.pending_count + board.session_pending
  const close = () => setModal(null)
  const workspace = () => {
    return (
      <Modal onClose={close} title={tr('Current workspace')}>
        <div className="modal-content">
          <Fields
            rows={[
              [tr('Organization'), board.workspace],
              [tr('Tenant ID'), me.tenant],
              [tr('Identity'), me.subject],
              [tr('Role'), roles()[me.role]],
              [
                tr('Execution target'),
                me.target === 'ledger' ? tr('Local ledger') : me.target.split(':')[0].toUpperCase(),
              ],
              [tr('Connection'), live ? tr('Online') : tr('Connecting')],
              [
                tr('Last heartbeat'),
                board.worker_seen
                  ? new Date(board.worker_seen).toLocaleString(locale())
                  : tr('No worker heartbeat yet'),
              ],
              [tr('Event stream'), connection === 'live' ? tr('Connected') : tr('Reconnecting')],
              [tr('Event number'), '#' + board.cursor],
              [tr('Policy version'), 'v' + board.revision],
            ]}
          />
          <LanguageChoice />
          <div className="theme-choice">
            <b>{tr('Appearance')}</b>
            <div role="group" aria-label={tr('Appearance')} className="segmented">
              {(
                [
                  ['light', tr('Light'), Sun],
                  ['dark', tr('Dark'), Moon],
                  ['system', tr('System'), Monitor],
                ] as const
              ).map(([key, label, Icon]) => (
                <button key={key} type="button" aria-pressed={theme === key} onClick={() => choose(key)}>
                  <Icon size={15} />
                  {label}
                </button>
              ))}
            </div>
          </div>
          <a href="#settings" onClick={close} className="btn">
            {tr('Open connection settings')}
            <ChevronRight size={15} />
          </a>
        </div>
      </Modal>
    )
  }
  const sidebar = (
    <Navigation
      current={current.id}
      pendingCount={pendingCount}
      me={me}
      workspace={board.workspace}
      close={() => setMobile(false)}
      showWorkspace={() => setModal({ type: 'workspace' })}
      help={() => setModal({ type: 'help' })}
      logout={logout}
    />
  )
  return (
    <Context.Provider
      value={{
        me,
        board,
        notify,
        select,
        create,
        launch,
        review: (key) => setModal({ type: 'review', id: key }),
        replay: (key, point) => setModal({ type: 'replay', id: key, point }),
      }}
    >
      <div className={'app' + (mini ? ' mini' : '')}>
        {/* Keep the skip action in the Tab order when WebKit skips implicit button stops. */}
        <button type="button" className="skip-main btn" tabIndex={0} onClick={() => content.current?.focus()}>
          {tr('Skip to main content')}
        </button>
        {mobile ? (
          <DialogSurface
            label={tr('Workspace navigation')}
            className="nav-drawer"
            onClose={() => setMobile(false)}
          >
            {sidebar}
          </DialogSurface>
        ) : (
          sidebar
        )}
        <div className="workspace">
          <header className="topbar">
            <div className="workspace-path">
              <a href="#overview" className="product-name">
                Blackbox
              </a>
              <span aria-hidden className="path-slash">
                /
              </span>
              <DialogTrigger
                className="workspace-switch"
                title={board.workspace}
                open={() => setModal({ type: 'workspace' })}
                aria-label={tr('Workspace · ') + board.workspace}
              >
                <span>{board.workspace}</span>
                <ChevronDown size={13} />
              </DialogTrigger>
              {me.mode === 'demo' && <small>{tr('Demo')}</small>}
            </div>
            <DialogTrigger
              className="icon-button mobile-only"
              aria-label={tr('Open navigation')}
              aria-expanded={mobile}

              open={() => setMobile(true)}
            >
              <Menu size={21} />
            </DialogTrigger>
            <button
              className="icon-button collapse"
              aria-label={mini ? tr('Expand navigation') : tr('Collapse navigation')}
              aria-expanded={!mini}
              title={mini ? tr('Expand navigation') : tr('Collapse navigation')}
              onClick={() => {
                setMini(!mini)
                savePreference('bb:mini', String(!mini))
              }}
            >
              {mini ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
            </button>
            <div className="page-heading">
              <span className="crumb">
                {current.group}
                <span aria-hidden>/</span>
              </span>
              <h1 ref={heading} tabIndex={-1}>
                {current.name}
              </h1>
              {id && ['runs', 'agents'].includes(page) && (
                <>
                  <ChevronRight size={16} />
                  <code>{shortId(id)}</code>
                </>
              )}
            </div>
            <div className="top-actions">
              <DialogTrigger
                open={() => setModal({ type: 'workspace' })}
                className={'live ' + (live ? '' : 'offline')}
                title={connection === 'live' ? tr('SSE connected') : tr('Reconnecting to the event stream')}
              >
                <i aria-hidden />
                {live
                  ? tr('Live')
                  : connection === 'retry'
                    ? tr('Reconnecting')
                    : connection === 'connecting'
                      ? tr('Connecting…')
                      : tr('Waiting for worker')}
              </DialogTrigger>
              <DialogTrigger
                className="command"
                aria-label={tr('Find runs K')}
                aria-keyshortcuts="Control+K Meta+K"
                open={() => setModal({ type: 'search' })}
              >
                <Search size={16} />
                <span>{tr('Find runs')}</span>
                <kbd aria-hidden="true">
                  <Command size={11} /> K
                </kbd>
              </DialogTrigger>
              <LanguageButton />
              <button
                type="button"
                className="icon-button theme-trigger"
                aria-label={dark ? tr('Switch to light mode') : tr('Switch to dark mode')}
                title={dark ? tr('Switch to light mode') : tr('Switch to dark mode')}
                onClick={() => choose(dark ? 'light' : 'dark')}
              >
                {dark ? <Sun size={17} /> : <Moon size={17} />}
              </button>
              {canSubmit(me.role) && (
                <DialogTrigger
                  className="btn primary"
                  open={() => (page === 'agents' || page === 'tools' || sessionHome ? launch() : create())}
                  disabled={board.policy.suspended}
                  aria-label={sessionHome ? tr('New session') : tr('New run')}
                >
                  <Plus size={17} />
                  <span>{sessionHome ? tr('New session') : tr('New run')}</span>
                </DialogTrigger>
              )}
            </div>
          </header>
          <main
            ref={content}
            className="content"
            data-view={current.id}
            data-scope={sessionHome ? 'sessions' : undefined}
            tabIndex={-1}
          >
            {board.policy.suspended && (
              <a href="#policies" className="alert warn">
                <TriangleAlert size={17} />
                {tr('Execution is paused in this workspace. Pending writes will be blocked.')}
                <ChevronRight size={14} />
              </a>
            )}
            {overview.isError && <ErrorNote error={overview.error} retry={() => void overview.refetch()} />}
            {page === 'overview' && <OverviewSwitch sessions={sessionHome} />}
            <PageBoundary key={page + '/' + (id ?? '')}>
              {sessionHome ? (
                <Suspense fallback={<Loading />}>
                  <LiveBoard query={hash.split('?')[1] ?? ''} />
                </Suspense>
              ) : historical || page === 'simulation' ? (
                <Suspense fallback={<Loading />}>
                  {historical ? (
                    <Machine
                      key={revision}
                      onPrepare={(item) => {
                        stageCase(item)
                        location.hash = 'lab'
                      }}
                    />
                  ) : (
                    <Simulation key={hash} />
                  )}
                </Suspense>
              ) : page === 'runs' ? (
                id ? (
                  <RunPage
                    id={id}
                    key={id}
                    onPrepare={(item) => {
                      stageCase(item)
                      location.hash = 'lab'
                    }}
                  />
                ) : (
                  <RunsPage key={revision} />
                )
              ) : page === 'agents' || page === 'tools' ? (
                <Suspense fallback={<Loading />}>
                  {page === 'agents' ? <Agents key={revision} id={id} /> : <Catalog id={id} />}
                </Suspense>
              ) : page === 'operations' ? (
                <OperationsPage scope={id} />
              ) : page === 'approvals' ? (
                <Approvals />
              ) : page === 'policies' ? (
                <Policies />
              ) : page === 'lab' ? (
                <>
                  <div className="ev-navigation" role="group" aria-label={tr('Evaluation type')}>
                    <a
                      href="#lab"
                      aria-current={id !== 'sessions' && id !== 'decisions' ? 'page' : undefined}
                    >
                      <FlaskConical size={16} />
                      {tr('Order models')}
                    </a>
                    <a href="#lab/sessions" aria-current={id === 'sessions' ? 'page' : undefined}>
                      <Layers size={16} />
                      {tr('Session regression')}
                    </a>
                    <a href="#lab/decisions" aria-current={id === 'decisions' ? 'page' : undefined}>
                      <GitFork size={16} />
                      {tr('Model comparison')}
                    </a>
                  </div>
                  {id === 'decisions' ? (
                    <Suspense fallback={<Loading />}>
                      <Benchmarks key={hash} />
                    </Suspense>
                  ) : id === 'sessions' ? (
                    <Suspense fallback={<Loading />}>
                      <Experiments key={hash} />
                    </Suspense>
                  ) : (
                    <Lab incoming={pendingCase} />
                  )}
                </>
              ) : page === 'audit' ? (
                <Audit />
              ) : page === 'settings' ? (
                <Settings />
              ) : page === 'overview' && !board.policy.suspended && !demoReady && !pinned ? (
                <Loading text={tr('Preparing your demo order')} />
              ) : (
                <OverviewPage pinned={pinned} setPinned={setPinned} />
              )}
            </PageBoundary>
          </main>
        </div>
        {modal?.type === 'launch' && (
          <PageBoundary close={close}>
            <Suspense fallback={<Loading />}>
              <Launch close={close} agent={modal.agent} tool={modal.tool} />
            </Suspense>
          </PageBoundary>
        )}
        {modal?.type === 'create' && <CreateTask close={close} />}
        {modal?.type === 'review' && <ReviewDialog id={modal.id} close={close} />}
        {modal?.type === 'replay' && <ReplayDialog id={modal.id} point={modal.point} close={close} />}
        {modal?.type === 'search' && <SearchDialog close={close} />}
        {modal?.type === 'workspace' && workspace()}
        {modal?.type === 'help' && (
          <Modal title={tr('Get started with Blackbox')} onClose={close}>
            <div className="modal-content guide">
              <div>
                <Activity />
                <span>
                  <strong>{tr('Trace a run')}</strong>
                  <p>
                    {tr(
                      'Start a refund or look up an order. Select a node to inspect the inputs, outputs and policy decision.',
                    )}
                  </p>
                </span>
              </div>
              <div>
                <Cpu />
                <span>
                  <strong>{tr('Run a multistep agent')}</strong>
                  <p>
                    {tr('In ')}
                    <a href="#tools" onClick={close}>
                      {tr('Tool catalog')}
                    </a>
                    {tr(
                      ', choose a target. Open Preflight & integration to see the first tool choices, approval rules and SDK examples.',
                    )}
                  </p>
                </span>
              </div>
              <div>
                <ShieldCheck />
                <span>
                  <strong>{tr('Review high-risk actions')}</strong>
                  <p>
                    {tr('In ')}
                    <a href="#approvals" onClick={close}>
                      {tr('Approvals')}
                    </a>
                    {tr(
                      'Check the version and projected effect on the order, stock or external record. The runtime checks again after approval.',
                    )}
                  </p>
                </span>
              </div>
              <div>
                <Layers />
                <span>
                  <strong>{tr('Retest safely')}</strong>
                  <p>
                    {tr('In ')}{' '}
                    <a href="#time" onClick={close}>
                      Time Machine
                    </a>{' '}
                    {tr('Pin an event, then open ')}{' '}
                    <a href="#simulation" onClick={close}>
                      Simulation Lab
                    </a>{' '}
                    {tr(' to fork the session and inject faults. You can also save the session as a ')}
                    <a href="#lab/sessions" onClick={close}>
                      {tr('regression')}
                    </a>
                    {tr(' case.')}
                  </p>
                </span>
              </div>
              <div>
                <Keyboard />
                <span>
                  <strong>{tr('Keyboard controls')}</strong>
                  <p>
                    {tr(
                      'Press Ctrl or ⌘ + K to search. Esc closes the current dialog. On the replay slider, use the arrow keys to move between events and Home or End to jump to either end.',
                    )}
                  </p>
                </span>
              </div>
              {me.mode === 'demo' && canSubmit(me.role) && (
                <a className="btn primary" onClick={close} href="#simulation/drill">
                  <Radio size={16} />
                  {tr(' Try interception and worker recovery')}
                </a>
              )}
              <a className="btn" onClick={close} href="#settings">
                <SquareTerminal size={16} />
                {tr('Explore the API and SDKs')}
              </a>
            </div>
          </Modal>
        )}
        {notice && (
          <div className={'toast' + (notice.error ? ' error' : '')} role="status">
            {notice.error ? <TriangleAlert size={17} /> : <CheckCircle2 size={17} />}
            {notice.text}
            <button
              className="icon-button tiny"
              aria-label={tr('Dismiss notice')}
              onClick={() => setNotice(null)}
            >
              <Check size={13} />
            </button>
          </div>
        )}
      </div>
    </Context.Provider>
  )
}

export default function App() {
  // Rerender the existing tree so locale changes preserve focus, drafts, identity and query data.
  useLocale()
  const session = useApi<Me>('/v1/me')
  const logout = useCallback(async () => {
    if (!hasBearer() && session.data?.mode !== 'demo')
      await request('/auth/logout', 'POST').catch(() => undefined)
    setBearer('')
    queryClient.clear()
    window.location.replace(window.location.pathname)
  }, [session.data])
  useEffect(() => {
    function invalid() {
      setBearer('')
      queryClient.clear()
      window.location.reload()
    }
    window.addEventListener('blackbox:revoked', invalid)
    return () => window.removeEventListener('blackbox:revoked', invalid)
  }, [])
  if (session.isPending)
    return (
      <div className="startup">
        <Logo />
        <Loading />
      </div>
    )
  if (session.error && (!(session.error instanceof ApiError) || session.error.status !== 401))
    return (
      <div className="startup">
        <Logo />
        <ErrorNote error={session.error} retry={() => void session.refetch()} />
      </div>
    )
  if (!session.data) return <Login retry={() => void session.refetch()} />
  return <WorkspaceApp me={session.data} logout={logout} />
}
