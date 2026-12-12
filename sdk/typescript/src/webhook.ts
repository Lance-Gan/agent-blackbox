import type { AuditEvent } from './index.js'

export type VerifiedWebhook = { deliveryId: string; timestamp: number; event: AuditEvent }
export type WebhookOptions = {
  headers: Headers | Readonly<Record<string, string>>
  body: Uint8Array
  secret: string
  tenant: string
  /** Trusted local Unix time in seconds, normally omitted. */
  now?: number
}

export class WebhookError extends Error {
  constructor() {
    super('Invalid webhook delivery')
    this.name = 'WebhookError'
  }
}

function validEvent(value: unknown, tenant: string): value is AuditEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const event = value as Partial<AuditEvent>
  return (
    Object.keys(event).length === 9 &&
    event.tenant === tenant &&
    typeof event.actor === 'string' &&
    typeof event.kind === 'string' &&
    (event.run_id === null || typeof event.run_id === 'string') &&
    typeof event.sequence === 'number' &&
    Number.isSafeInteger(event.sequence) &&
    event.sequence > 0 &&
    typeof event.at === 'number' &&
    Number.isSafeInteger(event.at) &&
    event.at >= 0 &&
    typeof event.data === 'object' &&
    event.data !== null &&
    !Array.isArray(event.data) &&
    typeof event.hash === 'string' &&
    /^[0-9a-f]{64}$/.test(event.hash) &&
    typeof event.previous_hash === 'string' &&
    /^[0-9a-f]{64}$/.test(event.previous_hash)
  )
}

/** Verify the original request body. Persist (tenant, deliveryId) for idempotency. */
export async function verifyWebhook({
  headers,
  body,
  secret,
  tenant,
  now = Math.floor(Date.now() / 1000),
}: WebhookOptions): Promise<VerifiedWebhook> {
  if (
    typeof secret !== 'string' ||
    [...secret].length < 32 ||
    typeof tenant !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(tenant) ||
    !Number.isSafeInteger(now) ||
    now < 0
  )
    throw new TypeError('Invalid webhook verifier configuration')
  const values = new Map<string, string>()
  const pairs = headers instanceof Headers ? headers.entries() : Object.entries(headers)
  for (const [name, value] of pairs) {
    const key = name.toLowerCase()
    if (!['x-blackbox-timestamp', 'x-blackbox-delivery', 'x-blackbox-signature'].includes(key)) continue
    if (values.has(key) || typeof value !== 'string') throw new WebhookError()
    values.set(key, value)
  }
  const stamp = values.get('x-blackbox-timestamp') ?? ''
  const deliveryId = values.get('x-blackbox-delivery') ?? ''
  const signature = values.get('x-blackbox-signature') ?? ''
  if (
    !(body instanceof Uint8Array) ||
    body.byteLength === 0 ||
    body.byteLength > 1048576 ||
    !/^[1-9][0-9]{0,11}$/.test(stamp) ||
    !/^wh_[a-f0-9]{32}$/.test(deliveryId) ||
    !/^v1=[0-9a-f]{64}$/.test(signature) ||
    Math.abs(now - Number(stamp)) > 300
  )
    throw new WebhookError()
  const encoder = new TextEncoder()
  const prefix = encoder.encode(stamp + '.' + deliveryId + '.')
  // Take a single snapshot before awaiting crypto. Parse exactly the bytes that were signed.
  const message = new Uint8Array(prefix.length + body.length)
  message.set(prefix)
  message.set(body, prefix.length)
  const mac = new Uint8Array(32)
  for (let i = 0; i < mac.length; i++) mac[i] = parseInt(signature.slice(3 + i * 2, 5 + i * 2), 16)
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  )
  if (!(await crypto.subtle.verify('HMAC', key, mac, message))) throw new WebhookError()
  let event: unknown
  try {
    event = JSON.parse(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(message.subarray(prefix.length)),
    )
  } catch {
    throw new WebhookError()
  }
  if (!validEvent(event, tenant)) throw new WebhookError()
  return { deliveryId, timestamp: Number(stamp), event }
}
