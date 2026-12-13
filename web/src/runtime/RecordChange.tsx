import { ArrowRight, FileCheck2, KeyRound, RefreshCw, ShieldAlert } from 'lucide-react'
import type { AgentSession, CatalogItem, RuntimeGrant } from '../../../sdk/typescript/src/runtime'
import type { AuditEvent } from '../types'
import { canSubmit, shortId } from '../format'
import { request, refresh } from '../api'
import { Callout, CopyButton, ErrorNote, useAction, useWorkspace } from '../ui'
import { sessions } from './model'
import './change.css'

export const isRecordChange = (row: AgentSession) =>
  row.binding.tools.some((tool) => tool.name === row.target && tool.driver === 'https-action')

export function ActionGrant({
  tool,
  grant,
  onChange,
}: {
  tool: CatalogItem
  grant: RuntimeGrant
  onChange?: (grant: RuntimeGrant) => void
}) {
  const { manifest, fingerprint } = tool
  const pin = grant.action_pins?.[manifest.name]
  const current = pin === fingerprint
  const fields = Object.entries(manifest.inputs).filter(([, p]) => !p.source)
  return (
    <section className="change-grant">
      <header>
        <KeyRound size={16} />
        <strong>{manifest.name}</strong>
        <span className="badge amber">外部变更</span>
      </header>
      <p>{manifest.description}</p>
      <dl>
        <div>
          <dt>记录来源</dt>
          <dd>
            <code>{manifest.inputs.resource_id.source}</code> · 按原版本更新
          </dd>
        </div>
        {fields.map(([key, p]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>
              {p.kind === 'string'
                ? p.choices.join(' / ')
                : p.kind === 'boolean'
                  ? 'true / false'
                  : p.minimum + ' 至 ' + p.maximum}
            </dd>
          </div>
        ))}
      </dl>
      <div className="change-pin">
        <span>授权指纹</span>
        <code>{fingerprint}</code>
        <CopyButton value={fingerprint} label={'复制授权指纹 ' + manifest.name} />
      </div>
      {pin && !current && <Callout tone="warn">工具或路由已变化。先前的授权指纹已失效，请重新核对。</Callout>}
      {onChange && (
        <label>
          <input
            type="checkbox"
            checked={current}
            onChange={(event) => {
              const pins = { ...grant.action_pins }
              if (event.target.checked) pins[manifest.name] = fingerprint
              else delete pins[manifest.name]
              onChange({ ...grant, action_pins: pins })
            }}
          />
          我已核对 {manifest.name} 的变更范围和指纹，允许独立审批后写入
        </label>
      )}
    </section>
  )
}

export function RecordImpact({ row, compact = false }: { row: AgentSession; compact?: boolean }) {
  const args = row.pending?.arguments
  if (!args) return null
  const source = row.binding.tools.find((t) => t.name === row.target)?.inputs.resource_id.source
  const observed = row.history.find((h) => h.tool === source)?.output
  const changes = Object.entries(args).filter(([key]) => !['expected_version', 'resource_id'].includes(key))
  return (
    <section className={'record-impact' + (compact ? ' compact' : '')} aria-label="外部记录变更预览">
      <header>
        <span>
          <ShieldAlert size={16} />
          外部变更
        </span>
        <code>{row.target}</code>
      </header>
      <div className="record-id">
        <strong>{String(args.resource_id)}</strong>
        <span>
          v{args.expected_version} <ArrowRight size={14} /> v{Number(args.expected_version) + 1}
        </span>
      </div>
      {!compact && <small>标识与版本来自 {source} · 需以最新记录版本为准</small>}
      <dl>
        {changes.map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>
              {observed && Object.hasOwn(observed, 'current_' + key) && (
                <span className="prior-value" title={'current_' + key}>
                  {String(observed['current_' + key])}
                  <ArrowRight size={13} />
                </span>
              )}
              <b>{String(value)}</b>
            </dd>
          </div>
        ))}
      </dl>
      {!compact && observed && (
        <details>
          <summary>核对原始读取结果</summary>
          <dl>
            {Object.entries(observed).map(([key, value]) => (
              <div key={key}>
                <dt>{key}</dt>
                <dd>{String(value)}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </section>
  )
}

export function DispatchStatus({ row, trail }: { row: AgentSession; trail?: AuditEvent[] }) {
  const { me, notify } = useWorkspace()
  const { act, busy, error } = useAction()
  if (!isRecordChange(row) || row.sandbox || row.step !== 'verify') return null
  const unresolved = row.status === 'needs_reconciliation'
  const declined = row.error === 'runtime.action_declined'
  const evidence = trail?.find((event) => event.kind === 'runtime.dispatch_reserved')
  const hash = evidence?.data.request_hash
  function reconcile() {
    void act(async () => {
      await request(sessions + '/' + row.id + '/reconcile', 'POST')
      notify('已安排只读核对，不会重新发送变更')
      await refresh()
    })
  }
  return (
    <section className="panel dispatch-status">
      <h3>
        <FileCheck2 size={17} />
        {unresolved ? '外部回执待核对' : declined ? '接收端已拒绝' : '正在核对外部回执'}
      </h3>
      <p>
        {unresolved
          ? '写入结果尚未确认。请按原操作 ID 查询业务系统，勿创建替代任务。'
          : declined
            ? '接收端确认未应用本次变更。'
            : '派发记录已保存。仅查询回执，不再发送变更请求。'}
      </p>
      <div className="change-pin">
        <span>操作 ID</span>
        <code>{shortId(row.id)}</code>
        <CopyButton value={row.id} label="复制操作 ID" />
      </div>
      {typeof hash === 'string' && (
        <div className="change-pin">
          <span>请求摘要</span>
          <code>{hash}</code>
          <CopyButton value={hash} label="复制派发请求摘要" />
        </div>
      )}
      {unresolved &&
        (canSubmit(me.role) ? (
          <button className="btn primary" disabled={busy} onClick={reconcile}>
            <RefreshCw size={15} />
            只读核对回执
          </button>
        ) : (
          <small>请由操作员或管理员重新查询原回执。</small>
        ))}
      {error != null && <ErrorNote error={error} />}
    </section>
  )
}
