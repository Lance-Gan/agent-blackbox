import asyncio

import pytest
from blackbox_sdk import BlackboxError
from blackbox_sdk.mcp_server import create_server
from mcp import Client


class Machine:
    def __init__(self, **identity):
        self.calls = []
        self.identity = {
            "mode": "self-hosted",
            "role": "operator",
            "agent": "returns-desk",
            **identity,
        }

    def me(self):
        return self.identity

    def refund(self, order_id, cents, **kwargs):
        self.calls.append((order_id, cents, kwargs))
        return {
            "id": "run_example",
            "status": "awaiting_approval",
            "sandbox": False,
            "intent": {"tool": "payments.refund", "order_id": order_id, "amount_cents": cents},
            "decision": {
                "verdict": "approval",
                "rule": "refund.auto_limit",
                "fingerprint": "private",
            },
            "approval_id": "private",
            "proposal": {"rationale": "private"},
        }

    def get_run(self, run_id):
        raise BlackboxError("run_not_found", "private context")


@pytest.mark.parametrize(
    "bad",
    [{"mode": "demo"}, {"role": "admin"}, {"role": "reviewer"}, {"agent": None}, {"agent": ""}],
)
def test_requires_bound_machine(bad):
    with pytest.raises(ValueError, match="agent-bound"):
        create_server(Machine(**bad), allow_refunds=True)


def test_official_client_observes_only_minimum_tool_contract():
    machine = Machine()
    key = "blackbox_request_refund"
    body = {
        "order_id": "ORD-7829",
        "case_id": "CAD-21",
        "amount_cents": 111_111,
        "reason": "Refund",
    }

    async def session():
        async with Client(create_server(machine)) as read:
            tools = (await read.list_tools()).tools
            assert {t.name for t in tools} == {"blackbox_lookup_order", "blackbox_run"}
            assert (await read.call_tool(key, body)).is_error
        async with Client(create_server(machine, allow_refunds=True)) as client:
            for extra in [
                {"tenant": "beta"},
                {"amount_cents": 111111.0},
                {"model": "remote"},
                {"case_id": "../"},
                {"approved": True},
            ]:
                assert (await client.call_tool(key, {**body, **extra})).is_error
            assert not machine.calls
            result = await client.call_tool(key, body)
            assert result.structured_content["status"] == "awaiting_approval"
            assert "private" not in result.model_dump_json()
            missing = await client.call_tool("blackbox_run", {"run_id": "run_other"})
            assert missing.is_error and "run_not_found" in missing.model_dump_json()
            assert "private" not in missing.model_dump_json()

    asyncio.run(session())
    assert machine.calls == [
        (
            "ORD-7829",
            111_111,
            {
                "agent": "returns-desk",
                "key": "mcp:refund:CAD-21",
                "refund_reference": "CAD-21",
                "reason": "Refund",
            },
        )
    ]
