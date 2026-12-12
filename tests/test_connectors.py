import hashlib
import hmac
import json

import httpx
import pytest
from pydantic import ValidationError
from sqlalchemy import select

from blackbox.config import Settings
from blackbox.connectors import PROTOCOL, HttpConnector, McpConnector, ResponsesPlanner
from blackbox.domain import Intent, Snapshot, Status
from blackbox.ports import Refused, Transient
from blackbox.schema import Delivery, Event
from blackbox.webhooks import Dispatcher, redeliver
from blackbox.worker import Worker

ORDER = {
    "order_id": "ORD-7829",
    "paid_cents": 850_000,
    "refunded_cents": 0,
    "version": 1,
    "currency": "CNY",
    "state": "paid",
}


def configured(**kwargs):
    return Settings(
        _env_file=None, mode="self-hosted", integration_tenant="alpha", backoff_ms=0, **kwargs
    )


def remote(platform, config, connector=None, planner=None):
    platform.bind_credentials()
    platform.cmd.config = config
    platform.worker = Worker(platform.db, config, connector=connector, planner=planner)


@pytest.mark.parametrize("adapter", ["http", "mcp", "mcp-sse"])
def test_business_protocol_full_workflow(platform, adapter):
    calls = []
    receipt = {}
    config = configured(
        connector=adapter.split("-")[0],
        connector_url="https://payments.example",
        connector_token="connector-test",
    )

    def execute(name, params):
        calls.append(name)
        if name == "orders.lookup":
            return ORDER
        if name == "payments.refund":
            assert params["expected_version"] == 1 and params["amount_cents"] == 500_000
            receipt.update(
                {k: params[k] for k in ("order_id", "currency", "operation_id", "amount_cents")}
            )
            receipt.update(version=2, status="settled")
            return receipt
        if name == "refunds.receipt":
            assert params["operation_id"] == receipt["operation_id"]
            return receipt
        raise AssertionError(name)

    def merchant(request):
        assert request.headers["authorization"] == "Bearer connector-test"
        if adapter == "http":
            if request.method == "GET" and request.url.path == "/orders/ORD-7829":
                result = execute("orders.lookup", {})
            elif request.method == "POST":
                params = json.loads(request.content)
                assert request.url.path == "/refunds" and request.headers["If-Match"] == '"1"'
                assert request.headers["Idempotency-Key"] == params["operation_id"]
                result = execute("payments.refund", params)
            else:
                assert request.url.path == "/refunds/" + receipt["operation_id"]
                result = execute("refunds.receipt", {"operation_id": receipt["operation_id"]})
            return httpx.Response(200, json=result)
        if request.method == "DELETE":
            assert request.headers["Mcp-Session-Id"] == "session"
            return httpx.Response(204)
        message = json.loads(request.content)
        if message["method"] == "initialize":
            assert message["params"]["protocolVersion"] == PROTOCOL
            return httpx.Response(
                200,
                headers={"Mcp-Session-Id": "session"},
                json={
                    "jsonrpc": "2.0",
                    "id": message["id"],
                    "result": {"protocolVersion": PROTOCOL, "capabilities": {"tools": {}}},
                },
            )
        assert request.headers["MCP-Protocol-Version"] == PROTOCOL
        assert request.headers["Mcp-Session-Id"] == "session"
        if message["method"] == "notifications/initialized":
            return httpx.Response(202)
        assert message["method"] == "tools/call"
        output = execute(message["params"]["name"], message["params"]["arguments"])
        reply = {"jsonrpc": "2.0", "id": message["id"], "result": {"structuredContent": output}}
        if adapter == "mcp-sse":
            reply["result"] = {"content": [{"type": "text", "text": json.dumps(output)}]}
            return httpx.Response(
                200,
                headers={"Content-Type": "text/event-stream"},
                content="event: message\ndata: " + json.dumps(reply) + "\n\n",
            )
        return httpx.Response(200, json=reply)

    with httpx.Client(transport=httpx.MockTransport(merchant)) as client:
        cls = HttpConnector if adapter == "http" else McpConnector
        remote(platform, config, cls(config.connector_url, "connector-test", client))
        waiting = platform.drain(platform.submit())
        assert waiting.status == Status.WAITING and calls == ["orders.lookup"]
        platform.approve(waiting)
        result = platform.drain(waiting)
        assert result.output["verified"] and result.receipt["operation_id"] == result.id
        assert calls == ["orders.lookup", "orders.lookup", "payments.refund", "refunds.receipt"]
        sandbox = platform.drain(platform.submit(key="replay", sandbox=True, source_run=result.id))
        assert sandbox.status == Status.SUCCEEDED and len(calls) == 4


@pytest.mark.parametrize(
    ("status", "body", "error"),
    [
        (302, b"", Refused),
        (503, b"", Transient),
        (200, b"{}" * 150_000, Refused),
        (200, b"[]", Refused),
    ],
)
def test_remote_fail_closed(status, body, error):
    with (
        httpx.Client(
            transport=httpx.MockTransport(lambda req: httpx.Response(status, content=body))
        ) as client,
        pytest.raises(error),
    ):
        HttpConnector("https://account.example", "secret", client).read("123")


@pytest.mark.parametrize("wrong", [False, True])
def test_typed_model_call_cannot_expand_intent(platform, wrong):
    config = configured(
        model_url="https://provider.example/v1/responses",
        model_key="model-test",
        model_name="tested",
        input_price_per_million=1,
        output_price_per_million=2,
    )

    def provider(request):
        payload = json.loads(request.content)
        assert request.headers["authorization"] == "Bearer model-test"
        assert (
            payload["tools"][0]["strict"]
            and not payload["parallel_tool_calls"]
            and not payload["store"]
        )
        assert "model-test" not in payload["input"] and "connector" not in payload["input"]
        intent = json.loads(payload["input"])["intent"]
        args = {
            "tool": "payments.refund",
            "amount_cents": intent["amount_cents"] + int(wrong),
            "order_id": "ORD-7829",
            "rationale": "Refund to the original payment method",
        }
        return httpx.Response(
            200,
            json={
                "output": [
                    {
                        "type": "function_call",
                        "name": "propose_operation",
                        "arguments": json.dumps(args),
                    }
                ],
                "status": "completed",
                "usage": {"input_tokens": 100, "output_tokens": 50},
            },
        )

    with httpx.Client(transport=httpx.MockTransport(provider)) as client:
        remote(platform, config, planner=ResponsesPlanner(config, client))
        run = platform.drain(platform.submit(10_000, model="remote"))
        assert run.status == (Status.BLOCKED if wrong else Status.SUCCEEDED)
        assert run.usage["cost_usd"] == 0.0002 and run.usage["estimated"]
        if wrong:
            assert run.error == "plan.outside_intent" and not run.receipt


def test_multiple_or_invalid_model_calls_rejected():
    config = configured(
        model_url="https://provider.example/v1/responses",
        model_key="model-test",
        model_name="tested",
    )
    with (
        httpx.Client(
            transport=httpx.MockTransport(
                lambda req: httpx.Response(
                    200, json={"status": "completed", "output": [{"type": "function_call"}] * 2}
                )
            )
        ) as client,
        pytest.raises(Refused),
    ):
        ResponsesPlanner(config, client).plan(
            Intent(order_id="ORD-7829", amount_cents=100), Snapshot.model_validate(ORDER)
        )


def test_webhook_outbox_retries_signature_dead_letter_and_redelivery(platform):
    config = configured(webhook_url="https://events.example/post", webhook_secret="s" * 32)
    remote(platform, config)
    run = platform.submit()
    seen = []

    def consumer(request):
        stamp = request.headers["X-Blackbox-Timestamp"]
        delivery = request.headers["X-Blackbox-Delivery"]
        expected = hmac.new(
            b"s" * 32, f"{stamp}.{delivery}.".encode() + request.content, hashlib.sha256
        ).hexdigest()
        assert request.headers["X-Blackbox-Signature"] == "v1=" + expected
        assert json.loads(request.content)["run_id"] == run.id
        seen.append(delivery)
        return httpx.Response(503 if len(seen) <= 6 else 204)

    with httpx.Client(transport=httpx.MockTransport(consumer)) as client:
        dispatcher = Dispatcher(platform.db, config, client)
        for _ in range(6):
            assert dispatcher.tick()
            with platform.db.transaction(write=True) as session:
                session.get(Delivery, seen[0]).due_at = 0
        assert not dispatcher.tick()
        with platform.db.transaction(write=True) as session:
            assert session.get(Delivery, seen[0]).state == "dead"
            redeliver(session, platform.admin, seen[0], config)
        assert dispatcher.tick()
        assert not dispatcher.tick() and len(set(seen)) == 1
    with platform.db.transaction() as session:
        assert session.get(Delivery, seen[0]).state == "delivered"
        assert session.scalar(select(Event).where(Event.kind == "webhook.requeued"))


def test_demo_and_non_tls_targets_disallowed():
    with pytest.raises(ValidationError):
        Settings(
            _env_file=None,
            mode="demo",
            integration_tenant="demo",
            webhook_url="https://example.com",
            webhook_secret="s" * 32,
        )
    for endpoint in [
        "http://merchant.example",
        "https://x:pass@merchant.example",
        "https://example.com?token=xxx",
    ]:
        with pytest.raises(ValidationError):
            configured(connector="http", connector_url=endpoint, connector_token="test")


@pytest.mark.parametrize("missing", ["state", "currency"])
def test_remote_order_requires_explicit_state_and_currency(missing):
    order = {k: v for k, v in ORDER.items() if k != missing}
    with (
        httpx.Client(
            transport=httpx.MockTransport(lambda req: httpx.Response(200, json=order))
        ) as client,
        pytest.raises(Refused, match=r"order\.incomplete"),
    ):
        HttpConnector("https://payments.example", "test", client).read(ORDER["order_id"])


@pytest.mark.parametrize("missing", ["status", "currency"])
def test_receipt_must_explicitly_attest_settlement(missing):
    payload = {
        "order_id": "ORD-7829",
        "version": 2,
        "amount_cents": 100,
        "operation_id": "run_123",
        "currency": "CNY",
        "status": "settled",
    }
    del payload[missing]
    with (
        httpx.Client(
            transport=httpx.MockTransport(lambda req: httpx.Response(200, json=payload))
        ) as client,
        pytest.raises(Refused, match=r"receipt\.incomplete"),
    ):
        HttpConnector("https://payments.example", "test", client).receipt("run_123")


@pytest.mark.parametrize("change", ["model_url", "model_name", "missing_binding"])
@pytest.mark.parametrize("step", ["observe", "plan"])
def test_inflight_order_cannot_be_sent_to_a_different_model(platform, change, step):
    from blackbox.schema import Run

    config = configured(
        connector="http",
        connector_url="https://business.example/v1",
        connector_token="merchant",
        model_url="https://provider.example/v1/responses",
        model_key="model-test",
        model_name="tested",
    )
    calls = []

    def provider(request):
        calls.append(request.url.host)
        return httpx.Response(200, json=ORDER)

    with httpx.Client(transport=httpx.MockTransport(provider)) as client:
        adapter = HttpConnector(config.connector_url, "merchant", client)
        remote(platform, config, adapter, ResponsesPlanner(config, client))
        run = platform.submit(10_000, model="remote")
        assert run.planner_target and len(run.planner_target) == 64
        if step == "plan":
            assert platform.worker.tick() and calls == ["business.example"]
            calls.clear()
        new = config.model_copy()
        if change == "missing_binding":
            with platform.db.transaction(write=True) as session:
                session.get(Run, run.id).planner_target = None
        else:
            setattr(new, change, "https://changed.example" if change == "model_url" else "other")
        platform.worker = Worker(
            platform.db, new, connector=adapter, planner=ResponsesPlanner(new, client)
        )
        result = platform.drain(run)
        assert result.status == Status.BLOCKED and result.error == "model.changed"
        assert not calls and not result.receipt


def test_webhook_worker_crash_consumes_final_attempt(platform):
    config = configured(webhook_url="https://events.example/post", webhook_secret="s" * 32)
    remote(platform, config)
    platform.submit()
    with platform.db.transaction(write=True) as session:
        item = session.scalar(select(Delivery))
        item.attempts, item.due_at, item.lease, item.state = 6, 0, "expired", "sending"
    with httpx.Client(
        transport=httpx.MockTransport(lambda req: pytest.fail("seventh attempt"))
    ) as client:
        dispatcher = Dispatcher(platform.db, config, client)
        assert dispatcher.tick() and not dispatcher.tick()
    with platform.db.transaction() as session:
        failed = session.get(Delivery, item.id)
        assert failed.state == "dead" and failed.error == "webhook.lease_exhausted"
        assert failed.attempts == 6 and not failed.lease


@pytest.mark.parametrize(
    "change,outcome",
    [
        ({}, "refund.declined"),
        ({"operation_id": "another"}, "receipt.mismatch"),
        ({"order_id": "ORD-OTHER"}, "receipt.mismatch"),
        ({"expected_version": 2}, "receipt.mismatch"),
        ({"amount_cents": 10001}, "receipt.mismatch"),
        ({"currency": "USD"}, "receipt.invalid"),
        ({"decision_id": None}, "receipt.invalid"),
        ({"extra": True}, "receipt.invalid"),
        ({"expected_version": True}, "receipt.invalid"),
        ({"reason": "pending"}, "receipt.invalid"),
        ({"finality": "temporary"}, "receipt.invalid"),
        ({"finality": None}, "receipt.invalid"),
        ({"status": "declined-once"}, "receipt.invalid"),
        ({"positive_response": True}, "receipt.mismatch"),
    ],
)
def test_only_a_matching_final_merchant_decision_can_close_an_unsettled_write(
    platform, change, outcome
):
    p = platform
    writes = []
    proof = {}

    def dispatch(request):
        if request.url.path.startswith("/orders/"):
            return httpx.Response(200, json=ORDER)
        if request.method == "POST":
            args = json.loads(request.content)
            writes.append(args)
            proof.update(
                args,
                status="declined",
                finality="permanently_closed",
                decision_id="dec_123",
                reason="merchant_rejected",
            )
            if change.get("positive_response"):
                receipt = {k: v for k, v in args.items() if k != "expected_version"}
                return httpx.Response(200, json={**receipt, "version": 2, "status": "settled"})
            # A rejection on POST alone has no authority to close the operation.
            return httpx.Response(200, json=proof)
        assert request.method == "GET" and request.url.path.endswith(proof["operation_id"])
        if not change.get("positive_response"):
            proof.update(change)
        return httpx.Response(200, json={k: v for k, v in proof.items() if v is not None})

    config = configured(
        connector="http", connector_url="https://merchant.example", connector_token="test"
    )
    with httpx.Client(transport=httpx.MockTransport(dispatch)) as client:
        remote(p, config, HttpConnector(config.connector_url, "test", client))
        run = p.drain(p.submit(10000))
        assert run.error == outcome
        assert len(writes) == 1 and run.dispatched_at is not None
        if outcome == "refund.declined":
            assert run.status == Status.FAILED and run.receipt is None
            assert run.output == {"settled": False, "decline": proof}
            with p.db.transaction() as session:
                event = session.scalar(
                    select(Event).where(Event.run_id == run.id, Event.kind == "run.failed")
                )
                assert event.data["output"] == run.output
            from blackbox.domain import Problem

            with pytest.raises(Problem, match="unresolved"):
                p.cmd.reconcile(p.reviewer, run.id)
        else:
            assert run.status == Status.REVIEW and run.output is None
            assert bool(run.receipt) == bool(change.get("positive_response"))
        assert p.submit(10000).id == run.id and len(writes) == 1


def test_merchant_fixture_excludes_late_settlement_and_conflicting_closures(tmp_path, monkeypatch):
    from pathlib import Path

    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "scripts"))
    from merchant_fixture import Merchant

    merchant = Merchant(tmp_path)
    business = {"order_id": "ORD-TEST", "amount_cents": 10000, "expected_version": 1}
    proof = merchant.close_unsettled("closed", **business)
    late = merchant.tool(
        "payments.refund", {**business, "currency": "CNY", "operation_id": "closed"}
    )
    assert late == proof and merchant.tool("orders.lookup", business)["refunded_cents"] == 0
    receipt = merchant.tool(
        "payments.refund", {**business, "currency": "CNY", "operation_id": "paid"}
    )
    assert receipt["status"] == "settled"
    with pytest.raises(AssertionError):
        merchant.close_unsettled("paid", **business)
    assert merchant.tool("orders.lookup", business)["refunded_cents"] == 10000
