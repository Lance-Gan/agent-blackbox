import { byLocale, tr } from '../i18n'
import { useRef, useEffect } from 'react'
import {
  Boxes,
  Bot,
  BookOpen,
  CircleHelp,
  ChartNoAxesCombined,
  FlaskConical,
  GitFork,
  Inbox,
  History,
  LogOut,
  PanelsTopLeft,
  Rows3,
  ShieldHalf,
  Settings,
  X,
} from 'lucide-react'
import type { Me } from '../types'
import { Logo } from '../ui'
import { Mark } from './Marks'
import { roles } from '../format'

export const navigation = byLocale(() => [
  {
    id: 'overview',
    short: tr('Overview'),
    name: tr('Runtime overview'),
    icon: PanelsTopLeft,
    group: tr('Monitoring'),
  },
  { id: 'runs', short: tr('Runs'), name: tr('Run history'), icon: Rows3, group: tr('Monitoring') },
  {
    id: 'operations',
    short: tr('Insights'),
    name: tr('Run insights'),
    icon: ChartNoAxesCombined,
    group: tr('Monitoring'),
  },
  { id: 'agents', short: tr('Agents'), name: tr('Agent Runtime'), icon: Bot, group: tr('Agents & tools') },
  { id: 'tools', short: tr('Tools'), name: tr('Tool catalog'), icon: Boxes, group: tr('Agents & tools') },
  { id: 'approvals', short: tr('Reviews'), name: tr('Approvals'), icon: Inbox, group: tr('Governance') },
  { id: 'policies', short: tr('Policy'), name: tr('Policies'), icon: ShieldHalf, group: tr('Governance') },
  { id: 'audit', short: tr('Audit'), name: tr('Audit log'), icon: BookOpen, group: tr('Governance') },
  {
    id: 'time',
    short: tr('Replay'),
    name: 'Time Machine',
    icon: History,
    group: tr('Testing & verification'),
  },
  {
    id: 'simulation',
    short: tr('Simulate'),
    name: 'Simulation Lab',
    icon: GitFork,
    group: tr('Testing & verification'),
  },
  {
    id: 'lab',
    short: tr('Evals'),
    name: tr('Evaluation Lab'),
    icon: FlaskConical,
    group: tr('Testing & verification'),
  },
  {
    id: 'settings',
    short: tr('Settings'),
    name: tr('Integrations'),
    icon: Settings,
    group: tr('Administration'),
  },
])

export function Navigation({
  current,
  me,
  workspace,
  close,
  showWorkspace,
  help,
  logout,
  pendingCount,
}: {
  current: string
  me: Me
  workspace: string
  close: () => void
  showWorkspace: () => void
  help: () => void
  logout: () => void
  pendingCount: number
}) {
  const initials = me.mode === 'demo' ? 'AD' : Array.from(me.subject).slice(0, 2).join('').toUpperCase()
  const owner = useRef<HTMLElement>(null)
  useEffect(() => {
    const nav = owner.current
    const item = nav?.querySelector<HTMLElement>('a[aria-current="page"]')
    if (!item || !nav || !nav.clientHeight) return
    const { top, bottom } = nav.getBoundingClientRect()
    const bounds = item.getBoundingClientRect()
    if (bounds.top < top || bounds.bottom > bottom)
      nav.scrollTop += bounds.top - top - (nav.clientHeight - bounds.height) / 2
  }, [current])
  return (
    <aside className="side" aria-label={tr('Workspace navigation')}>
      <div className="brand-row">
        <Logo onSelect={close} />
        <button className="icon-button mobile-only" aria-label={tr('Close navigation')} onClick={close}>
          <X size={18} />
        </button>
      </div>
      <button className="mobile-workspace" onClick={showWorkspace}>
        <span className="side-value" title={workspace}>
          {workspace}
        </span>
        <small>{me.mode === 'demo' ? tr('Demo workspace') : tr('Organization workspace')}</small>
      </button>
      <nav ref={owner} aria-label={tr('Main navigation')}>
        {navigation().map((item, i) => (
          <div key={item.id} className={item.id === 'settings' ? 'nav-item nav-admin' : 'nav-item'}>
            {navigation()[i - 1]?.group !== item.group && <small className="nav-group">{item.group}</small>}
            <div className="nav-link">
              <a
                href={'#' + item.id}
                onClick={close}
                className={current === item.id ? 'active' : ''}
                aria-current={current === item.id ? 'page' : undefined}
                aria-label={
                  item.name +
                  (item.name.includes(item.short) ? '' : ' · ' + item.short) +
                  (item.id === 'approvals' && pendingCount ? ' ' + pendingCount + tr(' pending') : '')
                }
                title={item.name}
              >
                <Mark id={item.id} />
                <span className="dock-label">{item.short}</span>
                <span className="long-label">{item.name}</span>
              </a>
              {item.id === 'approvals' && pendingCount > 0 && <b aria-hidden="true">{pendingCount}</b>}
            </div>
          </div>
        ))}
      </nav>
      <div className="side-tail">
        <button className="side-help" onClick={help} title={tr('Help')} aria-label={tr('Help')}>
          <CircleHelp size={18} />
          <span>{tr('Help')}</span>
        </button>
        <div className="profile">
          <button
            className="avatar"
            aria-label={initials + tr(' · Show identity')}
            title={tr('View identity')}
            onClick={showWorkspace}
          >
            {initials}
          </button>
          <span>
            <span className="side-value" title={me.subject}>
              {me.mode === 'demo' ? tr('Demo administrator') : me.subject}
            </span>
            <small>{me.mode === 'demo' ? 'Administrator' : roles()[me.role]}</small>
          </span>
          {me.mode !== 'demo' && (
            <button
              className="icon-button logout"
              onClick={logout}
              title={tr('Sign out')}
              aria-label={tr('Sign out')}
            >
              <LogOut size={17} />
            </button>
          )}
        </div>
      </div>
    </aside>
  )
}
