import { phrase } from './i18n'
// Keep the self-hosted quick start read-only. Never interpolate live credentials.
export function examples(origin: string, demo: boolean) {
  const base = JSON.stringify(origin)
  const order = demo ? 'ORD-7829' : 'REPLACE-ORDER-ID'
  const key = demo ? 'demo-order-001' : 'ticket-42:lookup'
  const intent = demo
    ? { order_id: order, amount_cents: 500000 }
    : { tool: 'orders.lookup', order_id: order, amount_cents: 0 }
  const python = `${demo ? '' : 'import os\n'}from blackbox_sdk import Blackbox

client = Blackbox(
    ${base},
    ${demo ? 'demo=True' : 'token=os.environ["BB_TOKEN"]'},
)
run = client.${demo ? 'refund' : 'lookup'}(
    "${order}",${demo ? ' 500_000,' : ''} key="${key}"
)
print(client.wait(run["id"])["status"])`
  const typescript = `import { Blackbox } from '@agent-blackbox/sdk'

${demo ? '' : "const token = process.env.BB_TOKEN\nif (!token) throw Error('Missing BB_TOKEN')\n"}const client = new Blackbox({
  baseUrl: ${base},
  ${demo ? 'demo: true' : 'token'},
})
const run = await client.${demo ? 'refund' : 'lookup'}(
  '${order}',${demo ? ' 500_000,' : ''} { key: '${key}' },
)
console.log((await client.wait(run.id)).status)`
  const curl = [
    "curl --fail-with-body -X POST '" + origin + "/v1/runs'",
    "-H 'Content-Type: application/json'",
    "-H 'Idempotency-Key: " + key + "'",
    demo ? "-H 'X-Blackbox-Client: console'" : '-H "Authorization: Bearer $BB_TOKEN"',
    "-d '" + JSON.stringify({ intent }) + "'",
  ].join(' ' + String.fromCharCode(92) + '\n  ')
  const mcp = phrase(
    '# Requires agent-blackbox-sdk[mcp]\n# Inject a single-agent operator token from your secret manager\nexport BB_URL={0}\nexport BB_MCP_ALLOW_REFUNDS=0\nblackbox-mcp',
    base,
  )
  return [
    { label: 'Python SDK', code: python },
    { label: 'TypeScript', code: typescript },
    { label: 'cURL', code: curl },
    ...(demo ? [] : [{ label: 'MCP', code: mcp }]),
  ]
}
