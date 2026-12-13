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
import { ApiError, hasBearer, queryClient, refresh, request, setBearer, useApi, useRealtime } from './api'
import { canSubmit, roles, shortId } from './format'
import type { Case, Me, Observation, Overview, Run } from './types'
import { Context, DialogSurface, ErrorNote, Fields, Loading, Logo, Modal, useAction } from './ui'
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
            <b>智能体运行控制台</b>
            <p>查看执行记录，审核工具请求，核验每一次操作。</p>
          </div>
        </div>
        <div className="login-entry">
          <Logo />
          <h1>登录控制台</h1>
          <p>使用企业身份或个人访问令牌登录工作区。</p>
          {config.data?.sso && (
            <a className="btn primary full" href="/auth/login">
              <Building2 size={17} />
              使用单点登录
            </a>
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void act(async () => {
                setBearer(value.trim())
                try {
                  const me = await request<Me>('/v1/me')
                  if (me.agent) throw Error('Agent 令牌只能通过 SDK 或 API 调用。')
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
              访问令牌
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
              登录
            </button>
          </form>
          <small>令牌仅保存在当前页面内存中，刷新页面后需重新登录。</small>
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
  const current = navigation.find((item) => item.id === (historical ? 'time' : page)) ?? navigation[0]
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
    const key = existing || crypto.randomUUID()
    if (!existing && !savePreference('bb:demo-key', key)) {
      // Reloading without a persistent idempotency key would enqueue a fresh request each time.
      setDemoReady(true)
      notify('浏览器无法保存演示标识，已跳过自动运行。你仍可手动新建任务。')
      return
    }
    void request<Run>('/v1/demo/start', 'POST', undefined, key)
      .then((run) => {
        savePreference('bb:demo-run', run.id)
        setPinned((current) => current ?? run.id)
        void refresh()
      })
      .catch(() => notify('启动演示失败，请使用新建任务重试。', true))
      .finally(() => setDemoReady(true))
  }, [board, me.mode, page, sessionHome, notify])
  if (!board)
    return (
      <div className="startup">
        <Logo />
        {overview.error ? (
          <ErrorNote error={overview.error} retry={() => void overview.refetch()} />
        ) : (
          <Loading text="正在连接运行时" />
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
      <Modal onClose={close} title="当前工作区">
        <div className="modal-content">
          <Fields
            rows={[
              ['组织', board.workspace],
              ['租户 ID', me.tenant],
              ['身份', me.subject],
              ['权限', roles[me.role]],
              ['执行目标', me.target === 'ledger' ? '本地业务账本' : me.target.split(':')[0].toUpperCase()],
              ['连接状态', live ? '在线' : '正在连接'],
              [
                '最近心跳',
                board.worker_seen ? new Date(board.worker_seen).toLocaleString('zh-CN') : '暂无执行器心跳',
              ],
              ['事件流', connection === 'live' ? '已连接' : '正在重连'],
              ['事件序号', '#' + board.cursor],
              ['策略版本', 'v' + board.revision],
            ]}
          />
          <div className="theme-choice">
            <b>界面外观</b>
            <div role="group" aria-label="界面外观" className="segmented">
              {(
                [
                  ['light', '浅色', Sun],
                  ['dark', '深色', Moon],
                  ['system', '跟随系统', Monitor],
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
            查看接入设置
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
        <button className="skip-main btn" onClick={() => content.current?.focus()}>
          跳至主要内容
        </button>
        {mobile ? (
          <DialogSurface label="工作区导航" className="nav-drawer" onClose={() => setMobile(false)}>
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
              <button
                type="button"
                className="workspace-switch"
                title={board.workspace}
                onClick={() => setModal({ type: 'workspace' })}
                aria-label={'当前工作区 ' + board.workspace}
              >
                <span>{board.workspace}</span>
                <ChevronDown size={13} />
              </button>
              {me.mode === 'demo' && <small>演示</small>}
            </div>
            <button
              className="icon-button mobile-only"
              aria-label="打开导航"
              aria-expanded={mobile}
              aria-haspopup="dialog"
              onClick={() => setMobile(true)}
            >
              <Menu size={21} />
            </button>
            <button
              className="icon-button collapse"
              aria-label={mini ? '展开导航' : '折叠导航'}
              aria-expanded={!mini}
              title={mini ? '展开导航' : '折叠导航'}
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
              <button
                onClick={() => setModal({ type: 'workspace' })}
                className={'live ' + (live ? '' : 'offline')}
                title={connection === 'live' ? 'SSE 已连接' : '事件流正在重连'}
              >
                <i aria-hidden />
                {live
                  ? '实时连接'
                  : connection === 'retry'
                    ? '正在重连'
                    : connection === 'connecting'
                      ? '连接中'
                      : '等待执行器'}
              </button>
              <button
                className="command"
                aria-label="搜索运行 K"
                aria-keyshortcuts="Control+K Meta+K"
                onClick={() => setModal({ type: 'search' })}
              >
                <Search size={16} />
                <span>搜索运行</span>
                <kbd aria-hidden="true">
                  <Command size={11} /> K
                </kbd>
              </button>
              <button
                type="button"
                className="icon-button theme-trigger"
                aria-label={dark ? '切换浅色外观' : '切换深色外观'}
                title={dark ? '切换浅色外观' : '切换深色外观'}
                onClick={() => choose(dark ? 'light' : 'dark')}
              >
                {dark ? <Sun size={17} /> : <Moon size={17} />}
              </button>
              {canSubmit(me.role) && (
                <button
                  className="btn primary"
                  onClick={() => (page === 'agents' || page === 'tools' || sessionHome ? launch() : create())}
                  disabled={board.policy.suspended}
                  aria-label={sessionHome ? '新建会话' : '新建任务'}
                >
                  <Plus size={17} />
                  <span>{sessionHome ? '新建会话' : '新建任务'}</span>
                </button>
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
                工作区已暂停执行，未写入的操作将被拦截。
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
                      key={hash}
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
                  <div className="ev-navigation" role="group" aria-label="评估类型">
                    <a
                      href="#lab"
                      aria-current={id !== 'sessions' && id !== 'decisions' ? 'page' : undefined}
                    >
                      <FlaskConical size={16} />
                      订单模型
                    </a>
                    <a href="#lab/sessions" aria-current={id === 'sessions' ? 'page' : undefined}>
                      <Layers size={16} />
                      会话回归
                    </a>
                    <a href="#lab/decisions" aria-current={id === 'decisions' ? 'page' : undefined}>
                      <GitFork size={16} />
                      模型对照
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
                <Loading text="正在准备本次演示订单" />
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
          <Modal title="开始使用 Blackbox" onClose={close}>
            <div className="modal-content guide">
              <div>
                <Activity />
                <span>
                  <strong>跟踪一次任务</strong>
                  <p>新建退款或订单查询，点击执行图的节点，查看真实输入、输出与策略依据。</p>
                </span>
              </div>
              <div>
                <Cpu />
                <span>
                  <strong>运行多步 Agent</strong>
                  <p>
                    在
                    <a href="#tools" onClick={close}>
                      工具中心
                    </a>
                    选择目标，用「预检与接入」查看首轮候选、审批要求和 SDK 示例。
                  </p>
                </span>
              </div>
              <div>
                <ShieldCheck />
                <span>
                  <strong>复核高风险操作</strong>
                  <p>
                    在
                    <a href="#approvals" onClick={close}>
                      审批中心
                    </a>
                    核对订单、库存或外部记录的版本与预期影响。审批通过后系统会再次校验。
                  </p>
                </span>
              </div>
              <div>
                <Layers />
                <span>
                  <strong>安全复测</strong>
                  <p>
                    在{' '}
                    <a href="#time" onClick={close}>
                      Time Machine
                    </a>{' '}
                    固定历史事件，到{' '}
                    <a href="#simulation" onClick={close}>
                      Simulation Lab
                    </a>{' '}
                    分支和注入故障，或将会话保存为
                    <a href="#lab/sessions" onClick={close}>
                      版本评估
                    </a>
                    用例。
                  </p>
                </span>
              </div>
              <div>
                <Keyboard />
                <span>
                  <strong>键盘操作</strong>
                  <p>
                    按 Ctrl 或 ⌘ 加 K 查找任务，Esc 关闭当前弹窗。在回放滑块上用方向键切换事件，Home 和 End
                    跳至首尾。
                  </p>
                </span>
              </div>
              {me.mode === 'demo' && canSubmit(me.role) && (
                <a className="btn primary" onClick={close} href="#simulation/drill">
                  <Radio size={16} /> 体验拦截与失联恢复
                </a>
              )}
              <a className="btn" onClick={close} href="#settings">
                <SquareTerminal size={16} />
                查看 API 与 SDK 接入方式
              </a>
            </div>
          </Modal>
        )}
        {notice && (
          <div className={'toast' + (notice.error ? ' error' : '')} role="status">
            {notice.error ? <TriangleAlert size={17} /> : <CheckCircle2 size={17} />}
            {notice.text}
            <button className="icon-button tiny" aria-label="关闭提示" onClick={() => setNotice(null)}>
              <Check size={13} />
            </button>
          </div>
        )}
      </div>
    </Context.Provider>
  )
}

export default function App() {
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
