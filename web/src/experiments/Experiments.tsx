import { useState } from 'react'
import {
  ArrowRight,
  Bot,
  ChevronRight,
  FileClock,
  FlaskConical,
  GitCompareArrows,
  Layers3,
  Plus,
} from 'lucide-react'
import type {
  RuntimeExperimentSummary,
  RuntimeExperimentReport,
} from '../../../sdk/typescript/src/experiments'
import type { BranchDetail } from '../../../sdk/typescript/src/simulation'
import { useApi } from '../api'
import { canSubmit, clock, shortId } from '../format'
import { Callout, Empty, ErrorNote, Loading, Pager, useWorkspace } from '../ui'
import { simulations, validId } from '../time/model'
import { endpoint, fromBranch, home, reportUrl } from './model'
import Composer from './Composer'
import Report from './Report'

function History() {
  const { me, launch } = useWorkspace()
  const create = canSubmit(me.role)
  const [offset, set] = useState(0)
  const size = 10
  const history = useApi<RuntimeExperimentSummary[]>(endpoint + '?limit=' + (size + 1) + '&offset=' + offset)
  const rows = history.data ?? []
  return (
    <>
      <div className="ev-intro panel">
        <div>
          <span className="eyebrow">
            <GitCompareArrows size={15} />
            本地 v1 与 v2 · 隔离执行
          </span>
          <h2>同一组会话，逐步检查规划与结果</h2>
          <p>
            测量两种规划策略面对库存不足、超时和执行器失联时的表现。每组共用同一份历史记录，核对停止原因、输出和调用消耗。
          </p>
          <div className="button-row">
            {create && (
              <a className="btn primary" href={home + '/new'}>
                <Plus size={15} />
                新建会话评估
              </a>
            )}
            {create && me.mode === 'demo' && (
              <a className="btn" href="#simulation/drill">
                <FlaskConical size={15} /> 恢复演练
              </a>
            )}
            <a className="btn" href="#time?kind=session">
              <FileClock size={15} />
              查看会话历史
            </a>
          </div>
        </div>
        <div className="ev-how">
          <div>
            <FileClock size={16} />
            <b>固定来源</b>
            <span>选择已记录的业务事实</span>
          </div>
          <div>
            <Layers3 size={16} />
            <b>成对运行</b>
            <span>最多 8 个场景，16 条分支</span>
          </div>
          <div>
            <FlaskConical size={16} />
            <b>检查差异</b>
            <span>逐项追踪退步与额外调用</span>
          </div>
        </div>
      </div>
      <section className="panel ev-archive">
        <header className="panel-head">
          <h2>
            <GitCompareArrows size={17} />
            评估记录
          </h2>
          <span className="spacer" />
          <a className="text-button" href="#simulation">
            分支实验室
            <ArrowRight size={14} />
          </a>
        </header>
        {history.error ? (
          <ErrorNote error={history.error} retry={() => void history.refetch()} />
        ) : history.isPending ? (
          <Loading />
        ) : !rows.length ? (
          <Empty title="还没有会话评估">
            <p>已有工具会话时可以直接新建评估。首次体验可先发起一笔库存预留，等待审批后进入时间回放。</p>
            {create && (
              <button className="btn compact" onClick={() => launch()}>
                <Bot size={15} />
                运行 Agent
              </button>
            )}
          </Empty>
        ) : (
          rows.slice(0, size).map((row) => (
            <a key={row.id} href={reportUrl(row.id)}>
              <span className="icon-tile violet">
                <Layers3 size={16} />
              </span>
              <div>
                <b>{row.name}</b>
                <small>{shortId(row.id)}</small>
              </div>
              <div>
                {row.count} 项 · {row.count * 2} 个分支<small>local-v1 → local-v2</small>
              </div>
              <div>
                <code>{row.dataset_hash.slice(0, 12)}</code>
                <small>数据集摘要</small>
              </div>
              <div>
                {clock(row.created_at, true)}
                <small>提交人 · {row.submitter}</small>
              </div>
              <ChevronRight size={16} />
            </a>
          ))
        )}
        <Pager offset={offset} size={size} count={rows.length} hasNext={rows.length > size} onPage={set} />
      </section>
    </>
  )
}

function BranchCase({ id }: { id: string }) {
  const item = useApi<BranchDetail>(simulations + '/' + id)
  if (item.error) return <ErrorNote error={item.error} retry={() => void item.refetch()} />
  if (!item.data) return <Loading />
  if (item.data.kind !== 'session')
    return <Callout tone="warn">该分支属于订单任务。请在订单时间回放中制作用例。</Callout>
  return (
    <>
      <Callout>已沿用分支的历史事件和条件。请独立复核预期结果以及需要检查的字段。</Callout>
      <Composer initial={fromBranch(item.data)} />
    </>
  )
}

function Existing({ id, duplicate }: { id: string; duplicate: boolean }) {
  const item = useApi<RuntimeExperimentReport>(endpoint + '/' + id, true, duplicate ? undefined : 6000)
  if (item.error) return <ErrorNote error={item.error} retry={() => void item.refetch()} />
  if (!item.data) return <Loading />
  return duplicate ? <Composer initial={item.data.spec} /> : <Report row={item.data} />
}
export default function Experiments() {
  const { me } = useWorkspace()
  const [, , view, id, ...extra] = location.hash.split('?')[0].split('/')
  const submit = canSubmit(me.role)
  if (!view) return <History />
  if (!extra.length) {
    if (submit && view === 'new' && (id === undefined || validId(id))) return <Composer source={id} />
    if (validId(id)) {
      if (submit && view === 'branch') return <BranchCase id={id} />
      if (view === 'report' || (submit && view === 'repeat'))
        return <Existing id={id} duplicate={view === 'repeat'} />
    }
  }
  return (
    <Callout tone="warn">
      评估链接无效，或当前身份不能发起实验。<a href={home}>返回评估记录</a>
    </Callout>
  )
}
