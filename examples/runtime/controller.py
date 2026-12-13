"""Run a two-turn external controller against the local demo. Read only."""

from blackbox_sdk import Blackbox

client = Blackbox(demo=True)
state = client.start_session(
    {
        "agent": "stock-reader",
        "objective": "查询商品所在仓库与实时库存",
        "model": "sdk",
        "target": "inventory.check",
        "inputs": {"sku": "SKU-1001"},
    },
    key="read-stock-example-v1",
)
state = client.wait_session(state["id"])
while state["status"] == "awaiting_input":
    # A model can choose among these candidates. Keep the authorized arguments intact.
    selected = state["candidates"][0]
    print(selected["tool"], selected["arguments"])
    client.propose(
        state["id"],
        turn=state["turn"],
        tool=selected["tool"],
        arguments=selected["arguments"],
        rationale="Read the next required observation",
    )
    state = client.wait_session(state["id"])
print(state["status"], state["result"])
