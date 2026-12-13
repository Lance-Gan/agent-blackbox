import type { Run } from '../types'

export type NodeState = 'done' | 'running' | 'waiting' | 'off' | 'blocked' | 'skip'
type NodeDetail = { state: NodeState; sub: string }
type Frame = Pick<Run, 'status' | 'step' | 'approval_id' | 'sandbox' | 'decision' | 'error'>

// An approval can expire between the decision and the worker's final check. In a
// replay its ID may still be visible even though that decision no longer authorizes a write.
export function approvalNode({ status, step, approval_id, decision, sandbox }: Frame): NodeDetail {
  if (status === 'rejected') return { state: 'blocked', sub: '审批已拒绝' }
  if (status === 'expired') return { state: 'blocked', sub: '审批已过期' }
  if (status === 'cancelled' && step === 'approval') return { state: 'blocked', sub: '审批已取消' }
  if (status === 'awaiting_approval') return { state: 'waiting', sub: '等待处理' }
  if (status === 'blocked') return { state: 'off', sub: '操作已拦截' }
  if (decision?.verdict === 'approval' && sandbox) return { state: 'skip', sub: '沙箱模拟' }
  if (decision && decision.verdict !== 'approval') return { state: 'skip', sub: '无需审批' }
  if (approval_id && ['execute', 'verify', 'done'].includes(step)) return { state: 'done', sub: '审批通过' }
  if (step === 'approval') return { state: status === 'failed' ? 'blocked' : 'running', sub: '人工复核' }
  return { state: 'off', sub: '人工复核' }
}

export function executionNode({ status, step, sandbox, error }: Frame): NodeDetail {
  if (status === 'succeeded') return { state: 'done', sub: '已核验' }
  if (status === 'needs_reconciliation') return { state: 'blocked', sub: '回执待核对' }
  if (status === 'cancelled') return { state: 'off', sub: '任务已取消' }
  if (['blocked', 'expired', 'rejected'].includes(status)) return { state: 'off', sub: '未执行' }
  if (error === 'refund.declined') return { state: 'blocked', sub: '商户已拒绝' }
  if (status === 'failed') {
    if (step === 'verify') return { state: 'blocked', sub: '核验失败' }
    if (step === 'execute') return { state: 'blocked', sub: '执行失败' }
    return { state: 'off', sub: '未执行' }
  }
  if (status === 'retrying' && (step === 'verify' || step === 'execute'))
    return { state: 'running', sub: '等待重试' }
  if (step === 'verify') return { state: 'running', sub: status === 'queued' ? '等待核对' : '核对回执' }
  if (step === 'execute' && status === 'queued') return { state: 'off', sub: '等待执行' }
  if (step === 'execute') return { state: 'running', sub: sandbox ? '沙箱模拟' : '正在执行' }
  return { state: 'off', sub: sandbox ? '沙箱副本' : '等待执行' }
}
