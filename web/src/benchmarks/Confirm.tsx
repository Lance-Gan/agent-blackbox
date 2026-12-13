import { useState } from 'react'
import { ArrowLeft, CheckCircle2, FileDown, Fingerprint, LockKeyhole, Play, ScanSearch } from 'lucide-react'
import type { BenchmarkPreview, BenchmarkReport } from '../../../sdk/typescript/src/benchmarks'
import { request, refresh } from '../api'
import { Callout, CopyButton, ErrorNote, exportJson, Json, Modal, useAction, useWorkspace } from '../ui'
import { base, pickName, reportUrl, type Entry } from './model'
import { Coverage } from './Coverage'

export function Confirm({
  plan,
  rows,
  close,
  token,
}: {
  plan: BenchmarkPreview
  rows: Entry[]
  close: () => void
  token: string
}) {
  const [consent, set] = useState(false),
    [i, select] = useState(0)
  const { act, error, busy } = useAction()
  const { board, me } = useWorkspace()
  const remote = plan.spec.mode === 'remote'
  const point = plan.samples[i],
    body = plan.requests[i]
  const allowed = !board.policy.suspended && (!remote || (me.role === 'admin' && consent))
  const launch = () => {
    if (!allowed) return
    void act(async () => {
      const result = await request<BenchmarkReport>(
        base,
        'POST',
        {
          spec: plan.spec,
          preview_hash: plan.preview_hash,
          allow_remote: remote && consent,
        },
        token,
      )
      void refresh()
      location.hash = reportUrl(result.id)
    })
  }
  return (
    <Modal
      title="核对共同输入"
      subtitle={plan.route.baseline + ' → ' + plan.route.candidate}
      size="wide"
      onClose={() => {
        if (!busy) close()
      }}
    >
      <div className="modal-content dc-confirm">
        {remote ? (
          <Callout tone="warn">
            将向已配置的模型服务提交最多 {plan.model_requests}{' '}
            次请求，可能产生费用。请检查每一题的业务数据与授权。费用门槛在预测结束后判定。
          </Callout>
        ) : (
          <Callout>
            <b>本地执行</b> · 0 次外部请求。仅比较工具选择，不创建审批，不调用业务工具。
          </Callout>
        )}
        <Coverage rows={rows} />
        <div className="dc-confirm-nav">
          <label>
            核对节点
            <select value={i} onChange={(e) => select(Number(e.target.value))}>
              {plan.samples.map((p, k) => (
                <option key={p.event.hash} value={k}>
                  第 {k + 1} 题 · #{p.event.sequence} · {pickName(p.target)}
                </option>
              ))}
            </select>
          </label>
          <span className="spacer" />
          <span>
            {point.observed.length} 个已知结果 · {point.options.length} 项候选
          </span>
        </div>
        <div className="dc-context">
          <h3>
            <ScanSearch size={16} />
            选择前可见的内容
          </h3>
          <p>两个版本收到相同的目标、候选参数与已读取的结果。原始选择和评估标签不在题面中。</p>
          <Json
            label={'节点 #' + point.event.sequence + ' · 共同上下文'}
            value={JSON.parse(String(body.input))}
          />
          <details>
            <summary>完整函数契约与请求体 · 仅模型 ID 分别填入</summary>
            <Json value={body} label="请求模板" />
          </details>
        </div>
        <div className="dc-hash">
          <Fingerprint size={15} />
          预览指纹<code>{plan.preview_hash}</code>
          <CopyButton value={plan.preview_hash} label="复制预览指纹" />
        </div>
        {remote && (
          <label className="dc-agree">
            <input
              type="checkbox"
              checked={consent}
              disabled={busy}
              onChange={(e) => set(e.target.checked)}
            />
            我已核对全部题面并获授权将这些数据发送给两个远程模型
          </label>
        )}
        {board.policy.suspended && <Callout tone="warn">工作区已暂停执行。</Callout>}
        {error != null && <ErrorNote error={error} />}
      </div>
      <footer className="modal-actions dc-footer">
        <button className="btn" disabled={busy} onClick={close}>
          <ArrowLeft size={15} />
          返回编辑
        </button>
        <button className="btn" onClick={() => exportJson('decisions', plan.spec)}>
          <FileDown size={15} />
          导出题目
        </button>
        <button className="btn primary" disabled={busy || !allowed} onClick={launch}>
          {remote ? <LockKeyhole size={15} /> : busy ? <CheckCircle2 size={15} /> : <Play size={15} />}
          {busy ? '正在提交' : remote ? '确认远程预测' : '开始本地对照'}
        </button>
      </footer>
    </Modal>
  )
}
