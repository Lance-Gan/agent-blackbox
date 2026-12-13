import { counted, tr, phrase } from '../i18n'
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
import { Callout, CopyButton, DialogTrigger, ErrorNote, Fields, Modal, useAction, useWorkspace } from '../ui'
import { activeSession, fields, formatValue, sessions, title } from './model'

export function ValuesList({ values, native = true }: { values: Values; native?: boolean }) {
  return (
    <Fields
      rows={Object.entries(values).map(([key, value]) => [
        native ? (fields()[key] ?? key) : key,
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
            ? tr('Approved. Permissions and record version will be rechecked before execution.')
            : tr('External change rejected')
          : decision === 'approve'
            ? tr('Approved. Stock and permissions will be rechecked before execution.')
            : tr('Reservation request rejected'),
      )
      void refresh()
    })
  }
  return (
    <Modal
      title={external ? tr('Review external change') : tr('Review reservation')}
      onClose={close}
      subtitle={snapshot.agent + ' · ' + phrase('Submitted by {0}', snapshot.submitter)}
    >
      <div className="modal-content">
        {external ? (
          <RecordImpact row={snapshot} />
        ) : (
          <div className="reservation-review">
            <span>
              {tr('Reserve ')}
              {args.quantity}
              {tr(' pcs · ')}
              {args.sku}
            </span>
            <div>
              <span>
                <small>{tr('Available stock')}</small>
                <strong>{args.available}</strong>
              </span>
              <ArrowRight size={23} />
              <span>
                <small>{tr('Projected stock')}</small>
                <strong>{Number(args.available) - Number(args.quantity)}</strong>
              </span>
            </div>
            <small>
              {tr('Stock snapshot v')}
              {args.stock_version}
              {tr(' · Grant limit ')}
              {snapshot.binding.profile.grant.max_reservation}
              {tr(' pcs')}
            </small>
          </div>
        )}
        <Fields
          rows={[
            [tr('Target'), snapshot.request.objective],
            [tr('Proposal evidence'), pending.rationale],
            ...(external
              ? [
                  [tr('Grant version'), snapshot.agent + ' v' + snapshot.binding.profile.revision] as [
                    string,
                    string,
                  ],
                ]
              : [
                  [tr('Location'), String(args.warehouse ?? '—')] as [string, string],
                  [tr('Shipping quote'), formatValue('fee_cents', args.fee_cents)] as [string, string],
                ]),
            [tr('Review deadline'), timeLabel(review.expires_at)],
          ]}
        />
        <details className="runtime-proof">
          <summary>
            <Fingerprint size={15} />
            {tr('Inspect approval fingerprint and arguments')}
          </summary>
          <code>{review.fingerprint}</code>
          <CopyButton value={review.fingerprint} label={tr('Copy approval fingerprint')} />
          {external ? (
            <>
              <code>
                {tr('Grant fingerprint ')}
                {snapshot.binding.profile.grant.action_pins?.[snapshot.target]}
              </code>
              <Fields rows={Object.entries(args).map(([key, value]) => [key, String(value)])} />
            </>
          ) : (
            <ValuesList values={args} />
          )}
        </details>
        <label>
          {tr('Review note')}
          <textarea
            rows={2}
            maxLength={300}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder={tr('Explain your decision without sensitive data')}
          />
        </label>
        {invalid ? (
          <Callout tone="warn">
            {tr('This approval is no longer valid. Close and check the latest status.')}
          </Callout>
        ) : external ? (
          <Callout tone="warn">
            {tr(
              'Approval allows one external change. Dispatch cannot be undone. Confirmation requires a matching receipt and new version.',
            )}
          </Callout>
        ) : (
          <Callout>
            {tr(
              'Approval reduces available stock on execution. Stock version or permission changes invalidate this approval.',
            )}
          </Callout>
        )}
        {error != null && <ErrorNote error={error} />}
      </div>
      <footer className="modal-actions review-actions">
        <button className="btn destructive" onClick={() => decide('reject')} disabled={busy || invalid}>
          <X size={15} />
          {external ? tr('Reject change') : tr('Reject reservation')}
        </button>
        <button className="btn primary" onClick={() => decide('approve')} disabled={busy || invalid}>
          <Check size={15} />
          {external ? tr('Approve change') : tr('Approve reservation')}
        </button>
      </footer>
    </Modal>
  )
}

function Propose({ row, candidate, close }: { row: AgentSession; candidate: Candidate; close: () => void }) {
  const [turn] = useState(row.turn)
  const [reason, setReason] = useState(
    tr('Use current observations to choose ') + title(candidate.tool) + tr(' and advance the objective.'),
  )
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
      title={tr('Propose call') + title(candidate.tool)}
      subtitle={candidate.tool + ' · ' + candidate.units + tr(' execution units')}
      onClose={close}
    >
      <div className="modal-content">
        <ValuesList
          values={candidate.arguments}
          native={row.binding.tools.find((t) => t.name === candidate.tool)?.driver === 'native'}
        />
        <label>
          {tr('Proposal rationale')}
          <textarea rows={3} value={reason} maxLength={240} onChange={(e) => setReason(e.target.value)} />
        </label>
        {!valid ? (
          <Callout tone="warn">{tr('The turn changed. Choose a tool again.')}</Callout>
        ) : (
          <Callout>
            {tr('The runtime binds arguments from original inputs and verified observations.')}
            {candidate.effect === 'write' ? tr('This action requires independent review.') : ''}
          </Callout>
        )}
        {error != null && <ErrorNote error={error} />}
      </div>
      <footer className="modal-actions">
        <button className="btn" onClick={close}>
          {tr('Cancel')}
        </button>
        <button className="btn primary" disabled={!valid || busy || !reason.trim()} onClick={send}>
          {tr('Submit proposal')}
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
            {tr('Awaiting independent review')}
          </h3>
          {external ? (
            <RecordImpact row={row} compact />
          ) : (
            <>
              <p>
                {String(row.pending.arguments.sku)}
                {tr(' · Requested ')}
                <b>
                  {row.pending.arguments.quantity}
                  {tr(' pcs')}
                </b>
              </p>
              <div>
                <span>
                  {tr('Available now ')}
                  {row.pending.arguments.available}
                </span>
                <ArrowDown size={14} />
                <span>
                  {tr('Projected ')}
                  {Number(row.pending.arguments.available) - Number(row.pending.arguments.quantity)}
                </span>
              </div>
            </>
          )}
          <small>{phrase('Valid until {0}', timeLabel(row.review.expires_at))}</small>
          {independent ? (
            <DialogTrigger className="btn primary" open={() => setReview(true)}>
              {external ? tr('Review external change') : tr('Review reservation')}
              <ArrowRight size={15} />
            </DialogTrigger>
          ) : (
            <p>
              {me.subject === row.submitter
                ? tr('Requesters cannot approve their own requests.')
                : tr('Another reviewer or administrator must decide.')}
            </p>
          )}
        </section>
      )}
      {row.status === 'awaiting_input' && (
        <section className="rt-gate sdk">
          <h3>
            <SquareTerminal size={16} />
            {tr('Awaiting controller')}
          </h3>
          <p>
            {controller
              ? tr('Choose an allowed action for this turn. Inspect bound arguments first.')
              : tr('Only the original submitting credential can propose the next action.')}
          </p>
          {row.candidates.map((c) => (
            <button className="btn" key={c.tool} disabled={!controller} onClick={() => pick(c)}>
              {title(c.tool)}
              <span className="spacer" />
              {counted(c.units, ' units')}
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
      notify(tr('Session cancelled'))
      void refresh()
    })
  }
  const enabled = canSubmit(me.role) && activeSession(row.status) && row.step !== 'verify'
  if (!enabled && !open) return null
  return (
    <>
      <button className="btn compact" onClick={() => toggle(true)}>
        <CircleStop size={15} />
        {tr('Cancel session')}
      </button>
      {open && (
        <Modal title={tr('Cancel this session?')} onClose={() => toggle(false)}>
          <div className="modal-content">
            <p>
              {tr(
                'Remaining calls and reviews will stop. Recorded evidence stays available. Dispatched changes cannot be reversed here.',
              )}
            </p>
            {!enabled && (
              <Callout tone="warn">
                {tr('Session state changed. Cancellation is no longer available.')}
              </Callout>
            )}
            {error != null && <ErrorNote error={error} />}
          </div>
          <footer className="modal-actions">
            <button className="btn" onClick={() => toggle(false)}>
              {tr('Back')}
            </button>
            <button className="btn destructive" disabled={!enabled || busy} onClick={cancel}>
              {tr('Confirm cancellation')}
            </button>
          </footer>
        </Modal>
      )}
    </>
  )
}
