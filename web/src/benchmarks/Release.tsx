import { useState } from 'react'
import { ArrowUpRight, Download, FileCheck2, RefreshCw, ShieldCheck } from 'lucide-react'
import type {
  BenchmarkReport,
  RuntimeReleasePin,
  RuntimeReleases,
} from '../../../sdk/typescript/src/benchmarks'
import { request, useApi } from '../api'
import { clock } from '../format'
import { explainRuntime, title } from '../runtime/model'
import { Callout, ErrorNote, Fields, Json, Loading, Modal, exportJson, useAction, useWorkspace } from '../ui'
import { base, maxDecisionPoints, reportUrl } from './model'
import './release.css'

const statuses = {
  unconfigured: '未配置',
  open: '未强制检查',
  pending: '等待部署凭据',
  approved: '已配置范围全部通过',
  partial: '部分范围未通过',
  blocked: '未通过',
}
export function Admission() {
  const { me } = useWorkspace()
  const enabled = me.mode === 'self-hosted'
  const result = useApi<RuntimeReleases>('/v1/runtime/releases', enabled)
  if (!enabled) return null
  if (result.error) return <ErrorNote error={result.error} retry={() => void result.refetch()} />
  const value = result.data
  if (!value) return <Loading text="正在核对模型发布状态" />
  if (value.state === 'unconfigured') return null
  return (
    <section className="panel pr-overview">
      <header className="panel-head wrap">
        <h2>
          <ShieldCheck size={16} />
          远程模型发布检查
        </h2>
        <code>{value.model}</code>
        <span
          className={
            'badge ' + (value.state === 'approved' ? 'green' : value.state === 'blocked' ? 'red' : 'amber')
          }
        >
          {statuses[value.state]}
        </span>
        <span className="spacer" />
        <button
          type="button"
          className="text-button"
          disabled={result.isFetching}
          onClick={() => void result.refetch()}
        >
          <RefreshCw size={13} />
          重新核对
        </button>
      </header>
      <div>
        <p>
          {value.state === 'open'
            ? '部署方尚未要求远程规划提供模型对照报告。现有 Agent 授权和写入审批仍然生效。'
            : '仅允许通过核对的 Agent、目标和附加观察组合使用远程规划。对照预测与退款模型独立授权。'}
        </p>
        {value.entries.map((e) => (
          <div
            className="pr-line"
            key={e.benchmark_id + '-' + e.agent + '-' + e.target + '-' + e.observations.join()}
          >
            <div>
              <b>
                {e.agent} · {title(e.target)}
              </b>
              {e.observations.length > 0 && <p>附加观察　{e.observations.map(title).join('、')}</p>}
              <p>
                {e.allowed && e.expires_at
                  ? '有效至 ' + clock(e.expires_at, true)
                  : explainRuntime(e.reason ?? 'runtime.release_evidence')}
              </p>
            </div>
            <span className={'badge ' + (e.allowed ? 'green' : 'amber')}>
              {e.allowed ? '凭据有效' : '已拦截'}
            </span>
            <a href={reportUrl(e.benchmark_id)} className="text-button">
              对照报告
              <ArrowUpRight size={13} />
            </a>
          </div>
        ))}
      </div>
    </section>
  )
}

function Proposal({ row, close }: { row: BenchmarkReport; close: () => void }) {
  const { act, error, busy } = useAction()
  const [pin, show] = useState<RuntimeReleasePin>()
  const count = new Set(row.preview.samples.map((p) => p.context_hash)).size
  const [min, threshold] = useState(String(count))
  const [days, period] = useState('7')
  const valid = /^[1-9][0-9]?$/.test(min) && Number(min) <= maxDecisionPoints
  const items = [...new Set(row.preview.samples.map((p) => p.agent + ' · ' + title(p.target)))]
  const prices = row.preview.route.rates?.candidate
  const generate = () =>
    void act(async () => {
      const rules = { max_age_seconds: Number(days) * 86400, min_cases: Number(min) }
      const result = await request<RuntimeReleasePin>(base + '/' + row.id + '/release-pin', 'POST', rules)
      if (
        result.benchmark_id !== row.id ||
        result.event_hash !== row.event.hash ||
        result.dataset_hash !== row.preview.dataset_hash ||
        result.report_hash !== row.report_hash ||
        result.min_cases !== rules.min_cases ||
        result.max_age_seconds !== rules.max_age_seconds
      )
        throw new Error('返回的配置没有匹配当前报告及审核条件，请重新核对。')
      show(result)
    })
  return (
    <Modal title="远程模型发布检查" subtitle="导出配置不会修改当前部署" onClose={close} size="wide">
      <div className="modal-content pr-body">
        <div className="pr-route">
          <ShieldCheck size={20} />
          <div>
            <span>候选版本</span>
            <b>{row.candidate}</b>
          </div>
          <div>
            <span>不同输入</span>
            <b>{count} 组</b>
          </div>
          <div>
            <span>来源事件</span>
            <b>#{row.event.sequence}</b>
          </div>
        </div>
        <Fields
          rows={[
            ['审核范围', items.join('、')],
            [
              '预期工具',
              Array.from(new Set(row.preview.spec.cases.map((c) => c.expected)))
                .map((t) => (t === 'stop' ? '主动停止' : title(t)))
                .join('、'),
            ],
            ...(prices
              ? [['每百万 Token', '输入 $' + prices[0] + ' · 输出 $' + prices[1]] as [string, string]]
              : []),
          ]}
        />
        {pin ? (
          <>
            <Callout tone="success">
              报告与当前工具授权一致。候选版本尚未切换。请由部署方独立复核模型地址、版本、单价及工具范围。
            </Callout>
            <p>
              将此条目合并到 <code>BB_RUNTIME_RELEASES</code>，保留其他已验证的范围。API 和执行器均需启用{' '}
              <code>BB_RUNTIME_RELEASE_REQUIRED</code>。有效期从报告完成时起算。
            </p>
            <Json label="部署凭据 · 单个范围" value={[pin]} />
          </>
        ) : (
          <>
            <div className="pr-form">
              <label>
                报告有效期
                <select value={days} disabled={busy} onChange={(e) => period(e.target.value)}>
                  {[1, 3, 7, 14, 30, 90].map((d) => (
                    <option key={d} value={d}>
                      {d} 天
                    </option>
                  ))}
                </select>
              </label>
              <label>
                至少验证的不同输入数
                <input
                  type="number"
                  min={1}
                  max={maxDecisionPoints}
                  value={min}
                  disabled={busy}
                  onChange={(e) => threshold(e.target.value)}
                />
              </label>
            </div>
            <Callout>
              只接受同一授权范围的远程对照。候选须全部答对，覆盖工具图的每一步，并提供完整的 Token
              与费用记录。有效期从报告完成时起算。
            </Callout>
            {error != null && <ErrorNote error={error} />}
          </>
        )}
      </div>
      <footer className="modal-actions dc-footer">
        <button className="btn" disabled={busy} onClick={close}>
          关闭
        </button>
        {pin ? (
          <button className="btn primary" onClick={() => exportJson(row.id + '-release', [pin])}>
            <Download size={15} />
            下载发布配置
          </button>
        ) : (
          <button className="btn primary" disabled={busy || !valid} onClick={generate}>
            <FileCheck2 size={16} />
            {busy ? '正在核对' : '核对并生成配置'}
          </button>
        )}
      </footer>
    </Modal>
  )
}

export function Release({ row }: { row: BenchmarkReport }) {
  const { me } = useWorkspace()
  const [open, set] = useState(false)
  if (me.role !== 'admin' || row.mode !== 'remote' || !row.gate?.passed || !row.report_hash) return null
  return (
    <>
      <button type="button" className="btn compact" onClick={() => set(true)}>
        <ShieldCheck size={14} />
        发布检查
      </button>
      {open && <Proposal row={row} key={row.id} close={() => set(false)} />}
    </>
  )
}
