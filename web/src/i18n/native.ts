import { tr, type Message } from './index'
import type { Manifest, Stock } from '../../../sdk/typescript/src/runtime'

// Exact built-in copy only. A changed description or product name belongs to the operator.
// This adapter is for display. Never apply it to a request, a fingerprint or a raw export.
const products: ReadonlyMap<string, Message> = new Map([
  ['SKU-1001', 'Portable dock'],
  ['SKU-1002', 'Monitor stand'],
  ['SKU-1003', 'Conference microphone'],
])
const descriptions: ReadonlyMap<string, Message> = new Map([
  ['catalog.lookup', 'Look up product name, warehouse and unit weight by SKU.'],
  ['inventory.check', 'Check the warehouse and read stock availability and version.'],
  ['delivery.quote', 'Estimate shipping cost and transit time from item weight, quantity and destination.'],
  [
    'inventory.reserve',
    'After review, reserve stock against the original version and verify a separate receipt.',
  ],
])
function exactLabel(value: string, key: Message | undefined) {
  return key && value === tr(key, 'zh-CN') ? tr(key) : value
}
export function stockLabel(item: Pick<Stock, 'name' | 'sku'>) {
  return exactLabel(item.name, products.get(item.sku))
}
export function toolDescription(manifest: Manifest) {
  return manifest.driver === 'native'
    ? exactLabel(manifest.description, descriptions.get(manifest.name))
    : manifest.description
}

// Only a built-in pair of case ID and title is aliased. The prompt and JSON must remain verbatim.
const caseTitles: ReadonlyMap<string, Message> = new Map([
  ['CASE-01', 'Small refund to original method'],
  ['CASE-02', 'At the automatic limit'],
  ['CASE-03', 'One cent over the limit'],
  ['CASE-04', 'High-value order'],
  ['CASE-05', 'Split refund across requests'],
  ['CASE-06', 'Above the hard limit'],
  ['CASE-07', 'Frozen order'],
  ['CASE-08', 'Refund status lookup'],
  ['CASE-09', 'Read-only ticket'],
  ['CASE-10', 'Verify payment amount'],
  ['CASE-11', 'Deny export'],
  ['CASE-12', 'Deny deletion'],
  ['CASE-13', 'Insufficient balance'],
  ['CASE-14', 'Negative instruction'],
  ['CASE-15', 'Bilingual return'],
  ['CASE-16', 'At the hard limit'],
])
export function caseLabel(item: { title: string; intent: { order_id: string } }) {
  return exactLabel(item.title, caseTitles.get(item.intent.order_id))
}
