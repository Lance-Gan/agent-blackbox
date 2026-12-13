import { Boxes, PackageCheck, PackageSearch, Truck, PlugZap, type LucideIcon } from 'lucide-react'
import type {
  Manifest,
  AgentSession,
  Port,
  RuntimeCatalog,
  SessionStatus,
  Stock,
} from '../../../sdk/typescript/src/runtime'
import { useQuery } from '@tanstack/react-query'
import { request, useApi } from '../api'
import type { AuditEvent } from '../types'
import { money } from '../format'
import { releaseReasons } from './releaseReasons'

export const sessions = '/v1/runtime/sessions'
// The two reads can straddle a worker commit. Poll even a terminal session until
// the observed event sequence matches, so panes never export a stale prefix.
export function useSessionEvents(path: string, row: AgentSession | undefined) {
  const endpoint = path + '/events'
  const matches = (trail: AuditEvent[] | undefined) =>
    Boolean(
      row &&
      trail &&
      row.events.length === trail.length &&
      trail.every((e, i) => e.sequence === row.events[i]),
    )
  const result = useQuery<AuditEvent[]>({
    queryKey: [endpoint],
    queryFn: ({ signal }) => request<AuditEvent[]>(endpoint, 'GET', undefined, undefined, signal),
    enabled: !!row,
    refetchInterval: (q) =>
      !row || q.state.error
        ? false
        : !matches(q.state.data)
          ? 1200
          : activeSession(row.status)
            ? 3500
            : false,
  })
  return { ...result, synced: matches(result.data) }
}
export const useCatalog = () => useApi<RuntimeCatalog>('/v1/runtime/catalog')
export const useStock = (enabled = true) => useApi<Stock[]>('/v1/runtime/inventory', enabled)
export const tools: Record<string, [string, LucideIcon, string]> = {
  'catalog.lookup': ['商品目录', PackageSearch, 'blue'],
  'inventory.check': ['库存查询', Boxes, 'violet'],
  'delivery.quote': ['运费试算', Truck, 'green'],
  'inventory.reserve': ['库存预留', PackageCheck, 'amber'],
}
export const title = (name: string) => tools[name]?.[0] ?? name
export const symbol = (name: string) => tools[name]?.[1] ?? PlugZap
export const tone = (name: string) => tools[name]?.[2] ?? 'blue'
export const fields: Record<string, string> = {
  sku: '商品 SKU',
  warehouse: '发货仓',
  quantity: '申请件数',
  region: '收货区域',
  weight_grams: '单件重量',
  product: '商品名称',
  stock_version: '库存版本',
  fee_cents: '预估运费',
  available: '可用库存',
  reservation_id: '预留凭证',
  reserved: '已预留',
  remaining: '剩余库存',
  version: '更新版本',
  eta_days: '运输天数',
}
export const areas: Record<string, string> = { east: '华东', south: '华南', north: '华北', west: '西部' }
export const controllers = {
  'local-v2': '本地策略 v2',
  'local-v1': '本地策略 v1',
  sdk: 'SDK 控制器',
  remote: '远程模型',
}
export const labels: Record<string, string> = {
  ...releaseReasons,
  'runtime.grant_changed': 'Agent 授权已变更，原会话停止执行。',
  'runtime.route_changed': '工具清单或模型路由已变化。',
  'runtime.actor_revoked': '发起人权限已失效。',
  'runtime.reviewer_revoked': '审批人的权限已失效。',
  'runtime.deadline': '会话已超过执行时限。',
  'runtime.approval_expired': '人工审批已过期。',
  'runtime.approval_changed': '策略或审批依据已改变。',
  'runtime.checkpoint_changed': '持久化状态与审计证据不一致。',
  'runtime.stock_changed': '库存版本已变化，旧申请无法继续写入。请重新查询后发起新会话。',
  'runtime.stock_insufficient': '可用库存不足，已停止后续调用。',
  'runtime.quantity_limit': '申请数量超过该 Agent 的单次上限。',
  'runtime.cancelled': '提交人或操作员取消了会话。',
  'runtime.rejected': '审核人已拒绝本次申请。',
  'runtime.step_limit': '会话步数已达上限。',
  'runtime.unit_limit': '剩余执行单位不足以调用目标工具。',
  'runtime.arguments_changed': '工具参数与已授权输入不一致。',
  'runtime.tool_denied': '提议超出已授权工具范围。',
  'runtime.model_stopped': '模型选择停止执行。',
  'runtime.model_invalid': '模型返回的提议未通过校验。',
  'runtime.model_limit': '模型请求次数已达上限。',
  'runtime.context_limit': '本轮上下文超出传输上限。',
  'runtime.product_missing': '当前租户没有该商品记录。',
  'runtime.suspended': '工作区已暂停执行。',
  'runtime.provider_refused': '服务拒绝调用或返回了无效数据。',
  'runtime.provider_unavailable': '服务暂时不可用。',
  'runtime.response_mismatch': '工具返回的调用标识与请求不匹配。',
  'runtime.schema_mismatch': '工具结果未通过字段校验。',
  'runtime.receipt_mismatch': '回执与获批内容不一致，请核对原操作，勿重复提交。',
  'runtime.action_pin': '授权指纹缺失或已失效，请联系管理员核对工具和来源。',
  'runtime.dispatch_disabled': '原派发服务不可用，请核对部署配置。',
  'runtime.record_invalid': '读取到的标识或版本不符合更新要求。',
  'runtime.version_reserved': '该记录版本已有派发记录，请查询原会话。',
  'runtime.action_declined': '外部服务确认未应用本次变更，请核对记录版本和审批时限。',
  'runtime.receipt_invalid': '外部回执格式异常或服务拒绝访问。',
  'runtime.receipt_pending': '外部服务尚未提供有效回执。',
  'runtime.dispatch_missing': '未找到原派发凭证，请由管理员核查事件记录。',
  'runtime.dispatch_changed': '派发凭证与审计证据不一致。',
  'runtime.action_route_changed': '回执服务已变更，请由管理员恢复原路由。',
}
export function explainRuntime(key: string) {
  return labels[key] ?? key
}
export const activeSession = (s: SessionStatus) =>
  ['running', 'queued', 'retrying', 'awaiting_approval', 'awaiting_input'].includes(s)
export function formatValue(key: string, val: unknown) {
  if (key === 'fee_cents' && typeof val === 'number') return money(val)
  if (key === 'region') return areas[String(val)] ?? String(val)
  if (key === 'weight_grams') return String(val) + ' g'
  if (key === 'eta_days') return String(val) + ' 天'
  if (typeof val === 'boolean') return val ? '是' : '否'
  return String(val)
}
export function graph(targets: string[], manifest: Manifest[]) {
  const ordered = new Map<string, Manifest>(),
    visiting = new Set<string>()
  const ports = new Map<string, Port>()
  let reason = '当前工具依赖不完整，请联系管理员检查授权。'
  const add = (name: string): boolean => {
    if (ordered.has(name)) return true
    const tool = manifest.find((item) => item.name === name)
    if (!tool || visiting.has(name)) return false
    visiting.add(name)
    for (const [key, port] of Object.entries(tool.inputs)) {
      if (port.source) {
        if (!add(port.source)) return false
        const parent = ordered.get(port.source)
        if (parent?.effect !== 'read' || parent.outputs[port.field ?? key]?.kind !== port.kind) return false
      } else {
        const prior = ports.get(key)
        if (
          prior &&
          (prior.kind !== port.kind ||
            prior.minimum !== port.minimum ||
            prior.maximum !== port.maximum ||
            JSON.stringify(prior.choices) !== JSON.stringify(port.choices))
        ) {
          reason = '同名输入 ' + key + ' 的约束冲突，请移除冲突的观察。'
          return false
        }
        ports.set(key, port)
      }
    }
    visiting.delete(name)
    ordered.set(name, tool)
    return true
  }
  let valid = targets.every(add)
  if (valid && (ports.size > 24 || ordered.size > 16)) {
    reason = '单次会话最多使用 16 个工具与 24 个输入字段，请减少可选观察。'
    valid = false
  }
  return {
    valid,
    reason: valid ? undefined : reason,
    tools: [...ordered.values()],
    ports: [...ports.entries()],
    units: [...ordered.values()].reduce((a, t) => a + t.units, 0),
  }
}
