import json
import time
from urllib.parse import parse_qs, urlsplit

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric.rsa import generate_private_key
from fastapi.testclient import TestClient

from blackbox.api import create_app
from blackbox.config import Settings
from blackbox.db import provision
from blackbox.domain import Actor, Role, Status
from blackbox.identity import issue
from blackbox.worker import Worker

ORIGIN = "http://127.0.0.1:8787"
HEADERS = {"X-Blackbox-Client": "console", "Origin": ORIGIN}
PAYLOAD = {"intent": {"order_id": "ORD-7829", "amount_cents": 500_000}}


def token(db, role, subject, tenant="alpha", agent=None):
    actor = Actor(tenant=tenant, subject=subject, role=role, agent=agent)
    with db.transaction(write=True) as session:
        key, raw = issue(session, actor, issuer="test", ttl_seconds=600)
    return key.id, {"Authorization": "Bearer " + raw}


@pytest.fixture()
def client(database):
    config = Settings(_env_file=None, mode="self-hosted", metrics_token="test-secret")
    with TestClient(create_app(config, database), base_url=ORIGIN) as test:
        yield test


def test_demo_sample_wording_is_bound_to_the_idempotency_key(database):
    with database.transaction(write=True) as session:
        provision(session, "demo", "Demo", demo_orders=True)
    config = Settings(_env_file=None, mode="demo")
    with TestClient(create_app(config, database), base_url=ORIGIN) as api:
        path = "/v1/demo/start"
        headers = {**HEADERS, "Idempotency-Key": "english-demo"}
        legacy = {**HEADERS, "Idempotency-Key": "previous-console"}
        # The original, unqualified request still resolves to its existing order.
        previous = api.post(path, headers=legacy).raise_for_status().json()
        assert previous["intent"]["reason"] == "客户申请原路退款，订单已完成支付"
        assert (
            api.post(path + "?sample_language=zh-CN", headers=legacy).json()["id"] == previous["id"]
        )
        assert api.post(path + "?sample_language=fr", headers=headers).status_code == 422
        english = path + "?sample_language=en"
        created = api.post(english, headers=headers)
        assert created.status_code == 201
        assert (
            created.json()["intent"]["reason"]
            == "The customer requested a refund to the original payment method."
        )
        assert api.post(path, headers=headers).status_code == 409
        retry = api.post(english, headers=headers)
        assert retry.status_code == 200
        assert retry.json()["id"] == created.json()["id"] != previous["id"]


def test_demo_session_origin_and_api_contract(database):
    with database.transaction(write=True) as session:
        provision(session, "demo", "Demo", demo_orders=True)
    config = Settings(_env_file=None, mode="demo")
    worker = Worker(database, config)
    with TestClient(create_app(config, database), base_url=ORIGIN) as client:
        assert client.get("/readyz").status_code == 200
        assert client.get("/auth/config").json() == {"sso": False, "demo": True}
        assert client.post("/v1/runs", json=PAYLOAD).status_code == 403
        headers = {**HEADERS, "Idempotency-Key": "demo"}
        assert (
            client.post(
                "/v1/demo/start", headers={**headers, "Origin": "https://untrusted.example"}
            ).status_code
            == 403
        )
        created = client.post("/v1/demo/start", headers=headers)
        assert created.status_code == 201
        assert client.post("/v1/demo/start", headers=headers).json()["id"] == created.json()["id"]
        for _ in range(4):
            assert worker.tick()
        summary = client.get("/v1/overview").json()
        assert summary["pending_count"] == 1 and summary["stats"] == {"awaiting_approval": 1}
        assert summary["cursor"] == 6
        approval = summary["approvals"][0]
        command = {"decision": "approve", "fingerprint": approval["fingerprint"]}
        path = f"/v1/approvals/{approval['id']}/decision"
        assert client.post(path, json=command, headers=HEADERS).status_code == 200
        assert client.post(path, json=command, headers=HEADERS).status_code == 409
        assert worker.tick() and worker.tick()
        run = client.get("/v1/runs/" + created.json()["id"]).json()
        assert run["status"] == "succeeded" and run["output"]["verified"]
        assert client.get("/v1/audit/verify").json()["valid"]
        events = client.get("/v1/events?after=6").json()
        assert [event["sequence"] for event in events] == [7, 8, 9]
        assert client.get("/v1/runs?status=succeeded&sandbox=false").json() == [run]
        assert client.get("/metrics").status_code == 404
        assert client.get("/v1/me", headers={"Host": "bad.invalid"}).status_code == 400
        assert client.get("/v1/me", headers={"Authorization": "Bearer unknown"}).status_code == 401
        assert "lease" not in run and "credential" not in run


def test_bearer_role_and_scope_isolation(database, client):
    admin_id, admin = token(database, Role.ADMIN, "admin")
    _, external = token(database, Role.ADMIN, "beta-admin", tenant="beta")
    _, operator = token(database, Role.OPERATOR, "agent-a", agent="refund-assistant")
    _, other = token(database, Role.OPERATOR, "agent-b", agent="refund-assistant")
    _, viewer = token(database, Role.VIEWER, "read-only")
    assert client.get("/v1/overview").status_code == 401
    assert (
        client.post(
            "/v1/runs", headers={**viewer, "Idempotency-Key": "test"}, json=PAYLOAD
        ).status_code
        == 403
    )
    assert client.post("/v1/runs", headers=operator, json=PAYLOAD).status_code == 422
    headers = {**operator, "Idempotency-Key": "test"}
    path = "/v1/runs"
    assert (
        client.post(
            path, headers=headers, json={"intent": {**PAYLOAD["intent"], "agent": "unknown"}}
        ).status_code
        == 403
    )
    run = client.post(path, headers=headers, json=PAYLOAD).json()
    assert client.post(path, headers=headers, json=PAYLOAD).status_code == 200
    assert (
        client.post(
            path, headers=headers, json={"intent": {**PAYLOAD["intent"], "amount_cents": 123}}
        ).status_code
        == 409
    )
    for actor in [other, external]:
        assert not client.get(path, headers=actor).json()
        assert client.post(path + "/search", headers=actor, json={"q": run["id"]}).json() == {
            "items": [],
            "next_cursor": None,
        }
        assert client.get(path + "/" + run["id"], headers=actor).status_code == 404
        if actor == other:
            assert client.post(path + "/" + run["id"] + "/cancel", headers=actor).status_code == 404
        assert client.get("/v1/events?run_id=" + run["id"], headers=actor).status_code == 404
    assert client.post(path + "/search", headers=operator, json={"q": "ord-7829"}).json() == {
        "items": [run],
        "next_cursor": None,
    }
    assert client.get("/v1/events/stream?mode=cursor", headers=operator).status_code == 403
    assert len(client.get("/v1/events", headers=operator).json()) == 1
    assert client.get("/v1/approvals", headers=operator).status_code == 403
    assert client.get("/v1/tokens", headers=viewer).status_code == 403
    assert client.delete("/v1/tokens/" + admin_id, headers=admin).status_code == 409
    assert client.get("/v1/overview", headers=admin).json()["runs"][0]["id"] == run["id"]
    assert (
        client.post("/v1/demo/start", headers={**admin, "Idempotency-Key": "t"}).status_code == 404
    )


def test_revocation_blocks_queued_execution_and_secrets_not_logged(database, client):
    _, admin = token(database, Role.ADMIN, "admin")
    created = client.post(
        "/v1/tokens",
        headers=admin,
        json={"subject": "robot", "role": "operator", "agent": "refund-assistant"},
    ).json()
    headers = {"Authorization": "Bearer " + created["token"], "Idempotency-Key": "key"}
    response = client.post(
        "/v1/runs",
        headers=headers,
        json={
            "intent": {
                "order_id": "ORD-7829",
                "amount_cents": 500,
                "reason": "api_key=private_value test@example.com",
            }
        },
    )
    assert response.status_code == 201 and "private_value" not in response.text
    assert client.delete("/v1/tokens/" + created["id"], headers=admin).status_code == 204
    assert client.get("/v1/runs", headers=headers).status_code == 401
    worker = Worker(database, client.app.state.settings)
    assert worker.tick()
    run = client.get("/v1/runs/" + response.json()["id"], headers=admin).json()
    assert run["status"] == Status.BLOCKED and run["error"] == "credential.inactive"
    for path in ("/v1/tokens", "/v1/events", "/v1/overview"):
        result = client.get(path, headers=admin)
        assert created["token"] not in result.text
        assert "private_value" not in result.text and "test@example.com" not in result.text
        assert result.headers["Cache-Control"] == "no-store"


def test_boundaries_and_metrics(database, client):
    _, admin = token(database, Role.ADMIN, "admin")
    assert client.get("/metrics", headers=admin).status_code == 401
    metrics = client.get("/metrics", headers={"Authorization": "Bearer test-secret"})
    assert metrics.status_code == 200 and "blackbox_queue_lag_seconds" in metrics.text
    too_large = client.post("/v1/runs", headers=admin, content=b"a" * 65537)
    assert too_large.status_code == 413
    invalid = client.post(
        "/v1/runs",
        headers={**admin, "Idempotency-Key": "test"},
        json={"intent": {"order_id": "x", "tenant": "stolen", "amount_cents": "do-not-echo"}},
    )
    assert invalid.status_code == 422 and "do-not-echo" not in invalid.text
    assert client.get("/auth/login").status_code == 404
    assert client.get("/v1/policy", headers=admin).json()["revision"] == 1
    assert (
        client.put(
            "/v1/policy", headers=admin, json={"revision": 1, "policy": {"suspended": True}}
        ).status_code
        == 200
    )
    assert (
        client.put(
            "/v1/policy", headers=admin, json={"revision": 1, "policy": {"suspended": False}}
        ).status_code
        == 409
    )


@pytest.mark.parametrize("bad_claim", ["nonce", "issuer", "audience", "groups", None])
def test_oidc_pkce_nonce_signature_and_single_use(database, bad_claim):
    issuer = "https://login.example"
    config = Settings(
        _env_file=None,
        mode="self-hosted",
        public_url="https://console.example",
        oidc_issuer=issuer,
        oidc_client_id="client",
        oidc_client_secret="secret",
        oidc_tenant="alpha",
        oidc_groups={"operators": "operator"},
    )
    key = generate_private_key(public_exponent=65537, key_size=2048)
    public = {
        **json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key())),
        "kid": "id1",
        "alg": "RS256",
    }
    authorization = {}

    def provider(request):
        if request.url.path == "/.well-known/openid-configuration":
            return httpx.Response(
                200,
                json={
                    "issuer": issuer,
                    "authorization_endpoint": issuer + "/authorize",
                    "token_endpoint": issuer + "/token",
                    "jwks_uri": issuer + "/keys",
                },
            )
        if request.url.path == "/keys":
            return httpx.Response(200, json={"keys": [public]})
        assert request.url.path == "/token" and b"code_verifier=" in request.content
        now = int(time.time())
        claims = {
            "iss": issuer,
            "aud": "client",
            "iat": now,
            "exp": now + 600,
            "sub": "person-1",
            "groups": ["operators"],
            "nonce": authorization["nonce"][0],
        }
        if bad_claim:
            claims[{"issuer": "iss", "audience": "aud"}.get(bad_claim, bad_claim)] = "wrong"
        signed = jwt.encode(claims, key, algorithm="RS256", headers={"kid": "id1"})
        return httpx.Response(200, json={"id_token": signed})

    with (
        httpx.Client(transport=httpx.MockTransport(provider)) as http,
        TestClient(
            create_app(config, database, identity_client=http),
            base_url=config.public_url,
            follow_redirects=False,
        ) as test,
    ):
        login = test.get("/auth/login")
        authorization.update(parse_qs(urlsplit(login.headers["location"]).query))
        assert authorization["code_challenge_method"] == ["S256"]
        state = authorization["state"][0]
        url = "/auth/callback?code=test&state=" + state
        assert test.get(url + "wrong").status_code == 400
        callback = test.get(url)
        if bad_claim:
            assert callback.status_code == 401 and test.get("/v1/me").status_code == 401
        else:
            assert callback.status_code == 303
            assert test.get("/v1/me").json()["role"] == "operator"
            assert (
                test.post("/auth/logout", headers={"X-Blackbox-Client": "console"}).status_code
                == 204
            )
            assert test.get("/v1/me").status_code == 401
        assert test.get(url).status_code == 400


@pytest.mark.parametrize("change", ["revoke", "expire", "role", "legacy", "unchanged"])
def test_recheck_review_authority_at_dispatch(database, client, change):
    from blackbox.schema import Approval, Credential, Order

    _, admin = token(database, Role.ADMIN, "admin")
    reviewer_id, reviewer = token(database, Role.REVIEWER, "finance")
    _, actor = token(database, Role.OPERATOR, "support")
    worker = Worker(database, client.app.state.settings)
    run = (
        client.post("/v1/runs", json=PAYLOAD, headers={**actor, "Idempotency-Key": "after-review"})
        .raise_for_status()
        .json()
    )
    for _ in range(4):
        assert worker.tick()
    path = "/v1/runs/" + run["id"]
    waiting = client.get(path, headers=admin).raise_for_status().json()
    review = "/v1/approvals/" + waiting["approval_id"]
    evidence = client.get(review, headers=reviewer).raise_for_status().json()
    client.post(
        review + "/decision",
        headers=reviewer,
        json={"decision": "approve", "fingerprint": evidence["fingerprint"]},
    ).raise_for_status()
    if change == "revoke":
        client.delete("/v1/tokens/" + reviewer_id, headers=admin).raise_for_status()
    with database.transaction(write=True) as session:
        key = session.get(Credential, reviewer_id)
        approval = session.get(Approval, evidence["id"])
        assert approval.reviewer_credential == reviewer_id
        if change == "expire":
            key.expires_at = 1
        elif change == "role":
            key.role = Role.VIEWER
        elif change == "legacy":
            approval.reviewer_credential = None
    assert worker.tick()
    if change == "unchanged":
        assert worker.tick()
    result = client.get(path, headers=admin).raise_for_status().json()
    with database.transaction() as session:
        amount = session.get(Order, ("alpha", "ORD-7829")).refunded_cents
        state = session.get(Approval, evidence["id"]).state
    if change == "unchanged":
        assert amount == 500_000 and state == "approved" and result["output"]["verified"]
    else:
        assert result["status"] == "blocked" and result["error"] == "approval.credential_inactive"
        assert not result["receipt"] and not result["dispatched_at"]
        assert state == "invalidated" and amount == 0
    assert client.get("/v1/audit/verify", headers=admin).json()["valid"]


def test_paginated_search_is_tenant_scoped_and_stable_during_appends(client, database):
    from blackbox.audit import record

    _, alpha = token(database, Role.VIEWER, "auditor")
    _, beta = token(database, Role.VIEWER, "other-auditor", tenant="beta")
    with database.transaction(write=True) as session:
        for index in range(207):
            record(session, "alpha", "experiment.test", "auditor-A", {"index": index})
        record(session, "alpha", "control.test", "reviewer-B", {})
        record(session, "beta", "beta.only", "reviewer-c", {})
    first = (
        client.get("/v1/events?descending=true&limit=200", headers=alpha).raise_for_status().json()
    )
    assert len(first) == 200 and first[0]["sequence"] == 209
    with database.transaction(write=True) as session:
        record(session, "alpha", "experiment.test", "late", {})
    second = (
        client.get(
            "/v1/events",
            headers=alpha,
            params={"descending": "true", "through": first[-1]["sequence"] - 1},
        )
        .raise_for_status()
        .json()
    )
    assert [e["sequence"] for e in first + second] == list(range(209, 0, -1))
    for term in ["#209", "REVIEWER-b", "control.test", first[0]["hash"]]:
        found = (
            client.get("/v1/events", headers=alpha, params={"q": term}).raise_for_status().json()
        )
        assert len(found) == 1 and found[0]["kind"] == "control.test"
    for term in ["%", "_", "beta.only"]:
        assert client.get("/v1/events", headers=alpha, params={"q": term}).json() == []
    assert client.get("/v1/events?q=control.test", headers=beta).json() == []
    found = client.get(
        "/v1/events", headers=alpha, params={"q": "审批", "kind": ["control.test", "token.issued"]}
    ).json()
    assert [e["sequence"] for e in found] == [1, 209]
    assert client.get(
        "/v1/events",
        headers=alpha,
        params={"after": 203, "through": 209, "kind": "experiment.test"},
    ).json() == list(reversed(first[1:6]))
    assert client.get("/v1/events?through=-1", headers=alpha).status_code == 422
    assert client.get("/v1/events?q=%00", headers=alpha).status_code == 422


def test_admin_can_find_and_end_sessions_without_disclosing_secrets(database, client):
    from blackbox.domain import now_ms
    from blackbox.schema import Credential

    key_id, admin = token(database, Role.ADMIN, "owner")
    _, beta = token(database, Role.ADMIN, "other", tenant="beta")
    _, operator = token(database, Role.OPERATOR, "operator")
    roles = [Role.ADMIN, Role.REVIEWER, Role.VIEWER]
    pairs = []
    with database.transaction(write=True) as session:
        for index, role in enumerate(roles):
            row, raw = issue(
                session,
                Actor(tenant="alpha", subject="sso-user-" + str(index), role=role),
                issuer="fixture",
                ttl_seconds=600,
                kind="session",
            )
            row.created_at = now_ms() - index * 1000
            if index == 2:
                row.expires_at = now_ms() - 1
            pairs.append((row.id, raw))
        assert session.get(Credential, key_id)
    assert all(row["kind"] == "token" for row in client.get("/v1/tokens", headers=admin).json())
    listed = client.get("/v1/tokens?kind=session", headers=admin)
    assert listed.status_code == 200 and [row["id"] for row in listed.json()] == [
        p[0] for p in pairs
    ]
    assert all(raw not in listed.text for _, raw in pairs)
    assert all("digest" not in row and not row["current"] for row in listed.json())
    assert len(client.get("/v1/tokens?kind=session&state=active", headers=admin).json()) == 2
    assert (
        client.get("/v1/tokens?kind=session&state=expired", headers=admin).json()[0]["id"]
        == pairs[2][0]
    )
    assert client.get("/v1/tokens?kind=session&limit=1&offset=1", headers=admin).json() == [
        listed.json()[1]
    ]
    assert client.get("/v1/tokens?kind=session&q=USER-1", headers=admin).json() == [
        listed.json()[1]
    ]
    assert client.get("/v1/tokens?kind=session&q=%25", headers=admin).json() == []
    assert client.get("/v1/tokens?kind=session", headers=beta).json() == []
    assert client.get("/v1/tokens?kind=session", headers=operator).status_code == 403
    endpoint = "/v1/tokens/" + pairs[1][0]
    assert client.delete(endpoint, headers=beta).status_code == 404
    assert client.delete(endpoint, headers=operator).status_code == 403
    client.cookies.set("bb_session", pairs[0][1])
    assert client.get("/v1/tokens?kind=session").json()[0]["current"]
    assert client.delete("/v1/tokens/" + pairs[0][0], headers=HEADERS).status_code == 409
    client.cookies.set("bb_session", pairs[1][1])
    assert client.get("/v1/me").json()["role"] == "reviewer"
    assert client.delete(endpoint, headers=admin).status_code == 204
    assert client.get("/v1/me").status_code == 401
    revoked = client.get("/v1/tokens?kind=session&state=revoked", headers=admin).json()
    assert len(revoked) == 1 and revoked[0]["id"] == pairs[1][0]
    events = client.get("/v1/events", headers=admin).json()
    assert events[-1]["kind"] == "session.revoked" and events[-1]["data"] == {"id": pairs[1][0]}


def test_run_search_orders_millisecond_ties_and_survives_newer_inserts(platform, client):
    from blackbox.schema import Run

    _, viewer = token(platform.db, Role.VIEWER, "analyst")
    source = platform.submit()
    values = {c.key: getattr(source, c.key) for c in Run.__table__.columns}
    with platform.db.transaction(write=True) as session:
        for index in range(210):
            session.add(
                Run(
                    **{
                        **values,
                        "id": f"r{index:03d}",
                        "request_key": f"key-{index}",
                        "created_at": source.created_at + 1,
                        "intent": {
                            **source.intent,
                            "order_id": f"TEST-{index}",
                            "reason": "交易复核_10%",
                        },
                        "sandbox": True,
                    }
                )
            )

    def page(**kwargs):
        return client.post("/v1/runs/search", headers=viewer, json=kwargs).raise_for_status().json()

    assert page(q="ORD-7829")["items"][0]["id"] == source.id
    assert page(q="交易复核_10%", limit=1)["items"][0]["id"] == "r209"
    assert page(q="_10%")["items"][0]["id"] == "r209"
    assert not page(q="交易复核%")["items"]
    assert not page(q="1_0%")["items"]
    assert not page(q="test", sandbox=False)["items"]
    assert not page(q="test", status="failed")["items"]
    assert not page(q="test", tool="data.export")["items"]
    first = page(q=" REFUND-assistant ", limit=200, tool="payments.refund", status="queued")
    assert len(first["items"]) == 200
    cursor = first["next_cursor"]
    assert cursor == {"id": "r010", "created_at": source.created_at + 1}
    platform.submit(key="newer")
    second = page(q="refund-assistant", before=cursor)
    assert [r["id"] for r in second["items"]] == [f"r{i:03d}" for i in range(9, -1, -1)] + [
        source.id
    ]
    assert second["next_cursor"] is None
    assert page(q="cs-agent", before=cursor, sandbox=True)["items"][0]["id"] == "r009"


@pytest.mark.parametrize(
    "body",
    [
        {"limit": 201},
        {"sandbox": "false"},
        {"before": {"created_at": 1}},
        {"before": {"created_at": 2**63, "id": "valid"}},
        {"q": "A" * 129},
        {"q": "  "},
        {"tenant": "beta"},
        {"q": "private\ttext"},
    ],
)
def test_invalid_search_never_echoes_the_query(platform, client, body):
    _, viewer = token(platform.db, Role.VIEWER, "analyst")
    res = client.post("/v1/runs/search", headers=viewer, json=body)
    assert res.status_code == 422 and "private" not in res.text


@pytest.mark.parametrize("cursor", ["9223372036854775808", "-1", "1e8", "0" * 20])
def test_invalid_sse_cursor_does_not_open_the_stream(database, client, cursor):
    _, viewer = token(database, Role.VIEWER, "analyst")
    res = client.get("/v1/events/stream", headers={**viewer, "Last-Event-ID": cursor})
    assert res.status_code == 400 and res.json()["code"] == "invalid_cursor"


def test_run_search_only_sees_stored_scrubbed_reasons(database, client):
    _, operator = token(database, Role.OPERATOR, "support-bot", agent="refund-assistant")
    request = {"intent": {**PAYLOAD["intent"], "reason": "工单 contact@example.org 1797106921359"}}
    result = (
        client.post("/v1/runs", headers={**operator, "Idempotency-Key": "scrubbed"}, json=request)
        .raise_for_status()
        .json()
    )
    assert result["intent"]["reason"] == "工单 [email] [number]"
    for query in ("1797106921359", "contact@example.org"):
        page = (
            client.post("/v1/runs/search", headers=operator, json={"q": query})
            .raise_for_status()
            .json()
        )
        assert page["items"] == []
    page = (
        client.post("/v1/runs/search", headers=operator, json={"q": "工单"})
        .raise_for_status()
        .json()
    )
    assert page["items"] == [result]


def test_scoped_trace_filters_workspace_policy_budget_review_and_actor_search(platform, client):
    from blackbox.domain import Policy, RefundBudget

    p = platform
    p.cmd.update_policy(
        p.admin,
        Policy(
            allowed_agents=["refund-assistant", "independent-department"],
            refund_budget=RefundBudget(workspace_cents=900_000),
        ),
        1,
    )
    _, machine = token(p.db, Role.OPERATOR, "service-a", agent="refund-assistant")
    _, reviewer = token(p.db, Role.REVIEWER, "private-supervisor")
    _, viewer = token(p.db, Role.VIEWER, "audit-reader")
    run = (
        client.post("/v1/runs", headers={**machine, "Idempotency-Key": "refund"}, json=PAYLOAD)
        .raise_for_status()
        .json()
    )
    path = "/v1/runs/" + run["id"]
    for _ in range(4):
        assert p.worker.tick()
    waiting = client.get(path, headers=machine).raise_for_status().json()
    decision = {
        "decision": "approve",
        "fingerprint": waiting["decision"]["fingerprint"],
        "comment": "internal handling note",
    }
    client.post(
        "/v1/approvals/" + waiting["approval_id"] + "/decision", headers=reviewer, json=decision
    ).raise_for_status()
    assert p.worker.tick() and p.worker.tick()
    assert client.get(path, headers=machine).json()["output"]["verified"]
    endpoint = "/v1/events?run_id=" + run["id"]
    private = client.get(endpoint, headers=viewer).raise_for_status()
    reduced = client.get(endpoint, headers=machine).raise_for_status()
    for text in (
        "internal handling note",
        "private-supervisor",
        "independent-department",
        "900000",
        "reviewer_binding",
        "evidence_hash",
    ):
        assert text in private.text and text not in reduced.text
    assert all("projection" not in item for item in private.json())
    original = {item["sequence"]: item for item in private.json()}
    assert len(original) == len(reduced.json())
    for item in reduced.json():
        assert item["projection"] == "agent" and item["hash"] == original[item["sequence"]]["hash"]
        assert {"step", "status"} <= item["data"].keys()
    compact = {item["kind"]: item for item in reduced.json()}
    assert compact["policy.checked"]["data"]["output"]["verdict"] == "approval"
    assert compact["approval.approved"]["actor"] == "user"
    assert compact["run.succeeded"]["data"]["output"]["verified"]
    assert client.get(endpoint + "&q=private-supervisor", headers=machine).json() == []
    assert len(client.get(endpoint + "&q=private-supervisor", headers=viewer).json()) == 1
    assert len(client.get(endpoint + "&q=user", headers=machine).json()) == 1
    assert client.get("/v1/audit/verify", headers=viewer).json()["valid"]


def test_scoped_trace_unknown_event_has_no_implicit_field_access(platform):
    from blackbox.audit import record
    from blackbox.readside import fetch_events

    p = platform
    run = p.submit()
    machine = p.operator.model_copy(update={"agent": "refund-assistant"})
    with p.db.transaction(write=True) as session:
        record(
            session,
            "alpha",
            "future.action",
            "admin",
            {"output": {"policy": "private"}, "internal": True},
            run=run,
        )
    event = fetch_events(p.db, machine, 0, 1, descending=True)[0]
    assert event["kind"] == "future.action" and event["actor"] == "user"
    assert event["data"] == {"step": "observe", "status": "queued"}
