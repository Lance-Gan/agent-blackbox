import { useState } from 'react'
import {
  ArrowRight,
  Bot,
  ChevronRight,
  GitCompareArrows,
  History,
  Plus,
  ScanSearch,
  Split,
  ShieldCheck,
} from 'lucide-react'
import type { BenchmarkReport, BenchmarkSummary } from '../../../sdk/typescript/src/benchmarks'
import { useApi } from '../api'
import { canSubmit, clock, shortId } from '../format'
import { Callout, Empty, ErrorNote, Loading, Pager, useWorkspace } from '../ui'
import { base, home, reportUrl, statusNames } from './model'
import { Builder } from './Builder'
import { Admission } from './Release'
import { Report } from './Report'
import './benchmarks.css'

function Index() {
  const { me, launch } = useWorkspace()
  const [offset, page] = useState(0)
  const size = 10
  const list = useApi<BenchmarkSummary[]>(base + '?limit=' + (size + 1) + '&offset=' + offset, true, 8000)
  const rows = list.data ?? []
  return (
    <>
      <section className="panel dc-hero">
        <div>
          <span className="eyebrow">
            <GitCompareArrows size={16} />
            工具选择 · 固定输入
          </span>
          <h2>同一个决策点，两个版本会怎么选？</h2>
          <p>还原提议前可见的事实与工具，检查选择、违规、延迟和费用。每次只预测下一步，不调用业务工具。</p>
          <div className="button-row">
            {canSubmit(me.role) && (
              <a className="btn primary" href={home + '/new'}>
                <Plus size={16} />
                新建模型对照
              </a>
            )}
            <a className="btn" href="#time">
              <History size={15} />
              从时间回放选择
            </a>
          </div>
        </div>
        <aside>
          <div>
            <ScanSearch size={18} />
            <span>
              <b>核对题目</b>标注预期选择和禁用项
            </span>
          </div>
          <div>
            <Split size={18} />
            <span>
              <b>锁定共同输入</b>仅使用所选时刻之前的观察
            </span>
          </div>
          <div>
            <ShieldCheck size={18} />
            <span>
              <b>按项验收</b>退步或违规都会阻止通过
            </span>
          </div>
        </aside>
      </section>
      <Admission />
      <section className="panel dc-list">
        <header className="panel-head wrap">
          <h2>
            <GitCompareArrows size={16} />
            模型对照记录
          </h2>
          <span className="spacer" />
          <a className="text-button" href="#lab/sessions">
            复测完整路径
            <ArrowRight size={14} />
          </a>
        </header>
        {list.error ? (
          <ErrorNote error={list.error} retry={() => void list.refetch()} />
        ) : !list.data ? (
          <Loading />
        ) : !rows.length ? (
          <Empty title="暂无对照记录">
            <p>先运行一笔库存预留，等待审批时即可对比每一步的选择。</p>
            {canSubmit(me.role) && (
              <button className="btn" onClick={() => launch()}>
                <Bot size={14} />
                运行 Agent
              </button>
            )}
          </Empty>
        ) : (
          rows.slice(0, size).map((r) => (
            <a key={r.id} className="dc-entry" href={reportUrl(r.id)}>
              <span className="icon-tile violet">
                <Split size={17} />
              </span>
              <div>
                <strong>{r.name}</strong>
                <small>
                  {shortId(r.id)} · {r.total / 2} 个节点
                </small>
              </div>
              <div>
                <b>
                  {r.baseline} → {r.candidate}
                </b>
                <small>
                  {r.mode === 'local' ? '本地策略' : '远程预测'} · {r.completed} / {r.total}
                </small>
              </div>
              <div>
                <b>{clock(r.created_at, true)}</b>
                <small>{r.submitter}</small>
              </div>
              <span
                className={
                  'badge ' +
                  (r.passed ? 'green' : r.passed === false || r.status === 'failed' ? 'red' : 'gray')
                }
              >
                {r.passed == null ? statusNames[r.status] : r.passed ? '达标' : '未达标'}
              </span>
              <ChevronRight size={15} />
            </a>
          ))
        )}
        <Pager offset={offset} size={size} count={rows.length} hasNext={rows.length > size} onPage={page} />
      </section>
    </>
  )
}

function Existing({ id, repeat }: { id: string; repeat: boolean }) {
  const query = useApi<BenchmarkReport>(base + '/' + id, true, repeat ? undefined : 3500)
  if (query.error) return <ErrorNote error={query.error} retry={() => void query.refetch()} />
  if (!query.data) return <Loading text="正在核对模型对照记录" />
  if (repeat && query.data.error === 'benchmark.dispatch_unknown')
    return (
      <Callout tone="warn">
        上次远程请求结果未知，请先核对费用。
        <a className="text-button" href={reportUrl(id)}>
          查看原记录
        </a>
      </Callout>
    )
  return repeat ? <Builder repeat={query.data.preview.spec} /> : <Report row={query.data} />
}
export default function Benchmarks() {
  const { me } = useWorkspace()
  const [path, ...parts] = location.hash.split('?')
  const query = parts.join('?')
  const [, , view, id, ...extra] = path.split('/')
  const mayCreate = canSubmit(me.role)
  if (!view && !id && !extra.length) return <Index />
  if (!extra.length) {
    if (view === 'new' && mayCreate && (!id || /^ses_[0-9a-f]{32}$/.test(id)))
      return <Builder source={id} query={query} />
    if (id && /^bench_[0-9a-f]{32}$/.test(id) && (view === 'report' || (view === 'repeat' && mayCreate)))
      return <Existing id={id} repeat={view === 'repeat'} />
  }
  return (
    <Callout tone="warn">
      链接无效或当前身份没有发起对照的权限。
      <a className="text-button" href={home}>
        返回模型对照
      </a>
    </Callout>
  )
}
