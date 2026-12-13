import { tr } from '../i18n'
import type { Run } from '../types'

export type NodeState = 'done' | 'running' | 'waiting' | 'off' | 'blocked' | 'skip'
type NodeDetail = { state: NodeState; sub: string }
type Frame = Pick<Run, 'status' | 'step' | 'approval_id' | 'sandbox' | 'decision' | 'error'>

// An approval can expire between the decision and the worker's final check. In a
// replay its ID may still be visible even though that decision no longer authorizes a write.
export function approvalNode({ status, step, approval_id, decision, sandbox }: Frame): NodeDetail {
  if (status === 'rejected') return { state: 'blocked', sub: tr('Approval denied') }
  if (status === 'expired') return { state: 'blocked', sub: tr('Review expired') }
  if (status === 'cancelled' && step === 'approval') return { state: 'blocked', sub: tr('Review cancelled') }
  if (status === 'awaiting_approval') return { state: 'waiting', sub: tr('Pending decision') }
  if (status === 'blocked') return { state: 'off', sub: tr('Action blocked') }
  if (decision?.verdict === 'approval' && sandbox) return { state: 'skip', sub: tr('Sandbox simulation') }
  if (decision && decision.verdict !== 'approval') return { state: 'skip', sub: tr('No review needed') }
  if (approval_id && ['execute', 'verify', 'done'].includes(step))
    return { state: 'done', sub: tr('Request approved') }
  if (step === 'approval')
    return { state: status === 'failed' ? 'blocked' : 'running', sub: tr('Manual check') }
  return { state: 'off', sub: tr('Manual check') }
}

export function executionNode({ status, step, sandbox, error }: Frame): NodeDetail {
  if (status === 'succeeded') return { state: 'done', sub: tr('Verified') }
  if (status === 'needs_reconciliation') return { state: 'blocked', sub: tr('Receipt needs review') }
  if (status === 'cancelled') return { state: 'off', sub: tr('Run cancelled') }
  if (['blocked', 'expired', 'rejected'].includes(status)) return { state: 'off', sub: tr('Not run') }
  if (error === 'refund.declined') return { state: 'blocked', sub: tr('Merchant declined') }
  if (status === 'failed') {
    if (step === 'verify') return { state: 'blocked', sub: tr('Verification failed') }
    if (step === 'execute') return { state: 'blocked', sub: tr('Failed') }
    return { state: 'off', sub: tr('Not run') }
  }
  if (status === 'retrying' && (step === 'verify' || step === 'execute'))
    return { state: 'running', sub: tr('Retry pending') }
  if (step === 'verify')
    return { state: 'running', sub: status === 'queued' ? tr('Pending check') : tr('Check receipt') }
  if (step === 'execute' && status === 'queued') return { state: 'off', sub: tr('Waiting') }
  if (step === 'execute')
    return { state: 'running', sub: sandbox ? tr('Sandbox simulation') : tr('Executing') }
  return { state: 'off', sub: sandbox ? tr('Sandbox copy') : tr('Waiting') }
}
