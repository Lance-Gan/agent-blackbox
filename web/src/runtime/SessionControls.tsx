import { useState } from 'react'
import { isRecordChange, RecordImpact } from './RecordChange'
import {
  ArrowRight,
  ArrowDown,
  Check,
  CircleStop,
  Fingerprint,
  ShieldCheck,
  SquareTerminal,
  X,
} from 'lucide-react'
import type { AgentSession, Candidate, Values } from '../../../sdk/typescript/src/runtime'
import { request, refresh } from '../api'
import { canReview, canSubmit, timeLabel } from '../format'
import { Callout, CopyButton, ErrorNote, Fields, Modal, useAction, useWorkspace } from '../ui'
import { activeSession, fields, formatValue, sessions, title } from './model'

export function ValuesList({ values, native = true }: { values: Values; native?: boolean }) {
  return (
    <Fields
      rows={Object.entries(values).map(([key, value]) => [
        native ? (fields[key] ?? key) : key,
        <span key={key} title={key}>
          {native ? formatValue(key, value) : String(value)}
        </span>,
      ])}
    />
  )
}

function IndependentReview({ row, close }: { row: AgentSession; close: () => void }) {
  const { notify } = useWorkspace()
  const [comment, setComment] = useState('')
  const { error, busy, act } = useAction()
  const [snapshot] = useState(row)
  const { review, pending } = snapshot
  if (!review || !pending) return null
  const external = isRecordChange(snapshot)
  const args = pending.arguments
  const invalid =
    row.status !== 'awaiting_approval' ||
    review.fingerprint !== row.review?.fingerprint ||
    Date.now() >= review.expires_at
  const decide = (decision: 'approve' | 'reject') => {
    if (invalid) return
    void act(async () => {
      await request(sessions + '/' + snapshot.id + '/decision', 'POST', {
        decision,
        comment: comment.trim(),
        fingerprint: review.fingerprint,
      })
      close()
      notify(
        external
          ? decision === 'approve'
            ? '审批通过，执行前将复核权限和记录版本'
            : '已拒绝外部变更'
          : decision === 'approve'
            ? '审批通过，执行前将复核库存和权限'
            : '已拒绝预留申请',
      )
      void refresh()
    })
  }
  return (
    <Modal
      title={external ? '审核外部变更' : '审核库存预留'}
      onClose={close}
      subtitle={snapshot.agent + ' · ' + snapshot.submitter + ' 提交'}
    >
      <div className="modal-content">
        {external ? (
          <RecordImpact row={snapshot} />
        ) : (
          <div className="reservation-review">
            <span>
              预留 {args.quantity} 件 · {args.sku}
            </span>
            <div>
              <strong>{args.available}</strong>
              <ArrowRight size={23} />
              <strong>{Number(args.available) - Number(args.quantity)}</strong>
              <small>预计剩余件数</small>
            </div>
            <small>
              库存快照 v{args.stock_version} · 授权上限 {snapshot.binding.profile.grant.max_reservation} 件
            </small>
          </div>
        )}
        <Fields
          rows={[
            ['目标', snapshot.request.objective],
            ['提议依据', pending.rationale],
            ...(external
              ? [['授权版本', snapshot.agent + ' v' + snapshot.binding.profile.revision] as [string, string]]
              : [
                  ['仓库', String(args.warehouse ?? '—')] as [string, string],
                  ['运费试算', formatValue('fee_cents', args.fee_cents)] as [string, string],
                ]),
            ['审批截止', timeLabel(review.expires_at)],
          ]}
        />
        <details className="runtime-proof">
          <summary>
            <Fingerprint size={15} />
            核对审批指纹和完整参数
          </summary>
          <code>{review.fingerprint}</code>
          <CopyButton value={review.fingerprint} label="复制审批指纹" />
          {external ? (
            <>
              <code>授权指纹 {snapshot.binding.profile.grant.action_pins?.[snapshot.target]}</code>
              <Fields rows={Object.entries(args).map(([key, value]) => [key, String(value)])} />
            </>
          ) : (
            <ValuesList values={args} />
          )}
        </details>
        <label>
          审批意见
          <textarea
            rows={2}
            maxLength={300}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="记录审批依据，不要填写敏感信息"
          />
        </label>
        {invalid ? (
          <Callout tone="warn">该审批已失效。请关闭后核对最新状态。</Callout>
        ) : external ? (
          <Callout tone="warn">
            批准后平台可向外部系统发出一次变更，派发后无法撤回。仅在回执内容和新版本均匹配时确认成功。
          </Callout>
        ) : (
          <Callout>通过后将实际减少工作区可用库存。库存版本或权限变动将使本次授权失效。</Callout>
        )}
        {error != null && <ErrorNote error={error} />}
      </div>
      <footer className="modal-actions">
        <button className="btn destructive" onClick={() => decide('reject')} disabled={busy || invalid}>
          <X size={15} />
          {external ? '拒绝变更' : '拒绝预留'}
        </button>
        <button className="btn primary" onClick={() => decide('approve')} disabled={busy || invalid}>
          <Check size={15} />
          {external ? '批准变更' : '批准预留'}
        </button>
      </footer>
    </Modal>
  )
}

function Propose({ row, candidate, close }: { row: AgentSession; candidate: Candidate; close: () => void }) {
  const [turn] = useState(row.turn)
  const [reason, setReason] = useState('根据当前观察结果选择' + title(candidate.tool) + '，推进任务目标。')
  const { act, error, busy } = useAction()
  const valid = turn && row.turn === turn && row.status === 'awaiting_input'
  function send() {
    if (!valid || !reason.trim()) return
    void act(async () => {
      await request(sessions + '/' + row.id + '/proposals', 'POST', {
        tool: candidate.tool,
        turn,
        arguments: candidate.arguments,
        rationale: reason.trim(),
      })
      close()
      void refresh()
    })
  }
  return (
    <Modal
      title={'提议调用' + title(candidate.tool)}
      subtitle={candidate.tool + ' · ' + candidate.units + ' 执行单位'}
      onClose={close}
    >
      <div className="modal-content">
        <ValuesList
          values={candidate.arguments}
          native={row.binding.tools.find((t) => t.name === candidate.tool)?.driver === 'native'}
        />
        <label>
          提议理由
          <textarea rows={3} value={reason} maxLength={240} onChange={(e) => setReason(e.target.value)} />
        </label>
        {!valid ? (
          <Callout tone="warn">当前轮次已变化，请重新选择工具。</Callout>
        ) : (
          <Callout>
            参数由运行时根据原始输入与已验证的观察结果绑定。
            {candidate.effect === 'write' ? '此操作需要独立审批。' : ''}
          </Callout>
        )}
        {error != null && <ErrorNote error={error} />}
      </div>
      <footer className="modal-actions">
        <button className="btn" onClick={close}>
          取消
        </button>
        <button className="btn primary" disabled={!valid || busy || !reason.trim()} onClick={send}>
          提交提议
          <ArrowRight size={14} />
        </button>
      </footer>
    </Modal>
  )
}

export function SessionControls({ row }: { row: AgentSession }) {
  const { me } = useWorkspace()
  const [review, setReview] = useState(false)
  const [candidate, pick] = useState<Candidate>()
  const external = isRecordChange(row)
  const independent = canReview(me.role) && me.subject !== row.submitter
  const controller = canSubmit(me.role) && (row.submitter === me.subject || me.mode === 'demo')
  return (
    <>
      {row.status === 'awaiting_approval' && row.review && row.pending && (
        <section className="rt-gate">
          <h3>
            <ShieldCheck size={17} />
            等待独立审批
          </h3>
          {external ? (
            <RecordImpact row={row} compact />
          ) : (
            <>
              <p>
                {String(row.pending.arguments.sku)} · 申请预留 <b>{row.pending.arguments.quantity} 件</b>
              </p>
              <div>
                <span>当前可用 {row.pending.arguments.available}</span>
                <ArrowDown size={14} />
                <span>
                  预计剩余 {Number(row.pending.arguments.available) - Number(row.pending.arguments.quantity)}
                </span>
              </div>
            </>
          )}
          <small>{timeLabel(row.review.expires_at)} 前有效</small>
          {independent ? (
            <button className="btn primary" onClick={() => setReview(true)}>
              {external ? '审核外部变更' : '审核库存预留'}
              <ArrowRight size={15} />
            </button>
          ) : (
            <p>
              {me.subject === row.submitter ? '提交人不能审批自己的申请。' : '需由其他审批人或管理员审核。'}
            </p>
          )}
        </section>
      )}
      {row.status === 'awaiting_input' && (
        <section className="rt-gate sdk">
          <h3>
            <SquareTerminal size={16} />
            等待控制器选择
          </h3>
          <p>{controller ? '选择本轮允许的操作，可先核对绑定参数。' : '仅原始提交凭证可提议下一步操作。'}</p>
          {row.candidates.map((c) => (
            <button className="btn" key={c.tool} disabled={!controller} onClick={() => pick(c)}>
              {title(c.tool)}
              <span className="spacer" />
              {c.units} 单位
              <ArrowRight size={14} />
            </button>
          ))}
        </section>
      )}
      {review && <IndependentReview row={row} close={() => setReview(false)} />}
      {candidate && <Propose row={row} candidate={candidate} close={() => pick(undefined)} />}
    </>
  )
}

export function CancelSession({ row }: { row: AgentSession }) {
  const { me, notify } = useWorkspace()
  const [open, toggle] = useState(false)
  const { act, busy, error } = useAction()
  function cancel() {
    void act(async () => {
      await request(sessions + '/' + row.id + '/cancel', 'POST')
      toggle(false)
      notify('会话已取消')
      void refresh()
    })
  }
  const enabled = canSubmit(me.role) && activeSession(row.status) && row.step !== 'verify'
  if (!enabled && !open) return null
  return (
    <>
      <button className="btn compact" onClick={() => toggle(true)}>
        <CircleStop size={15} />
        取消会话
      </button>
      {open && (
        <Modal title="取消这次会话？" onClose={() => toggle(false)}>
          <div className="modal-content">
            <p>后续工具调用和未完成的审批会停止，已记录的执行证据会保留。已派发的变更无法在此撤回。</p>
            {!enabled && <Callout tone="warn">会话状态已更新，当前已不能取消。</Callout>}
            {error != null && <ErrorNote error={error} />}
          </div>
          <footer className="modal-actions">
            <button className="btn" onClick={() => toggle(false)}>
              返回
            </button>
            <button className="btn destructive" disabled={!enabled || busy} onClick={cancel}>
              确认取消
            </button>
          </footer>
        </Modal>
      )}
    </>
  )
}
