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

export const navigation = [
  { id: 'overview', short: '总览', name: '运行总览', icon: PanelsTopLeft, group: '运行监控' },
  { id: 'runs', short: '记录', name: '运行记录', icon: Rows3, group: '运行监控' },
  { id: 'operations', short: '洞察', name: '运行洞察', icon: ChartNoAxesCombined, group: '运行监控' },
  { id: 'agents', short: '运行时', name: 'Agent 运行时', icon: Bot, group: '智能体' },
  { id: 'tools', short: '工具', name: '工具中心', icon: Boxes, group: '智能体' },
  { id: 'approvals', short: '审批', name: '审批中心', icon: Inbox, group: '安全治理' },
  { id: 'policies', short: '策略', name: '安全策略', icon: ShieldHalf, group: '安全治理' },
  { id: 'audit', short: '审计', name: '审计日志', icon: BookOpen, group: '安全治理' },
  { id: 'time', short: '回放', name: 'Time Machine', icon: History, group: '测试与验证' },
  { id: 'simulation', short: '模拟', name: 'Simulation Lab', icon: GitFork, group: '测试与验证' },
  { id: 'lab', short: '评估', name: '评估实验室', icon: FlaskConical, group: '测试与验证' },
  { id: 'settings', short: '设置', name: '接入设置', icon: Settings, group: '系统管理' },
]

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
    <aside className="side" aria-label="工作区导航">
      <div className="brand-row">
        <Logo onSelect={close} />
        <button className="icon-button mobile-only" aria-label="关闭导航" onClick={close}>
          <X size={18} />
        </button>
      </div>
      <button className="mobile-workspace" onClick={showWorkspace}>
        <span className="side-value" title={workspace}>
          {workspace}
        </span>
        <small>{me.mode === 'demo' ? '演示工作区' : '企业工作区'}</small>
      </button>
      <nav ref={owner} aria-label="主导航">
        {navigation.map((item, i) => (
          <div key={item.id} className={item.id === 'settings' ? 'nav-item nav-admin' : 'nav-item'}>
            {navigation[i - 1]?.group !== item.group && <small className="nav-group">{item.group}</small>}
            <div className="nav-link">
              <a
                href={'#' + item.id}
                onClick={close}
                className={current === item.id ? 'active' : ''}
                aria-current={current === item.id ? 'page' : undefined}
                aria-label={
                  item.name +
                  (item.name.includes(item.short) ? '' : ' · ' + item.short) +
                  (item.id === 'approvals' && pendingCount ? ' ' + pendingCount + ' 条待审批' : '')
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
        <button className="side-help" onClick={help} title="使用帮助" aria-label="使用帮助">
          <CircleHelp size={18} />
          <span>使用帮助</span>
        </button>
        <div className="profile">
          <button
            className="avatar"
            aria-label={initials + ' · 查看当前身份'}
            title="查看当前身份"
            onClick={showWorkspace}
          >
            {initials}
          </button>
          <span>
            <span className="side-value" title={me.subject}>
              {me.mode === 'demo' ? '演示管理员' : me.subject}
            </span>
            <small>{me.mode === 'demo' ? 'Administrator' : roles[me.role]}</small>
          </span>
          {me.mode !== 'demo' && (
            <button className="icon-button logout" onClick={logout} title="退出" aria-label="退出">
              <LogOut size={17} />
            </button>
          )}
        </div>
      </div>
    </aside>
  )
}
