import { counted, byLocale, tr } from '../i18n'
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
export const tools = byLocale<Record<string, [string, LucideIcon, string]>>(() => ({
  'catalog.lookup': [tr('Product catalog'), PackageSearch, 'blue'],
  'inventory.check': [tr('Stock lookup'), Boxes, 'violet'],
  'delivery.quote': [tr('Shipping quote'), Truck, 'green'],
  'inventory.reserve': [tr('Stock reservation'), PackageCheck, 'amber'],
}))
export const title = (name: string) => tools()[name]?.[0] ?? name
export const symbol = (name: string) => tools()[name]?.[1] ?? PlugZap
export const tone = (name: string) => tools()[name]?.[2] ?? 'blue'
export const fields = byLocale<Record<string, string>>(() => ({
  sku: tr('Product SKU'),
  warehouse: tr('Warehouse'),
  quantity: tr('Requested quantity'),
  region: tr('Region'),
  weight_grams: tr('Unit weight'),
  product: tr('Product name'),
  stock_version: tr('Stock version'),
  fee_cents: tr('Estimated shipping'),
  available: tr('Available inventory'),
  reservation_id: tr('Reservation ID'),
  reserved: tr('Reserved quantity'),
  remaining: tr('Stock remaining'),
  version: tr('New version'),
  eta_days: tr('Transit days'),
}))
export const areas = byLocale<Record<string, string>>(() => ({
  east: tr('East China'),
  south: tr('South China'),
  north: tr('North China'),
  west: tr('West China'),
}))
export const controllers = byLocale(() => ({
  'local-v2': tr('Local planner v2'),
  'local-v1': tr('Local planner v1'),
  sdk: tr('SDK controller'),
  remote: tr('Remote model'),
}))
export const labels = byLocale<Record<string, string>>(() => ({
  ...releaseReasons(),
  'runtime.grant_changed': tr('The agent grant changed. The original session stopped.'),
  'runtime.route_changed': tr('The tool manifest or model route changed.'),
  'runtime.actor_revoked': tr('The requester lost access.'),
  'runtime.reviewer_revoked': tr('The reviewer lost access.'),
  'runtime.deadline': tr('Session deadline exceeded.'),
  'runtime.approval_expired': tr('Human approval expired.'),
  'runtime.approval_changed': tr('Policy or approval evidence changed.'),
  'runtime.checkpoint_changed': tr('Stored state conflicts with the audit evidence.'),
  'runtime.stock_changed': tr(
    'Stock version changed. The old request cannot write. Check stock and start a new session.',
  ),
  'runtime.stock_insufficient': tr('Insufficient stock. Further calls stopped.'),
  'runtime.quantity_limit': tr("Quantity exceeds this agent's per-request limit."),
  'runtime.cancelled': tr('The requester or an operator cancelled the session.'),
  'runtime.rejected': tr('The reviewer rejected this request.'),
  'runtime.step_limit': tr('Session step limit reached.'),
  'runtime.unit_limit': tr('Insufficient units for the target tool.'),
  'runtime.arguments_changed': tr('Arguments do not match the authorized input.'),
  'runtime.tool_denied': tr('Proposal outside the granted tool scope.'),
  'runtime.model_stopped': tr('The model chose to stop.'),
  'runtime.model_invalid': tr('Model proposal failed validation.'),
  'runtime.model_limit': tr('Model call limit reached.'),
  'runtime.context_limit': tr('Turn context exceeds the transfer limit.'),
  'runtime.product_missing': tr('This tenant has no record of this product.'),
  'runtime.suspended': tr('Execution paused.'),
  'runtime.provider_refused': tr('Provider declined the call or returned invalid data.'),
  'runtime.provider_unavailable': tr('Provider temporarily unavailable.'),
  'runtime.response_mismatch': tr('Tool call ID differs from the request.'),
  'runtime.schema_mismatch': tr('Tool output failed field validation.'),
  'runtime.receipt_mismatch': tr(
    'The receipt conflicts with the approval. Check the original operation. Do not resubmit.',
  ),
  'runtime.action_pin': tr(
    'Grant fingerprint missing or invalid. Ask an administrator to check the tool and source.',
  ),
  'runtime.dispatch_disabled': tr('Original dispatch service unavailable. Check the deployment.'),
  'runtime.record_invalid': tr('The observed ID or version does not meet update requirements.'),
  'runtime.version_reserved': tr('A dispatch exists for this record version. Check the original session.'),
  'runtime.action_declined': tr(
    'The provider confirmed no change was applied. Check record version and approval deadline.',
  ),
  'runtime.receipt_invalid': tr('Invalid external receipt or access denied.'),
  'runtime.receipt_pending': tr('No valid receipt from the provider yet.'),
  'runtime.dispatch_missing': tr(
    'Original dispatch record missing. Ask an administrator to inspect the events.',
  ),
  'runtime.dispatch_changed': tr('Dispatch record conflicts with audit evidence.'),
  'runtime.action_route_changed': tr(
    'Receipt provider changed. Ask an administrator to restore the original route.',
  ),
}))
export function explainRuntime(key: string) {
  return labels()[key] ?? key
}
export const activeSession = (s: SessionStatus) =>
  ['running', 'queued', 'retrying', 'awaiting_approval', 'awaiting_input'].includes(s)
export function formatValue(key: string, val: unknown) {
  if (key === 'fee_cents' && typeof val === 'number') return money(val)
  if (key === 'region') return areas()[String(val)] ?? String(val)
  if (key === 'weight_grams') return String(val) + ' g'
  if (key === 'eta_days') return counted(String(val), ' days')
  if (typeof val === 'boolean') return val ? tr('Yes') : tr('No')
  return String(val)
}
export function graph(targets: string[], manifest: Manifest[]) {
  const ordered = new Map<string, Manifest>(),
    visiting = new Set<string>()
  const ports = new Map<string, Port>()
  let reason = tr('Missing tool dependencies. Ask an administrator to check grants.')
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
          reason =
            tr('Conflicting constraints for input ') + key + tr('. Remove the conflicting observation.')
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
    reason = tr('A session supports 16 tools and 24 input fields. Remove optional observations.')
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
