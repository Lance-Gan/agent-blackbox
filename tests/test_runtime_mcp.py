"""Runtime HTTPS and MCP may be chained, never discovered or used interchangeably."""

import json
from contextlib import ExitStack

import httpx
import pytest
from pydantic import ValidationError
from test_agent_runtime import Harness
from test_runtime_adapters import CONFIG, CRM, ENDPOINT, PLANNER, RATE, reply, submit

from blackbox import service
from blackbox.config import Settings
from blackbox.connectors import PROTOCOL
from blackbox.ports import Refused
from blackbox.runtime.adapters import McpReader, ReadGateway
from blackbox.runtime.catalog import manifests, update_profile
from blackbox.runtime.contracts import Grant, GrantChange

MCP = "https://pricing.example/mcp"
MIXED = {
    **CONFIG,
    "runtime_tools": [CRM],
    "runtime_mcp_tools": [RATE],
    "runtime_mcp_url": MCP,
    "runtime_mcp_key": "separate-mcp-key",
}


@pytest.mark.parametrize(
    "override",
    [
        {"runtime_mcp_key": None},
        {"runtime_mcp_url": None},
        {"runtime_mcp_url": "http://pricing.example/mcp"},
        {"runtime_mcp_url": "https://pricing.example/mcp?token=foo"},
        {"runtime_mcp_tools": []},
        {"runtime_mcp_tools": [CRM]},
        {"runtime_mcp_tools": [RATE, RATE]},
        {"runtime_mcp_tools": [{**RATE, "name": "refunds.receipt"}]},
        {"runtime_mcp_tools": [{**RATE, "effect": "write"}]},
        {"runtime_mcp_tools": [{**RATE, "driver": "native"}]},
        {"mode": "demo"},
    ],
)
def test_registration_is_tenant_bound_and_requires_unambiguous_immutable_tools(override):
    with pytest.raises(ValidationError):
        Settings(_env_file=None, **{"mode": "self-hosted", **MIXED, **override})


def test_two_drivers_and_isolated_clients_cannot_fall_back_or_send_writes():
    settings = Settings(_env_file=None, mode="self-hosted", **MIXED)
    tools = manifests(settings, "alpha")
    assert tools["crm.lookup"].driver == "https"
    mcp = tools["pricing.discount"]
    assert mcp.driver == "mcp" and mcp.effect == "read"
    assert "pricing.discount" not in manifests(settings, "beta")
    with httpx.Client(
        transport=httpx.MockTransport(lambda req: pytest.fail(str(req.url)))
    ) as client:
        reader = McpReader(MCP, "key", client)
        for wrong in [tools["crm.lookup"], mcp.model_copy(update={"effect": "write"})]:
            with pytest.raises(Refused, match=r"runtime\.tool_denied"):
                reader.read("id", wrong, {})
        for manifest in (mcp, tools["inventory.reserve"]):
            with pytest.raises(Refused, match=r"runtime\.tool_denied"):
                ReadGateway({"https": reader}).read("id", manifest, {})


@pytest.mark.parametrize(
    "fault,reason",
    [
        ("none", None),
        ("retry", None),
        ("missing_capability", "runtime.provider_refused"),
        ("wrong_id", "runtime.provider_refused"),
        ("wrong_protocol", "runtime.provider_refused"),
        ("text_only", "runtime.provider_refused"),
        ("tool_error", "runtime.provider_refused"),
        ("flag_type", "runtime.provider_refused"),
        ("wrong_type", "runtime.schema_mismatch"),
        ("extra", "runtime.schema_mismatch"),
        ("redirect", "runtime.provider_refused"),
        ("unavailable", "runtime.provider_unavailable"),
        ("changed", "runtime.route_changed"),
    ],
)
def test_two_remote_rounds_mix_https_and_mcp_with_strict_envelopes_and_no_discovery(
    database, monkeypatch, fault, reason
):
    h = Harness(database, **MIXED)
    update_profile(
        h.db,
        h.settings,
        h.admin,
        "crm-agent",
        GrantChange(
            revision=0, grant=Grant(tools=["crm.lookup", "pricing.discount"], allow_remote=True)
        ),
    )
    sessions = []
    attempts = []
    closed = []
    turns = []
    traffic = []

    def handle(request):
        url = str(request.url)
        traffic.append(url)
        if url == PLANNER:
            assert request.headers["authorization"] == "Bearer model-api-secret"
            context = json.loads(json.loads(request.content)["input"])
            which = context["options"][0]["name"]
            turns.append(which)
            return httpx.Response(200, json=reply(which))
        if url == ENDPOINT:
            assert request.headers["authorization"] == "Bearer tool-api-secret"
            body = json.loads(request.content)
            assert body["tool"] == "crm.lookup" and body["arguments"] == {"customer": "buyer-123"}
            return httpx.Response(
                200, json={"call_id": body["call_id"], "output": {"tier": "gold"}}
            )
        assert url == MCP and request.headers["authorization"] == "Bearer separate-mcp-key"
        if request.method == "DELETE":
            closed.append(request.headers["Mcp-Session-Id"])
            return httpx.Response(204)
        body = json.loads(request.content)
        if body["method"] == "initialize":
            assert "Mcp-Session-Id" not in request.headers
            if fault == "redirect":
                return httpx.Response(307, headers={"Location": ENDPOINT})
            sessions.append(body["id"])
            return httpx.Response(
                200,
                headers={"Mcp-Session-Id": sessions[-1]},
                json={
                    "jsonrpc": "2.0",
                    "id": body["id"],
                    "result": {
                        "protocolVersion": "unsupported" if fault == "wrong_protocol" else PROTOCOL,
                        "capabilities": "tools" if fault == "missing_capability" else {"tools": {}},
                    },
                },
            )
        assert request.headers["Mcp-Protocol-Version"] == PROTOCOL
        assert request.headers["Mcp-Session-Id"] == sessions[-1]
        if body["method"] == "notifications/initialized":
            assert "id" not in body
            return httpx.Response(202)
        assert body["method"] == "tools/call"
        assert body["params"] == {"name": "pricing.discount", "arguments": {"level": "gold"}}
        attempts.append(body["id"])
        if fault == "unavailable" or (fault == "retry" and len(attempts) == 1):
            return httpx.Response(503)
        result = {
            "structuredContent": {"percent": 15},
            "content": [{"type": "text", "text": '{"percent":99}'}],
        }
        if fault == "text_only":
            del result["structuredContent"]
        if fault == "tool_error":
            result["isError"] = True
        if fault == "flag_type":
            result["isError"] = 0
        if fault == "extra":
            result["structuredContent"]["extra"] = "discarded"
        if fault == "wrong_type":
            result["structuredContent"]["percent"] = True
        return httpx.Response(
            200,
            json={
                "jsonrpc": "2.0",
                "id": "stale" if fault == "wrong_id" else attempts[-1],
                "result": result,
            },
        )

    clients = []

    def factory(config):
        clients.append(httpx.Client(transport=httpx.MockTransport(handle)))
        return clients[-1]

    monkeypatch.setattr(service, "client", factory)
    with ExitStack() as stack:
        h.executor = service.session_executor(h.db, h.settings, stack)
        item = submit(h)
        if fault == "changed":
            h.executor.config = h.settings.model_copy(
                update={"runtime_mcp_url": "https://other.example/mcp"}
            )
        final = h.drain(item)
    assert len(clients) == 3 and all(client.is_closed for client in clients)
    assert final.error == reason
    assert (
        "discarded" not in final.model_dump_json()
        and "separate-mcp-key" not in final.model_dump_json()
    )
    assert h.receipts() == 0
    if fault == "changed":
        assert traffic == []
        return
    assert turns == ["crm.lookup", "pricing.discount"] and traffic.count(ENDPOINT) == 1
    assert len(set(attempts)) == len(attempts)
    if fault not in ("missing_capability", "wrong_protocol"):
        assert sessions == closed
    if reason:
        assert final.result is None and len(final.history) == 1
    else:
        assert final.status == "succeeded" and final.result == {"percent": 15}
        assert final.model_calls == 2 and final.spent == 4
        assert final.retries == int(fault == "retry")
        assert len(attempts) == 1 + final.retries
