import type { Fault, Policy, Role, Run, Status, Tool, Verdict } from './types'

export const statuses: Record<Status, string> = {
  queued: '排队中',
  running: '执行中',
  retrying: '重试中',
  awaiting_approval: '待审批',
  succeeded: '已完成',
  blocked: '已拦截',
  failed: '执行失败',
  rejected: '已拒绝',
  expired: '已过期',
  cancelled: '已取消',
  needs_reconciliation: '待核对',
}
export const tones: Record<Status, string> = {
  queued: 'blue',
  running: 'blue',
  retrying: 'amber',
  awaiting_approval: 'amber',
  succeeded: 'green',
  blocked: 'red',
  failed: 'red',
  rejected: 'red',
  expired: 'gray',
  cancelled: 'gray',
  needs_reconciliation: 'amber',
}
export const tools: Record<Tool, string> = {
  'payments.refund': '订单退款',
  'orders.lookup': '查询订单',
  'records.delete': '删除记录',
  'data.export': '导出客户数据',
}
export const roles: Record<Role, string> = {
  admin: '管理员',
  viewer: '观察员',
  reviewer: '审批人',
  operator: '操作员',
}
export const faults: Record<Fault, string> = {
  none: '正常执行',
  timeout_once: '首次查询超时',
  timeout_always: '持续查询超时',
  order_frozen: '冻结订单',
  lease_loss: '执行器丢失租约',
  verify_mismatch: '回执金额不符',
}
export const verdicts: Record<Verdict, string> = { allow: '允许', deny: '拒绝', approval: '需审批' }
export const events: Record<string, string> = {
  'sandbox.lease_lost': '演练执行器失联',
  'runtime.lease_lost': '演练执行器失联',
  'runtime.simulated': '生成模拟写入回执',
  'runtime.experiment_created': '提交会话评估',
  'runtime.benchmark_created': '提交模型对照',
  'runtime.benchmark_claimed': '领取判分任务',
  'runtime.benchmark_sending': '提交远程预测',
  'runtime.benchmark_scored': '记录工具选择',
  'runtime.benchmark_completed': '模型对照完成',
  'runtime.benchmark_cancelled': '取消模型对照',
  'runtime.benchmark_failed': '模型对照异常',
  'runtime.started': '创建 Agent 会话',
  'runtime.profile_changed': '变更 Agent 授权',
  'runtime.proposed': '选择工具与绑定参数',
  'runtime.observed': '获取工具观察结果',
  'runtime.approval_requested': '请求工具写入审批',
  'runtime.approved': '通过工具审批',
  'runtime.rejected': '拒绝工具审批',
  'runtime.succeeded': '会话目标已验证',
  'runtime.blocked': '工具调用被拦截',
  'runtime.failed': '会话执行失败',
  'runtime.cancelled': '取消会话',
  'runtime.expired': '会话超时',
  'runtime.retrying': '准备重试只读调用',
  'runtime.recovered': '恢复 Agent 会话',
  'runtime.committed': '库存预留已提交',
  'runtime.dispatch_reserved': '已登记唯一派发记录',
  'runtime.dispatch_acknowledged': '外部服务已响应，等待回执',
  'runtime.dispatch_uncertain': '派发未确认，转为只读核对',
  'runtime.needs_reconciliation': '外部变更待核对',
  'runtime.reconciliation_requested': '操作员发起只读复核',
  'runtime.model_requested': '请求模型提议',
  'run.queued': '接收任务',
  'order.read': '读取订单与支付记录',
  'plan.created': '生成工具调用提议',
  'policy.checked': '策略判定',
  'policy.blocked': '策略拦截',
  'policy.updated': '更新安全策略',
  'policy.changed': '重新检查策略',
  'simulation.completed': '完成隔离模拟',
  'approval.requested': '发起人工审批',
  'approval.approved': '审批通过',
  'approval.rejected': '审批拒绝',
  'approval.expired': '审批过期',
  'gateway.executed': '网关执行退款',
  'gateway.dispatched': '派发外部操作',
  'gateway.responded': '接收外部回执',
  'gateway.response_unknown': '等待外部回执',
  'run.succeeded': '结果核验完成',
  'run.failed': '执行失败',
  'run.cancelled': '取消任务',
  'lease.recovered': '恢复中断任务',
  'step.retry': '安排失败重试',
  'evidence.changed': '审批依据变更',
  'sandbox.applied': '写入沙箱副本',
  'verification.uncertain': '回执待核对',
  'reconciliation.requested': '请求重新核对',
  'suite.saved': '保存测试集版本',
  'evaluation.queued': '开始版本评估',
  'evaluation.completed': '评估完成',
  'evaluation.failed': '评估失败',
  'evaluation.cancelled': '取消评估',
  'token.issued': '创建访问令牌',
  'token.revoked': '撤销访问令牌',
  'session.issued': '建立登录会话',
  'session.revoked': '结束登录会话',
  'webhook.requeued': '重新投递事件',
}
const rules: Record<string, string> = {
  'reference.required': '缺少工作区要求的退款业务号',
  'evidence.missing': '没有订单快照或工具提议',
  'agent.not_allowed': 'Agent 未获得执行许可',
  'agent.read_only': '此 Agent 仅可查询订单，不能提交退款',
  'tool.denied': '工具不在许可范围内',
  'plan.outside_intent': '模型提议与授权请求不一致',
  'payment.insufficient': '申请金额超过可退余额',
  'order.unavailable': '订单已冻结或关闭',
  'order.not_found': '找不到对应订单',
  'runtime.suspended': '工作区已暂停执行',
  'budget.workspace': '工作区滚动 24 小时退款预算不足',
  'budget.agent': '此 Agent 的滚动 24 小时退款预算不足',
  'refund.hard_limit': '累计退款超过硬上限',
  'refund.approval_required': '累计金额超出自动退款额度',
  'refund.within_limit': '额度范围内，允许自动执行',
  'read.only': '只读查询',
  'approval.rejected': '审批人拒绝了操作',
  'evidence.changed': '订单或策略已变更，需再次审批',
  'refund.declined': '商户已永久关闭这笔操作，确认未退款。',
  'receipt.invalid': '回执字段无效，需与商户核对',
  'receipt.incomplete': '回执不完整，需与商户核对',
  'receipt.mismatch': '实际回执与预期不符',
  'approval.expired': '审批超时',
  'receipt.not_found': '无法确认退款结果，请核对回执',
  'intent.conflicting_instructions': '工单明确要求不退款，与提交操作冲突',
  'order.timeout': '订单查询超时',
  'credential.inactive': '执行凭据已失效',
  'approval.credential_inactive': '审批人的授权已失效，需重新提交',
  'approval.integrity': '审批记录与历史证据不一致，已停止写入',
  'approval.invalid': '审批与当前操作不匹配',
  'provider.timeout': '外部服务连接超时',
  'model.changed': '模型路由或部署配置已变更，请核对后重新提交',
  'model.release_missing': '尚未部署经审核的评估记录',
  'model.release_integrity': '评估或审计记录与部署证据不符',
  'model.release_expired': '评估记录不在有效期内，请核对时钟或重新评估',
  'model.release_route': '当前模型、请求格式或计价与评估配置不符',
  'model.release_policy': '当前工作区策略与评估时的策略不符',
  'model.release_criteria': '候选模型未满足部署要求',
  'model.unavailable': '当前工作区未配置远程模型',
  'evaluation.changed': '测试集或模型名称与原记录不符',
  'connector.changed': '业务系统连接配置已变更，已停止访问',
  'provider.limit': '外部服务响应超时或数据量超限',
  'provider.encoding': '外部服务响应编码不受支持',
  'model.invalid_call': '模型未生成有效的工具提议',
}
export function explain(rule?: string | null) {
  return rule ? (rules[rule] ?? rule) : '暂无判定'
}
export function money(cents: number, compact = false) {
  return (
    '¥' +
    (cents / 100).toLocaleString('zh-CN', {
      minimumFractionDigits: compact && cents % 100 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    })
  )
}
export function clock(ms: number, full = false) {
  const d = new Date(ms)
  const parts = d.toLocaleTimeString('zh-CN', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
  return full
    ? [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join(
        '-',
      ) +
        ' ' +
        parts
    : parts
}
export function timeLabel(ms: number) {
  const d = new Date(ms),
    now = new Date()
  return (
    (now.toDateString() === d.toDateString() ? '今天' : d.getMonth() + 1 + '月' + d.getDate() + '日') +
    ' ' +
    clock(ms)
  )
}
export function duration(ms: number) {
  if (ms < 1000) return Math.max(0, Math.round(ms)) + ' ms'
  if (ms < 60000) return (ms / 1000).toFixed(1) + ' s'
  if (ms < 3600000) return Math.floor(ms / 60000) + ' 分 ' + Math.floor((ms / 1000) % 60) + ' 秒'
  return Math.floor(ms / 3600000) + ' 时 ' + Math.floor((ms / 60000) % 60) + ' 分'
}
export function shortId(id: string) {
  return id.slice(0, id.indexOf('_') + 1) + id.split('_').at(-1)?.slice(0, 8)
}
export function agentLabel(agent: string) {
  if (agent === 'refund-assistant') return '客服 Agent'
  if (agent === 'order-reader') return '订单查询 Agent'
  if (agent === 'returns-desk') return '售后 Agent'
  return agent
}

export function limitsFor(policy: Policy, agent: string) {
  const grant =
    policy.agent_grants && Object.hasOwn(policy.agent_grants, agent) ? policy.agent_grants[agent] : undefined
  const readOnly = grant?.allow_refunds === false
  const hard = readOnly ? 0 : Math.min(policy.hard_limit_cents, grant?.hard_limit_cents ?? Infinity)
  const auto = Math.min(hard, policy.auto_limit_cents, grant?.auto_limit_cents ?? Infinity)
  return { readOnly, auto, hard }
}
export function runTitle(run: Run) {
  return tools[run.intent.tool] + ' · ' + run.intent.order_id
}
export const canReview = (role: Role) => role === 'admin' || role === 'reviewer'
export const canSubmit = (role: Role) => role === 'admin' || role === 'operator'
export const active = (run: Run) =>
  ['queued', 'running', 'retrying', 'awaiting_approval'].includes(run.status)

export function cents(value: string): number {
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(value)) return NaN
  const [whole, decimal = ''] = value.split('.')
  return Number(whole) * 100 + Number(decimal.padEnd(2, '0'))
}
