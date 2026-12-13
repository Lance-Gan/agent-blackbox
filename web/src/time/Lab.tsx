import { lazy, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ChevronRight,
  Check,
  Clock4,
  Download,
  FileClock,
  FlaskConical,
  GitBranch,
  GitCompareArrows,
  GitFork,
  Layers3,
  Play,
  Plus,
  ShieldCheck,
  Radio,
  SquareArrowOutUpRight,
} from 'lucide-react'
import { useApi } from '../api'
import { canSubmit, duration, faults, money, shortId, timeLabel, tools, verdicts } from '../format'
import { title, formatValue } from '../runtime/model'
import { SessionBadge } from '../runtime/Inbox'
import {
  Callout,
  CopyButton,
  Empty,
  ErrorNote,
  Json,
  Loading,
  Pager,
  StatusPill,
  exportJson,
  useWorkspace,
} from '../ui'
import { RecordingPicker } from './Home'
import { Trajectory } from './Blueprint'
import { atUrl, branchUrl, compareUrl, forkUrl, labError, simulations, sourceUrl, validId } from './model'
import Builder from './Builder'
import { Decisions } from './Decisions'
import type { Branch, BranchDetail, BranchKind } from '../../../sdk/typescript/src/simulation'
import type { Tool } from '../types'

const Drill = lazy(() => import('./Drill'))

function BranchBadge({ row }: { row: Branch }) {
  return row.status === 'awaiting_input' ? (
    <SessionBadge status="awaiting_input" />
  ) : (
    <StatusPill status={row.status} />
  )
}
function Decision({ row }: { row: Branch }) {
  return row.verdict ? (
    <span
      className={'badge ' + (row.verdict === 'deny' ? 'red' : row.verdict === 'approval' ? 'amber' : 'green')}
    >
      {verdicts[row.verdict]}
    </span>
  ) : (
    <span className="muted">无判定</span>
  )
}
function RecordName({ row }: { row: Branch }) {
  return (
    <div className="sl-name">
      <span>
        {row.kind === 'order' ? row.resource : row.agent} · #{row.event.sequence}
      </span>
      <b>{row.label}</b>
    </div>
  )
}
function BranchList({
  root,
  active,
  heading = '实验记录',
}: {
  root?: string
  active?: string
  heading?: string
}) {
  const [kind, setKind] = useState<BranchKind | ''>('')
  const [offset, setPage] = useState(0)
  const [picked, setPicked] = useState<{ id: string; hash: string }[]>([])
  const limit = 10
  const query = new URLSearchParams({ offset: String(offset), limit: String(limit + 1) })
  if (kind) query.set('kind', kind)
  if (root) query.set('root', root)
  const list = useApi<Branch[]>(simulations + '?' + query, true, 7500)
  const rows = list.data ?? []
  const mixed = new Set(picked.map((x) => x.hash)).size > 1
  const { me } = useWorkspace()
  return (
    <section className="panel sl-log">
      <header className="panel-head wrap">
        <h2>
          <GitBranch size={17} />
          {heading}
        </h2>
        {!root && (
          <div className="segmented" role="group" aria-label="分支类型">
            {(
              [
                ['', '全部'],
                ['order', '订单'],
                ['session', '会话'],
              ] as const
            ).map(([key, name]) => (
              <button
                key={key}
                aria-pressed={kind === key}
                onClick={() => {
                  setKind(key)
                  setPage(0)
                  setPicked([])
                }}
              >
                {name}
              </button>
            ))}
          </div>
        )}
        <span className="spacer" />
        {picked.length > 0 && (
          <button className="text-button muted" onClick={() => setPicked([])}>
            清空
          </button>
        )}
        <button
          className="btn compact"
          onClick={() => (location.hash = compareUrl(picked.map((x) => x.id)))}
          disabled={picked.length < 2}
        >
          <GitCompareArrows size={15} />
          对比分支 · {picked.length}/3
        </button>
      </header>
      {mixed && <Callout tone="warn">所选实验的输入或快照不同，结果差异会受到多项因素影响。</Callout>}
      {list.error ? (
        <ErrorNote error={list.error} retry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading />
      ) : !rows.length ? (
        <Empty title="没有符合条件的模拟分支">
          {canSubmit(me.role) && (
            <a href="#simulation/new" className="btn compact">
              从历史记录创建
            </a>
          )}
        </Empty>
      ) : (
        <div className="sl-rows">
          <div className="sl-list-head">
            <span>选择</span>
            <span>来源 / 分支</span>
            <span>规划版本 / 故障</span>
            <span>权限判定</span>
            <span>执行结果</span>
            <span>创建时间</span>
            <span />
          </div>
          {rows.slice(0, limit).map((row) => {
            const isChecked = picked.some((x) => x.id === row.id)
            const visible = root && row.depth > 1
            return (
              <div key={row.id} className={'sl-row' + (row.id === active ? ' active' : '')}>
                <label>
                  <input
                    type="checkbox"
                    aria-label={'对比 ' + row.label + ' ' + shortId(row.id)}
                    checked={isChecked}
                    disabled={!isChecked && picked.length === 3}
                    onChange={(e) =>
                      setPicked(
                        e.target.checked
                          ? [...picked, { id: row.id, hash: row.input_hash }]
                          : picked.filter((x) => x.id !== row.id),
                      )
                    }
                  />
                </label>
                <a href={branchUrl(row.id)}>
                  <div>
                    {visible && <GitFork size={15} />}
                    <RecordName row={row} />
                  </div>
                  <div>
                    <code>{row.model}</code>
                    <small>{row.fault === 'verify_mismatch' ? '回执不匹配' : faults[row.fault]}</small>
                  </div>
                  <Decision row={row} />
                  <BranchBadge row={row} />
                  <div>
                    <span>{timeLabel(row.created_at)}</span>
                    <small>{visible ? '父分支 ' + shortId(row.source) : shortId(row.id)}</small>
                  </div>
                  <ChevronRight size={15} />
                </a>
              </div>
            )
          })}
        </div>
      )}
      <Pager
        offset={offset}
        size={limit}
        count={rows.length}
        hasNext={rows.length > limit}
        onPage={setPage}
      />
    </section>
  )
}

function LabHome() {
  const { me } = useWorkspace()
  return (
    <>
      <div className="tm-feature sl-home">
        <div className="tm-cover">
          <Trajectory fork />
          <span className="tm-kicker">
            <GitFork size={16} />
            SIMULATION LAB
          </span>
          <h2>同一份输入，验证不同结果</h2>
          <p>从订单快照或工具观察创建分支，调整权限与预算，验证失联恢复和回执核对。</p>
          <div>
            {canSubmit(me.role) && (
              <a href="#simulation/new" className="btn primary">
                <Plus size={15} />
                新建实验
              </a>
            )}
            <a href="#time" className="btn">
              <FileClock size={15} />
              选择时间点
            </a>
            {me.mode === 'demo' && canSubmit(me.role) && (
              <a className="btn" href="#simulation/drill">
                <Radio size={15} />
                恢复演练
              </a>
            )}
          </div>
        </div>
        <div className="panel tm-paths">
          <a href={canSubmit(me.role) ? '#simulation/new' : '#time'}>
            <span className="icon-tile amber">
              <ShieldCheck size={18} />
            </span>
            <div>
              <b>订单策略预演</b>
              <small>查看自动放行、审批或拦截的变化</small>
            </div>
            <ArrowRight size={16} />
          </a>
          <a href={(canSubmit(me.role) ? '#simulation/new' : '#time') + '?kind=session'}>
            <span className="icon-tile violet">
              <Layers3 size={18} />
            </span>
            <div>
              <b>会话分支实验</b>
              <small>重用只读结果，对比工具选择和消耗</small>
            </div>
            <ArrowRight size={16} />
          </a>
          <a href="#lab">
            <span className="icon-tile green">
              <FlaskConical size={18} />
            </span>
            <div>
              <b>模型版本评估</b>
              <small>批量运行同一测试集并检查发布门槛</small>
            </div>
            <ArrowRight size={16} />
          </a>
        </div>
      </div>
      <BranchList />
    </>
  )
}

function cell(row: BranchDetail, key: string) {
  const order = row.kind === 'order'
  switch (key) {
    case '来源事件':
      return (
        <a className="text-button" href={atUrl(row.kind, row.source, row.event)}>
          #{row.event.sequence} · {shortId(row.source)} <ArrowUpRight size={13} />
        </a>
      )
    case '执行状态':
      return <BranchBadge row={row} />
    case '权限判定':
      return <Decision row={row} />
    case '规划版本':
      return <code>{row.model}</code>
    case '生效库存': {
      const settings = row.configuration.settings as { stock?: number | null } | undefined
      const stock = row.configuration.available ?? settings?.stock
      return typeof stock === 'number'
        ? stock + ' 件' + (row.configuration.available != null ? ' · 假设' : ' · 记录')
        : '—'
    }
    case '配置版本':
      return (order ? '策略' : '授权') + ' v' + row.revision
    case '故障注入':
      return row.fault === 'verify_mismatch' ? '回执不匹配' : faults[row.fault]
    case '目标':
      return order ? tools[row.target as Tool] : title(row.target)
    case '输入摘要':
      return <code title={row.input_hash}>{row.input_hash.slice(0, 12)}</code>
    case '规则或原因':
      return labError(row.reason)
    case '调用顺序':
      return order
        ? row.proposal
          ? tools[row.proposal as Tool]
          : '—'
        : row.calls.map(title).join(' → ') || '—'
    case '生效限制':
      return order
        ? '自动 ' +
            money(row.limits.auto_limit_cents, true) +
            ' · 硬上限 ' +
            money(row.limits.hard_limit_cents, true)
        : row.limits.steps + ' 步 · ' + row.limits.units + ' 单位'
    case '执行消耗':
      return row.units == null ? '—' : row.units + ' 单位'
    case '预演结果':
      return projection(row)
    case '重试 / 恢复':
      return row.retries + ' / ' + row.recoveries + ' 次'
    case '总耗时':
      return row.finished_at ? duration(row.finished_at - row.created_at) : '—'
    case '结果核验':
      return row.verified ? (
        <span className="sl-good">
          <Check size={15} />
          已核验
        </span>
      ) : row.status === 'failed' ? (
        '未通过'
      ) : (
        '未完成'
      )
    default:
      return '—'
  }
}
function projection(row: Branch) {
  const value = row.result
  if (!value) return '—'
  if (row.kind === 'order' && typeof value.after_cents === 'number' && typeof value.before_cents === 'number')
    return money(value.before_cents, true) + ' → ' + money(value.after_cents, true)
  if (value.reserved != null) return '预留 ' + value.reserved + ' 件 · 剩余 ' + value.remaining
  return Object.entries(value)
    .slice(0, 3)
    .map(([k, v]) => formatValue(k, v))
    .join(' · ')
}
function comparison(row: BranchDetail, key: string) {
  switch (key) {
    case '来源事件':
      return row.source + ':' + row.event.hash
    case '执行状态':
      return row.status
    case '权限判定':
      return row.verdict
    case '结果核验':
      return row.verified ? 'verified' : row.status === 'failed' ? 'failed' : 'pending'
    case '输入摘要':
      return row.input_hash
    case '规划版本':
      return row.model
    case '规则或原因':
      return row.reason
    case '调用顺序':
      return JSON.stringify([row.proposal, row.calls])
    case '生效限制':
      return JSON.stringify(row.limits)
    default:
      return cell(row, key)
  }
}
function Difference({ rows }: { rows: BranchDetail[] }) {
  if (rows.some((row) => !row.finished_at)) return '正在等待所有分支完成'
  if (rows.some((row) => row.input_hash !== rows[0].input_hash)) return '来源不同，请逐项核对'
  const [a, b] = rows
  if (rows.length !== 2) return '已完成 ' + rows.length + ' 个分支'
  if (a.verdict && b.verdict && a.verdict !== b.verdict)
    return (
      <>
        权限判定 <b>{verdicts[a.verdict]}</b> <ArrowRight size={14} /> <b>{verdicts[b.verdict]}</b>
      </>
    )
  if (a.units != null && b.units != null && a.units !== b.units)
    return (
      <>
        相对 A，B {b.units < a.units ? '少用' : '多用'} <b>{Math.abs(b.units - a.units)} 个执行单位</b>
      </>
    )
  if (a.verdict !== b.verdict) return '部分分支未到达权限判定步骤'
  if (a.verified !== b.verified) return '两组核验结果不同'
  if (a.status !== b.status) return '两组的最终状态不同'
  return '两组权限判定和核验结果相同'
}
function CompareTable({ rows }: { rows: BranchDetail[] }) {
  const orderOnly = rows.every((row) => row.kind === 'order')
  const columns = [
    '规划版本',
    '执行状态',
    '权限判定',
    '规则或原因',
    '调用顺序',
    ...(orderOnly ? [] : ['执行消耗', '生效库存']),
    '故障注入',
    '重试 / 恢复',
    '生效限制',
    '预演结果',
    '结果核验',
    '总耗时',
    '来源事件',
    '输入摘要',
    '目标',
    '配置版本',
  ]
  const changedKeys = new Set(
    columns.filter((key) => new Set(rows.map((row) => comparison(row, key))).size > 1),
  )
  const [onlyDeltas, filter] = useState(false)
  return (
    <>
      {rows.length > 1 && (
        <div className="sl-filter">
          <div className="segmented" role="group" aria-label="比较范围">
            <button aria-pressed={!onlyDeltas} onClick={() => filter(false)}>
              全部指标
            </button>
            <button aria-pressed={onlyDeltas} onClick={() => filter(true)}>
              只看差异 · {changedKeys.size}
            </button>
          </div>
          <span className="spacer" />
          <span className="sl-insight">
            <Difference rows={rows} />
          </span>
        </div>
      )}
      <div className="sl-compare-scroll" tabIndex={0} role="region" aria-label="分支对比表">
        <table className="sl-compare">
          <thead>
            <tr>
              <th>比较项</th>
              {rows.map((row, index) => (
                <th key={row.id}>
                  <a href={branchUrl(row.id)}>
                    <span>{'ABC'[index]}</span>
                    {row.label}
                    <ArrowUpRight size={13} />
                  </a>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {columns.map((key) => {
              const changed = changedKeys.has(key)
              if (onlyDeltas && !changed) return null
              const values = rows.map((row) => cell(row, key))
              return (
                <tr key={key} className={changed ? 'changed' : ''}>
                  <th scope="row">{key}</th>
                  {values.map((v, i) => (
                    <td key={i}>{v}</td>
                  ))}
                </tr>
              )
            })}
            <tr>
              <th scope="row">追踪</th>
              {rows.map((row) => (
                <td key={row.id}>
                  <a className="text-button" href={atUrl(row.kind, row.id)}>
                    <Play size={13} />
                    回放此分支
                  </a>
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </>
  )
}

function ScenarioCard({ row }: { row: BranchDetail }) {
  const { me } = useWorkspace()
  const config = row.configuration
  const origin = atUrl(row.kind, row.source, row.event)
  const possible = row.has_snapshot && row.depth < 32
  const { input_hash: _hash, settings: _settings, ...form } = config
  return (
    <section className="panel sl-scenario">
      <header>
        <div>
          <span className="tm-kicker">
            分支深度 {row.depth} · {timeLabel(row.created_at)}
          </span>
          <h2>{row.label}</h2>
        </div>
        <BranchBadge row={row} />
      </header>
      <div className="sl-ancestry">
        <a href={atUrl(row.kind, row.root)}>
          <FileClock size={16} />
          <small>原始执行</small>
          <code>{shortId(row.root)}</code>
        </a>
        <ArrowRight size={14} />
        <a href={origin}>
          <Clock4 size={16} />
          <small>父记录 #{row.event.sequence}</small>
          <code>{shortId(row.source)}</code>
        </a>
        <ArrowRight size={14} />
        <a className="active" href={atUrl(row.kind, row.id)}>
          <GitBranch size={16} />
          <small>当前分支</small>
          <code>{shortId(row.id)}</code>
        </a>
      </div>
      <div className="button-row">
        <a className="btn compact" href={atUrl(row.kind, row.id)}>
          <Play size={14} />
          回放此分支
        </a>
        <a className="btn compact" href={sourceUrl(row.kind, row.id)}>
          <SquareArrowOutUpRight size={14} />
          执行详情
        </a>
        {canSubmit(me.role) && (
          <a
            className="btn compact primary"
            href={possible ? forkUrl(row.kind, row.id) : forkUrl(row.kind, row.source, row.event)}
          >
            <GitFork size={14} />
            {possible ? '从此分支继续' : '从原快照重试'}
          </a>
        )}
        {row.kind === 'session' && canSubmit(me.role) && (
          <a className="btn compact" href={'#lab/sessions/branch/' + row.id}>
            <FlaskConical size={14} />
            转为评估用例
          </a>
        )}
      </div>
      <div className="sl-fingerprint">
        配置指纹 <code>{row.fingerprint}</code>
        <CopyButton value={row.fingerprint} label="复制配置指纹" />
      </div>
      <details>
        <summary>查看固定的实验配置</summary>
        <Json value={config} label="实验配置" />
      </details>
      <button
        className="text-button"
        onClick={() => exportJson('scenario-' + row.id, { ...form, event: row.event })}
      >
        <Download size={14} />
        导出 CLI 场景
      </button>
    </section>
  )
}

function Report({ ids }: { ids: string[] }) {
  const query = (id?: string) => simulations + '/' + (id ?? '')
  const a = useApi<BranchDetail>(query(ids[0]), true, 4500)
  const b = useApi<BranchDetail>(query(ids[1]), ids.length >= 2, 4500)
  const c = useApi<BranchDetail>(query(ids[2]), ids.length >= 3, 4500)
  const all = [a, b, c].slice(0, ids.length)
  const error = all.find((item) => item.error)
  if (error) return <ErrorNote error={error.error} retry={() => void error.refetch()} />
  if (!all.every((item) => !!item.data)) return <Loading />
  const rows = all.map((item) => item.data!)
  const first = rows[0]
  const same = rows.every((row) => row.input_hash === first.input_hash)
  const common = rows.every((row) => row.root === first.root)
  const multiple = rows.length > 1
  return (
    <>
      <div className="section-toolbar sl-top">
        <a href="#simulation" className="text-button muted">
          <ArrowLeft size={14} />
          全部实验
        </a>
        <h2>{multiple ? '分支对比' : '分支报告'}</h2>
        <span className="spacer" />
        <button className="btn compact" onClick={() => exportJson('simulation-' + first.id, rows)}>
          <Download size={14} />
          导出报告
        </button>
        <a className="btn compact" href={first.kind === 'session' ? '#lab/sessions' : '#lab'}>
          <FlaskConical size={14} />
          {first.kind === 'session' ? '会话回归' : '版本评估'}
        </a>
      </div>
      {multiple && (
        <Callout tone={same ? 'success' : 'warn'}>
          {same ? '已核对输入摘要。各分支共享相同原始输入和记录事实。' : '输入摘要不同，请先核对来源与快照。'}{' '}
          表格高亮显示不同项，总耗时包含调度和重试。
        </Callout>
      )}
      {multiple && rows.every((row) => row.kind === 'session' && row.finished_at) && (
        <Decisions rows={rows} />
      )}
      <div className={multiple ? 'sl-multi' : 'sl-single'}>
        {!multiple && <ScenarioCard row={first} />}
        <section className="panel sl-report">
          <header className="panel-head wrap">
            <h2>
              <GitCompareArrows size={17} />
              {multiple ? '结果差异' : '执行结果'}
            </h2>
            <span className="spacer" />
            <span className="badge green">
              <ShieldCheck size={13} />
              业务写入 0
            </span>
          </header>
          <CompareTable rows={rows} />
        </section>
      </div>
      <Callout>
        “需审批”表示实际执行需要独立授权。实验只核验模拟回执，不会批准原任务，也不会改变账本或库存。
      </Callout>
      {common && <BranchList active={multiple ? undefined : first.id} root={first.root} heading="同源分支" />}
    </>
  )
}

export default function Lab() {
  const [, view, ...ids] = location.hash.split('?')[0].split('/')
  const { me } = useWorkspace()
  if (!view) return <LabHome />
  if (
    view === 'drill' &&
    me.mode === 'demo' &&
    canSubmit(me.role) &&
    ids.length <= 2 &&
    (!ids.length || /^ses_[a-f0-9]{32}$/.test(ids[0])) &&
    (ids.length < 2 || /^trial_[a-f0-9]{32}$/.test(ids[1]))
  )
    return <Drill ids={ids} />
  if (view === 'new')
    return (
      <>
        <div className="section-toolbar">
          <a className="text-button muted" href="#simulation">
            <ArrowLeft size={15} />
            全部实验
          </a>
          <h2>新建实验</h2>
        </div>
        <RecordingPicker fork />
        <Callout>选择已产生订单快照或只读观察的记录。没有可用快照时，可先查看它的历史事件。</Callout>
      </>
    )
  if (ids.every(validId)) {
    if ((view === 'order' || view === 'session') && ids.length === 1 && canSubmit(me.role))
      return <Builder kind={view as BranchKind} id={ids[0]} />
    if (
      (view === 'result' && ids.length === 1) ||
      (view === 'compare' && ids.length >= 2 && ids.length <= 3 && new Set(ids).size === ids.length)
    )
      return <Report ids={ids} />
  }
  return (
    <Callout tone="warn">
      链接无效或当前身份不允许此操作。<a href="#simulation">返回实验室</a>
    </Callout>
  )
}
