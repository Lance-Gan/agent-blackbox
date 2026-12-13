import { Blackbox } from '@agent-blackbox/sdk'

const client = new Blackbox({ baseUrl: 'http://127.0.0.1:8787', demo: true })
const initial = await client.startSession({
  agent: 'stock-reader',
  objective: '查询商品所在仓库与实时库存',
  model: 'sdk',
  target: 'inventory.check',
  inputs: { sku: 'SKU-1001' },
}, { key: 'read-stock-js-v1' })
let state = await client.waitSession(initial.id)
while (state.status === 'awaiting_input') {
  const [candidate] = state.candidates
  console.log(candidate.tool, candidate.arguments)
  await client.propose(state.id, {
    turn: state.turn, tool: candidate.tool, arguments: candidate.arguments,
    rationale: 'Read the next required observation',
  })
  state = await client.waitSession(state.id)
}
console.log(state.status, state.result)
