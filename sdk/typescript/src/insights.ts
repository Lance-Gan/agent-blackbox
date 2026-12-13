import type { Controller, SessionStatus } from './runtime.js'

export type SessionBucket = {
  start: number
  end: number
  counts: Partial<Record<SessionStatus,number>>
}

export type SessionOperations = SessionBucket & {
  window: '1h' | '24h' | '7d'
  sandbox: boolean
  buckets: SessionBucket[]
  controllers: {
    model: Controller
    count: number
    spent: number
    succeeded: number
    blocked: number
    failed: number
  }[]
  targets: {agent:string; target:string; count:number; spent:number; succeeded:number; blocked:number}[]
  attention: {
    id:string
    agent:string
    target:string
    status:SessionStatus
    updated_at:number
    deadline:number
    due_at:number
    reason:string|null
  }[]
  open_count:number
  due_count:number
  queue_lag_ms:number
  mean_completion_ms:number|null
  retries:number
  recoveries:number
  spent:number
  model_calls:number
}
