import json

import pytest
from blackbox_sdk import Blackbox, WebhookError, verify_webhook
from fastapi.testclient import TestClient
from sqlalchemy import select

from blackbox.api import create_app
from blackbox.audit import record
from blackbox.config import Settings
from blackbox.domain import Actor, Role, canonical, digest, uid
from blackbox.identity import issue
from blackbox.schema import Delivery
from blackbox.webhooks import signature

SECRET = "server-fixture" * 4
NOW = 1_800_000_000
TENANT = "alpha"
ID = "wh_" + "1" * 32
PAYLOAD = {
    "tenant": TENANT,
    "sequence": 11,
    "at": NOW * 1000,
    "actor": "runtime",
    "kind": "run.succeeded",
    "run_id": "run_123",
    "data": {"description": "退款已核验", "amount": 500_000},
    "previous_hash": "0" * 64,
}
BODY = canonical({**PAYLOAD, "hash": digest(PAYLOAD)}).encode()


def sign(body=BODY):
    return {
        "x-blackbox-timestamp": str(NOW),
        "X-Blackbox-Delivery": ID,
        "X-Blackbox-Signature": signature(SECRET, str(NOW), ID, body),
    }


@pytest.mark.parametrize("delta", [-300, 0, 300])
def test_webhook_verifier_accepts_utf8_and_repeated_authenticated_deliveries(delta):
    for _ in range(2):
        result = verify_webhook(sign(), BODY, secret=SECRET, tenant=TENANT, now=NOW + delta)
        assert result.delivery_id == ID and result.timestamp == NOW
        assert result.event == json.loads(BODY)


@pytest.mark.parametrize(
    "change",
    [
        {"tenant": "beta"},
        {"secret": "f" * 32},
        {"now": NOW - 301},
        {"now": NOW + 301},
        {"body": BODY + b" "},
        {"body": BODY.replace(b"500000", b"500001")},
        {"headers": {}},
        {"headers": {**sign(), "x-blackbox-delivery": ID}},
        {"headers": {**sign(), "X-Blackbox-Delivery": uid("wh")}},
        {"headers": {**sign(), "X-Blackbox-Signature": "v2=" + "0" * 64}},
        {"headers": {**sign(), "x-blackbox-timestamp": "not-a-time"}},
    ],
)
def test_untrusted_webhook_is_rejected_without_returning_the_payload(change):
    request = {
        "headers": sign(),
        "body": BODY,
        "tenant": TENANT,
        "secret": SECRET,
        "now": NOW,
    } | change
    with pytest.raises(WebhookError) as error:
        verify_webhook(**request)
    assert SECRET not in str(error.value) and ID not in str(error.value)


@pytest.mark.parametrize(
    "body",
    [b"{}", b"[]", b"\xff", b"x" * 1_048_577, BODY.replace(b'"sequence":11', b'"sequence":false')],
    ids=["object", "list", "encoding", "large", "sequence"],
)
def test_even_authenticated_webhooks_require_a_valid_envelope(body):
    with pytest.raises(WebhookError):
        verify_webhook(sign(body), body, secret=SECRET, tenant=TENANT, now=NOW)


def test_delivery_history_admin_scope_and_frozen_destination(database):
    def principal(session, tenant, role):
        actor = Actor(tenant=tenant, subject=role, role=role)
        _, raw = issue(session, actor, issuer="test", ttl_seconds=300)
        return {"Authorization": "Bearer " + raw}

    address = "https://events.example/original"
    with database.transaction(write=True) as session:
        admin = principal(session, "alpha", Role.ADMIN)
        other = principal(session, "beta", Role.ADMIN)
        viewer = principal(session, "alpha", Role.VIEWER)
        for i in range(108):
            record(session, "alpha", "delivery.test", "tester", {"index": i}, webhook=address)
        session.flush()
        items = list(session.scalars(select(Delivery).order_by(Delivery.sequence)))
        for i, item in enumerate(items):
            item.state = "dead" if i < 3 else "delivered"
        oldest = items[0].id
    cfg = Settings(
        _env_file=None,
        mode="self-hosted",
        integration_tenant="alpha",
        webhook_url=address,
        webhook_secret=SECRET,
    )
    route = f"/v1/deliveries/{oldest}/retry"
    with TestClient(create_app(cfg, database), base_url=cfg.public_url) as client:
        assert client.get("/v1/deliveries", headers=other).json() == []
        assert client.get("/v1/deliveries", headers=viewer).status_code == 403
        assert client.post(route, headers=other).status_code == 404
        assert client.post(route, headers=viewer).status_code == 403
        assert client.get("/v1/deliveries?state=unknown", headers=admin).status_code == 422
        assert client.get("/v1/deliveries?before=0", headers=admin).status_code == 422
        latest = client.get("/v1/deliveries", headers=admin).json()
        assert len(latest) == 100 and all(item["state"] == "delivered" for item in latest)
        first = client.get("/v1/deliveries?state=dead&limit=2", headers=admin).json()
        assert [i["id"] for i in first] == [items[2].id, items[1].id]
        older = client.get(
            "/v1/deliveries",
            headers=admin,
            params={"state": "dead", "before": first[-1]["sequence"]},
        ).json()
        assert len(older) == 1 and older[0]["id"] == oldest
        assert "destination" not in older[0]
        cfg.webhook_url = "https://events.example/new"
        refusal = client.post(route, headers=admin)
        assert (
            refusal.status_code == 409 and refusal.json()["code"] == "delivery_destination_changed"
        )
        cfg.webhook_url = address
        retried = client.post(route, headers=admin).raise_for_status().json()
        assert retried["id"] == oldest and retried["state"] == "pending"
        assert client.post(route, headers=admin).status_code == 409
        assert client.get("/v1/audit/verify", headers=admin).json()["valid"]


def test_client_delivery_controls(monkeypatch):
    client = Blackbox(token="admin")
    monkeypatch.setattr(client, "_request", lambda path, method="GET": (method, path))
    assert client.deliveries(before=81, limit=50, state="dead") == (
        "GET",
        "/deliveries?limit=50&state=dead&before=81",
    )
    assert client.retry_delivery(ID) == ("POST", "/deliveries/" + ID + "/retry")
    with pytest.raises(ValueError):
        client.retry_delivery("../bad")
    for kwargs in ({"state": "bad"}, {"before": 0}, {"limit": 201}):
        with pytest.raises(ValueError):
            client.deliveries(**kwargs)
