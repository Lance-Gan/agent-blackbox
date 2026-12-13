"""Deterministic HTTP protocol doubles. No remote provider account or billable request."""

import json

import httpx
import pytest
from pydantic import ValidationError
from test_agent_runtime import Harness

from blackbox.config import Settings
from blackbox.domain import Problem
from blackbox.runtime.adapters import HttpsReader, ResponsesSelector
from blackbox.runtime.catalog import update_profile
from blackbox.runtime.contracts import Grant, GrantChange, SessionRequest
from blackbox.runtime.worker import Executor

CRM = {
    "name": "crm.lookup",
    "description": "Return membership tier",
    "inputs": {"customer": {"kind": "string"}},
    "outputs": {"tier": {"kind": "string", "choices": ["silver", "gold"]}},
}
RATE = {
    "name": "pricing.discount",
    "description": "Return authorized discount",
    "units": 3,
    "inputs": {"level": {"kind": "string", "source": "crm.lookup", "field": "tier"}},
    "outputs": {"percent": {"kind": "integer", "minimum": 0, "maximum": 100}},
}
ENDPOINT = "https://tools.example/read"
PLANNER = "https://model.example/responses"
CONFIG = {
    "runtime_tools": [CRM, RATE],
    "runtime_tools_url": ENDPOINT,
    "runtime_tools_key": "tool-api-secret",
    "integration_tenant": "alpha",
    "model_name": "pinned-reasoner",
    "model_url": PLANNER,
    "model_key": "model-api-secret",
    "runtime_model_enabled": True,
    "input_price_per_million": 1,
    "output_price_per_million": 2,
}


def setup(db, handler):
    h = Harness(db, **CONFIG)
    update_profile(
        h.db,
        h.settings,
        h.admin,
        "crm-agent",
        GrantChange(
            revision=0, grant=Grant(tools=["crm.lookup", "pricing.discount"], allow_remote=True)
        ),
    )
    client = httpx.Client(transport=httpx.MockTransport(handler))
    h.executor = Executor(
        db,
        h.settings,
        planner=ResponsesSelector(PLANNER, "model-api-secret", client, "pinned-reasoner", (1, 2)),
        reader=HttpsReader(ENDPOINT, "tool-api-secret", client),
    )
    return h


def submit(h):
    return h.runtime.submit(
        h.operator,
        SessionRequest(
            agent="crm-agent",
            objective="Get the permitted discount for a returning customer",
            inputs={"customer": "buyer-123"},
            model="remote",
            target="pricing.discount",
        ),
        "discount-1",
    )[0]


def reply(name, args=None):
    return {
        "status": "completed",
        "output": [
            {"type": "reasoning"},
            {
                "type": "function_call",
                "name": "select_tool",
                "arguments": args
                or json.dumps({"tool": name, "rationale": "request an authorized observation"}),
            },
        ],
        "usage": {"input_tokens": 100, "output_tokens": 40},
    }


def test_two_remote_turns_bind_observations_retry_only_safe_calls(database):
    history = []
    calls = []

    def handler(request):
        body = json.loads(request.content)
        assert "secret" not in request.content.decode() and "Authorization" not in body
        if str(request.url) == PLANNER:
            assert request.headers["Authorization"] == "Bearer model-api-secret"
            assert body["store"] is False and body["parallel_tool_calls"] is False
            assert body["tools"][0]["strict"] and body["tool_choice"]["name"] == "select_tool"
            context = json.loads(body["input"])
            assert len(context["options"]) == 1
            if history:
                assert context["observations"] == [
                    {"name": "crm.lookup", "output": {"tier": "gold"}}
                ]
                assert context["options"][0]["arguments"] == {"level": "gold"}
                assert "buyer-123" not in body["input"]
            history.append(context)
            return httpx.Response(200, json=reply(context["options"][0]["name"]))
        assert (
            str(request.url) == ENDPOINT
            and request.headers["Authorization"] == "Bearer tool-api-secret"
        )
        assert request.headers["Idempotency-Key"] == body["call_id"]
        calls.append(body)
        assert set(body) == {"session_id", "call_id", "arguments", "version", "tool"}
        if len(calls) == 1:
            return httpx.Response(503)
        if len(calls) == 2:
            assert calls[0] == calls[1] and body["arguments"] == {"customer": "buyer-123"}
            output = {"tier": "gold"}
        else:
            assert body["arguments"] == {"level": "gold"}
            output = {"percent": 15}
        return httpx.Response(200, json={"call_id": body["call_id"], "output": output})

    h = setup(database, handler)
    item = h.drain(submit(h))
    assert item.status == "succeeded" and item.result == {"percent": 15}
    assert item.retries == 1 and item.model_calls == 2 and item.spent == 4 and len(history) == 2
    assert item.history[0].usage["estimated_cost_usd"] == pytest.approx(0.00018)
    assert "secret" not in item.model_dump_json() and "https://" not in item.model_dump_json()
    assert h.receipts() == 0


@pytest.mark.parametrize(
    ("fault", "reason"),
    [
        ("multiple", "runtime.model_invalid"),
        ("extra", "runtime.model_invalid"),
        ("outside", "runtime.tool_denied"),
        ("stop", "runtime.model_stopped"),
        ("wrong_call", "runtime.response_mismatch"),
        ("wrong_output", "runtime.schema_mismatch"),
        ("redirect", "runtime.provider_refused"),
        ("unavailable", "runtime.provider_unavailable"),
        ("duplicate", "runtime.model_invalid"),
    ],
)
def test_untrusted_responses_cannot_expand_authority(database, fault, reason):
    def handler(request):
        if str(request.url) == PLANNER:
            body = reply("crm.lookup")
            if fault == "multiple":
                body["output"].append(body["output"][1])
            if fault == "extra":
                body = reply(
                    "", '{"tool":"crm.lookup","rationale":"yes","arguments":{"customer":"other"}}'
                )
            if fault == "duplicate":
                body = reply("", '{"tool":"crm.lookup","tool":"crm.lookup","rationale":"yes"}')
            if fault == "outside":
                body = reply("inventory.reserve")
            if fault == "stop":
                body = reply("stop")
            return httpx.Response(200, json=body)
        assert str(request.url) == ENDPOINT
        if fault == "redirect":
            return httpx.Response(307, headers={"Location": "https://unlisted.example"})
        if fault == "unavailable":
            return httpx.Response(503)
        call = json.loads(request.content)
        return httpx.Response(
            200,
            json={
                "call_id": ("stale" if fault == "wrong_call" else call["call_id"]),
                "output": {"tier": "gold", "unexpected": "sensitive"},
            },
        )

    h = setup(database, handler)
    item = h.drain(submit(h))
    assert item.status in ("blocked", "failed") and item.error == reason
    assert not item.history and item.model_calls == 1 and h.receipts() == 0
    assert "sensitive" not in item.model_dump_json()
    assert item.retries == (2 if fault == "unavailable" else 0)


@pytest.mark.parametrize(
    "settings",
    [
        {"mode": "demo"},
        {"runtime_tools_url": "http://tools.example"},
        {"runtime_tools_url": "https://bad:password@tools.example"},
        {"runtime_tools_key": None},
        {"runtime_tools": [CRM, CRM]},
        {"runtime_tools": [{**CRM, "name": "inventory.reserve"}]},
        {"runtime_tools": [{**CRM, "outputs": {"password": {"kind": "string"}}}]},
        {"runtime_tools": [{**CRM, "effect": "write"}]},
        {"model_release_required": True},
    ],
)
def test_host_configuration_closes_untrusted_registration(settings):
    with pytest.raises(ValidationError):
        Settings(_env_file=None, **{"mode": "self-hosted", **CONFIG, **settings})


def test_circular_and_incompatible_source_grants_rejected(database):
    for source in ("pricing.discount", "unknown.missing"):
        bad = {
            **RATE,
            "inputs": {"value": {"kind": "integer", "source": source, "field": "percent"}},
        }
        if source == "pricing.discount":
            h = Harness(database, **{**CONFIG, "runtime_tools": [bad]})
        else:
            h.settings = Settings(
                _env_file=None, mode="self-hosted", **{**CONFIG, "runtime_tools": [bad]}
            )
        with pytest.raises(Problem):
            update_profile(
                database,
                h.settings,
                h.admin,
                "custom",
                GrantChange(revision=0, grant=Grant(tools=["pricing.discount"])),
            )


def test_route_rotation_after_submission_stops_before_model_io(database):
    calls = []
    h = setup(database, lambda req: calls.append(req))
    row = submit(h)
    h.executor.config = h.settings.model_copy(
        update={"runtime_tools_url": "https://new.example/read"}
    )
    assert h.drain(row).error == "runtime.route_changed"
    assert calls == []
