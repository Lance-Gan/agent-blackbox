"""Version-fenced writes, including uncertainty at both sides of a process crash."""

import json
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from pathlib import Path
from threading import Barrier

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import func, select
from test_agent_runtime import Harness, principal

from blackbox.api import create_app
from blackbox.audit import verify_chain
from blackbox.config import Settings
from blackbox.domain import DecisionInput, Problem, Role, digest, now_ms
from blackbox.runtime.actions import Actions
from blackbox.runtime.adapters import HttpsReader
from blackbox.runtime.catalog import catalog, update_profile
from blackbox.runtime.contracts import Grant, GrantChange, Proposal, SessionRequest
from blackbox.runtime.insights import insights
from blackbox.runtime.worker import Executor
from blackbox.schema import AgentSession, Credential, Event, RuntimeDispatch, Tenant
from blackbox.simulation import SessionScenario

EXAMPLE = json.loads((Path(__file__).parents[1] / "examples/runtime/tickets.json").read_text())
READ, ACTION, REQUEST = (EXAMPLE[key] for key in ("read", "action", "request"))
READ_URL, CHANGE_URL = "https://crm.example/read", "https://commands.example/change"
CONFIG = {
    "runtime_tools": [READ],
    "runtime_tools_url": READ_URL,
    "runtime_tools_key": "read-service",
    "runtime_actions": [ACTION],
    "runtime_actions_url": CHANGE_URL,
    "runtime_actions_key": "write-service",
    "integration_tenant": "alpha",
}
RESULT = {"resource_id": "TK-42", "queue": "billing", "version": 4}
ARGS = {"resource_id": "TK-42", "queue": "billing", "expected_version": 3}


class Receiver:
    def __init__(self):
        self.calls = []
        self.sent = []
        self.record = {"resource_id": "TK-42", "current_queue": "incoming", "version": 3}
        self.state = "applied"
        self.mode = "ok"

    def __call__(self, req):
        url = str(req.url)
        self.calls.append((req.method, url))
        if url == READ_URL:
            body = json.loads(req.content)
            assert req.headers["Authorization"] == "Bearer read-service"
            assert body["tool"] == "tickets.read" and body["arguments"] == {"ticket": "TK-42"}
            return httpx.Response(200, json={"call_id": body["call_id"], "output": self.record})
        assert req.headers["Authorization"] == "Bearer write-service"
        if req.method == "POST":
            assert url == CHANGE_URL + "/dispatch"
            body = json.loads(req.content)
            self.sent.append(body)
            assert body["protocol"] == "record-change-v1" and body["tenant"] == "alpha"
            assert body["tool"] == "tickets.assign" and body["version"] == 1
            assert req.headers["Idempotency-Key"] == body["operation_id"]
            assert req.headers["If-Match"] == '"3"' and body["arguments"] == ARGS
            assert (
                digest({k: v for k, v in body.items() if k != "request_hash"})
                == body["request_hash"]
            )
            assert body["expires_at"] > now_ms()
            if self.mode == "timeout":
                raise httpx.ReadTimeout("secret echo")
            if self.mode == "redirect":
                return httpx.Response(307, headers={"Location": "https://wrong.example"})
            if self.mode == "crash":
                raise SystemExit("process interrupted after dispatch")
            return httpx.Response(202, json={"status": "ignored", "result": {"version": -1}})
        assert req.method == "GET" and url.startswith(CHANGE_URL + "/receipts/")
        if self.state == "absent" or not self.sent:
            return httpx.Response(404)
        body = self.sent[0]
        assert url.endswith("/" + body["operation_id"])
        receipt = {k: body[k] for k in ("request_hash", "operation_id")}
        if self.state in ("pending", "declined"):
            return httpx.Response(200, json={**receipt, "status": self.state})
        if self.state == "refused":
            return httpx.Response(403)
        receipt.update(status="applied", result=dict(RESULT))
        if self.state == "extra":
            receipt["extra"] = "secret echo"
        if self.state == "id":
            receipt["operation_id"] = "ses_elsewhere"
        if self.state == "hash":
            receipt["request_hash"] = "0" * 64
        if self.state == "version":
            receipt["result"]["version"] = True
        if self.state == "value":
            receipt["result"]["queue"] = "support"
        return httpx.Response(200, json=receipt)


def pin(h):
    return next(
        t.fingerprint
        for t in catalog(h.db, h.settings, h.admin).tools
        if t.manifest.name == "tickets.assign"
    )


def grant(h, pin_value, revision=0):
    return update_profile(
        h.db,
        h.settings,
        h.admin,
        "case-router",
        GrantChange(
            revision=revision,
            grant=Grant(
                tools=["tickets.read", "tickets.assign"],
                action_pins={"tickets.assign": pin_value} if pin_value else {},
            ),
        ),
    )


@pytest.fixture
def env(database):
    h = Harness(database, **CONFIG)
    h.remote = Receiver()
    h.grant = grant(h, pin(h))
    with httpx.Client(transport=httpx.MockTransport(h.remote), follow_redirects=True) as client:
        h.executor = Executor(
            h.db,
            h.settings,
            reader=HttpsReader(READ_URL, "read-service", client),
            writer=Actions(CHANGE_URL, "write-service", client),
        )
        yield h


def pending(h, key="dispatch-01"):
    row = h.drain(h.submit(key, **REQUEST))
    assert row.status == "awaiting_approval" and row.pending.arguments == ARGS
    return row


def fence_count(h):
    with h.db.transaction() as s:
        return s.scalar(select(func.count()).select_from(RuntimeDispatch))


def evidence(h, item):
    with h.db.transaction() as s:
        assert verify_chain(s, "alpha")["valid"]
        events = [s.get(Event, ("alpha", seq)) for seq in item.events]
        assert "write-service" not in str([e.data for e in events])
        assert "secret echo" not in str([e.data for e in events])
        return {e.kind: e.data for e in events}


def test_grants_preview_independent_review_verified_receipt_and_retry(env):
    h = env
    grant_before = Grant(tools=["tickets.read"]).model_dump()
    assert "action_pins" not in grant_before
    plan = h.runtime.preview(h.operator, SessionRequest.model_validate(REQUEST))
    assert plan.external_reads == ["tickets.read"] and plan.external_writes == ["tickets.assign"]
    assert plan.requires_approval and plan.minimum_units == 5 and h.remote.calls == []
    assert (
        len(catalog(h.db, h.settings, principal(h.db, "other", Role.ADMIN, tenant="beta")[0]).tools)
        == 4
    )
    item = pending(h)
    assert evidence(h, item)["runtime.approval_requested"]["projected"] == RESULT
    same, _ = principal(h.db, h.operator.subject, Role.REVIEWER)
    with pytest.raises(Problem, match="Independent"):
        h.runtime.review(
            same, item.id, DecisionInput(decision="approve", fingerprint=item.review.fingerprint)
        )
    assert not h.remote.sent and fence_count(h) == 0
    h.approve(item)
    assert h.executor.tick()
    sent = h.get(item)
    assert sent.step == "verify" and sent.result is None and sent.status == "running"
    with pytest.raises(Problem, match="committed"):
        h.runtime.cancel(h.operator, item.id)
    assert len(h.remote.sent) == 1 and h.remote.sent[0]["action_pin"] == pin(h)
    assert h.remote.sent[0]["review_hash"] == item.review.fingerprint
    assert h.remote.sent[0]["expires_at"] == item.review.expires_at
    final = h.drain(sent)
    assert final.status == "succeeded" and final.result == RESULT and final.spent == 5
    assert h.submit("dispatch-01", **REQUEST).id == item.id
    assert fence_count(h) == 1 and len(h.remote.sent) == 1 and len(h.remote.calls) == 3
    assert {
        "runtime.dispatch_reserved",
        "runtime.dispatch_acknowledged",
        "runtime.succeeded",
    } <= evidence(h, final).keys()


@pytest.mark.parametrize(
    "key,value",
    [
        ("runtime_actions_url", None),
        ("runtime_actions_url", "http://bad.example"),
        ("runtime_actions_url", "https://bad.example/?key=value"),
        ("runtime_actions_key", None),
        ("runtime_actions_key", "read-service"),
        ("runtime_tools", []),
        ("integration_tenant", None),
        ("runtime_actions", []),
    ],
)
def test_configuration_requires_dedicated_write_identity_and_read(key, value):
    with pytest.raises(ValidationError):
        Settings(_env_file=None, mode="self-hosted", **{**CONFIG, key: value})


@pytest.mark.parametrize(
    "change",
    [
        "wrong_source",
        "missing_version",
        "impersonate",
        "payment",
        "duplicate",
        "wrong_output",
        "open_text",
        "unbounded_number",
        "hidden_change",
        "secret",
        "arbitrary_driver",
        "unknown_source",
        "session_id",
        "missing_change",
        "alias",
        "wrong_id_type",
    ],
)
def test_invalid_actions_rejected_at_startup(change):
    config = deepcopy(CONFIG)
    spec = config["runtime_actions"][0]
    if change == "wrong_source":
        spec["inputs"]["resource_id"]["source"] = "other.read"
    elif change == "missing_version":
        del spec["inputs"]["expected_version"]
    elif change == "impersonate":
        spec["name"] = "inventory.reserve"
    elif change == "payment":
        spec["name"] = "payments.debit"
    elif change == "duplicate":
        spec["name"] = "tickets.read"
    elif change == "wrong_output":
        spec["outputs"]["queue"] = {"kind": "integer"}
    elif change == "open_text":
        spec["inputs"]["queue"] = {"kind": "string"}
    elif change == "unbounded_number":
        spec["inputs"]["queue"] = spec["outputs"]["queue"] = {"kind": "integer"}
    elif change == "hidden_change":
        spec["inputs"]["queue"]["source"] = "tickets.read"
    elif change == "secret":
        spec["inputs"]["password"] = {"kind": "boolean"}
    elif change == "arbitrary_driver":
        spec["driver"] = "https"
    elif change == "unknown_source":
        config["runtime_tools"][0]["name"] = "other.read"
    elif change == "session_id":
        spec["inputs"]["queue"] = spec["outputs"]["queue"] = {"kind": "session_id"}
    elif change == "missing_change":
        del spec["inputs"]["queue"]
    elif change == "alias":
        spec["inputs"]["resource_id"]["field"] = "unrelated"
    elif change == "wrong_id_type":
        config["runtime_tools"][0]["outputs"]["resource_id"]["kind"] = "integer"
    with pytest.raises(ValidationError):
        Settings(_env_file=None, mode="self-hosted", **config)
    with pytest.raises(ValidationError):
        Settings(_env_file=None, mode="demo", **CONFIG)


def test_authorization_requires_pinned_action_and_upstream_fingerprint(env):
    h = env
    for invalid in (None, "0" * 64):
        with pytest.raises(Problem, match="pin every"):
            grant(h, invalid, 1)
    with pytest.raises(ValidationError):
        Grant(tools=["tickets.read"], action_pins={"tickets.assign": pin(h)})
    previous = pin(h)
    h.settings.runtime_tools_url = "https://different.example/read"
    assert pin(h) != previous
    with pytest.raises(Problem, match="outdated"):
        h.submit(**REQUEST)
    assert h.remote.calls == []


def test_old_read_grant_cannot_automatically_promote_to_writer(database):
    config = deepcopy(CONFIG)
    del config["runtime_actions"], config["runtime_actions_url"], config["runtime_actions_key"]
    config["runtime_tools"].append(ACTION)
    h = Harness(database, **config)
    grant(h, None)
    h.runtime.settings = Settings(_env_file=None, mode="self-hosted", **CONFIG)
    with pytest.raises(Problem, match="outdated"):
        h.submit(**REQUEST)


@pytest.mark.parametrize(
    "change,reason",
    [
        ("reviewer", "runtime.reviewer_revoked"),
        ("operator", "runtime.actor_revoked"),
        ("profile", "runtime.grant_changed"),
        ("route", "runtime.action_pin"),
        ("policy", "runtime.approval_changed"),
        ("missing", "runtime.dispatch_disabled"),
        ("suspend", "runtime.suspended"),
    ],
)
def test_recheck_before_external_dispatch(env, change, reason):
    h = env
    item = pending(h)
    h.approve(item)
    if change == "profile":
        grant(h, pin(h), 1)
    elif change == "route":
        h.executor.config = h.settings.model_copy(
            update={"runtime_actions_url": "https://changed.example/v2"}
        )
    elif change == "missing":
        h.executor.writer = None
    else:
        with h.db.transaction(write=True) as s:
            if change in ("operator", "reviewer"):
                s.get(Credential, getattr(h, change).credential).revoked_at = 1
            elif change == "policy":
                s.get(Tenant, "alpha").revision += 1
            else:
                workspace = s.get(Tenant, "alpha")
                workspace.policy = {**workspace.policy, "suspended": True}
    final = h.drain(item)
    assert final.status == "blocked" and final.error == reason
    assert not h.remote.sent and fence_count(h) == 0


def test_sdk_cannot_substitute_resource_or_change(env):
    h = env
    first = h.submit(**REQUEST, model="sdk")
    item = h.runtime.propose(
        h.operator,
        first.id,
        Proposal(
            tool="tickets.read", rationale="read", turn=first.turn, arguments={"ticket": "TK-42"}
        ),
    )
    read = h.drain(item)
    assert read.candidates[0].arguments == ARGS
    rejected = h.runtime.propose(
        h.operator,
        first.id,
        Proposal(
            tool="tickets.assign",
            rationale="change",
            turn=read.turn,
            arguments={**ARGS, "queue": "support"},
        ),
    )
    assert rejected.status == "blocked" and rejected.error == "runtime.arguments_changed"
    assert not h.remote.sent and fence_count(h) == 0


@pytest.mark.parametrize("field,value", [("resource_id", "../invalid"), ("version", 2**53 - 1)])
def test_non_record_target_cannot_be_approved(env, field, value):
    env.remote.record[field] = value
    result = env.drain(env.submit(**REQUEST))
    assert (
        result.error == "runtime.record_invalid"
        and result.status == "blocked"
        and not result.review
    )
    assert not env.remote.sent


@pytest.mark.parametrize("mode", ["timeout", "redirect"])
def test_lost_dispatch_reply_reads_independent_receipt_once(env, mode):
    h = env
    h.remote.mode = mode
    item = h.approve(pending(h))
    final = h.drain(item)
    assert final.status == "succeeded" and final.result == RESULT
    assert "runtime.dispatch_uncertain" in evidence(h, final)
    assert len(h.remote.sent) == 1 and len(h.remote.calls) == 3


@pytest.mark.parametrize(
    "state,error",
    [
        ("absent", "runtime.receipt_pending"),
        ("pending", "runtime.receipt_pending"),
        ("refused", "runtime.receipt_invalid"),
        ("extra", "runtime.receipt_mismatch"),
        ("id", "runtime.receipt_mismatch"),
        ("hash", "runtime.receipt_mismatch"),
        ("version", "runtime.receipt_mismatch"),
        ("value", "runtime.receipt_mismatch"),
    ],
)
def test_unconfirmed_state_read_only_operator_reconciliation(env, state, error):
    h = env
    h.remote.state = state
    item = h.approve(pending(h))
    unknown = h.drain(item)
    assert unknown.status == "needs_reconciliation" and unknown.error == error
    assert unknown.result is None and unknown.step == "verify" and unknown.finished_at
    assert unknown.retries == (2 if state in ("absent", "pending") else 0)
    queue = insights(h.db, h.reviewer, "1h", False)
    assert queue.attention[0].id == unknown.id and queue.counts["needs_reconciliation"] == 1
    assert not h.executor.tick()
    h.remote.state = "applied"
    _, bot = principal(h.db, "bot", Role.OPERATOR, agent="case-router")
    endpoint = f"/v1/runtime/sessions/{item.id}/reconcile"
    with TestClient(create_app(h.settings, h.db), base_url=h.settings.public_url) as client:
        assert client.post(endpoint, headers=h.review_auth).status_code == 403
        assert client.post(endpoint, headers=bot).status_code == 403
        res = client.post(endpoint, headers=h.op_auth).raise_for_status().json()
        assert res["status"] == "running" and not res["finished_at"]
        assert client.post(endpoint, headers=h.op_auth).status_code == 409
    final = h.drain(item)
    assert final.result == RESULT and final.status == "succeeded"
    assert len(h.remote.sent) == 1 and fence_count(h) == 1
    assert "runtime.reconciliation_requested" in evidence(h, final)


def test_confirmed_decline_is_final(env):
    h = env
    h.remote.state = "declined"
    item = h.approve(pending(h))
    final = h.drain(item)
    assert (
        final.status == "failed" and final.error == "runtime.action_declined" and not final.result
    )
    with pytest.raises(Problem, match="unresolved"):
        h.runtime.reconcile(h.operator, item.id)
    assert len(h.remote.sent) == 1


def test_receipt_verification_outlives_approval_and_reviewer_revocation(env, monkeypatch):
    h = env
    item = h.approve(pending(h))
    assert h.executor.tick()
    with h.db.transaction(write=True) as s:
        s.get(Credential, h.reviewer.credential).revoked_at = 1
        s.get(Credential, h.operator.credential).revoked_at = 1
        workspace = s.get(Tenant, "alpha")
        workspace.policy = {**workspace.policy, "suspended": True}
    monkeypatch.setattr("blackbox.domain.time.time_ns", lambda: (item.deadline + 10000) * 1_000_000)
    final = h.drain(item)
    assert final.status == "succeeded" and len(h.remote.sent) == 1


@pytest.mark.parametrize("point", ["before", "after"])
def test_worker_interruption_only_reclaims_receipt(env, point, monkeypatch):
    h = env
    item = h.approve(pending(h))
    claim = h.executor.claim()
    if point == "before":

        def interrupt(_):
            raise SystemExit("interrupted before send")

        monkeypatch.setattr(h.executor.writer, "send", interrupt)
    else:
        h.remote.mode = "crash"
    with pytest.raises(SystemExit):
        h.executor.process(claim)
    assert h.get(item).step == "verify" and fence_count(h) == 1
    h.executor.process(claim)
    with h.db.transaction(write=True) as s:
        s.get(AgentSession, item.id).lease_until = 0
    final = h.drain(item)
    assert final.recoveries == 1
    assert final.status == ("succeeded" if point == "after" else "needs_reconciliation")
    assert len(h.remote.sent) == (1 if point == "after" else 0)
    assert "runtime.recovered" in evidence(h, final)


def test_competing_workers_cannot_dispatch_same_record_version(env):
    h = env
    a = pending(h, "dispatch-a")
    b = pending(h, "dispatch-b")
    for item in (a, b):
        h.approve(item)
    claims = [h.executor.claim(), h.executor.claim()]
    barrier = Barrier(2)

    def run(claim):
        barrier.wait(timeout=5)
        h.executor.process(claim)

    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(run, claims))
    results = [h.drain(item) for item in (a, b)]
    assert sorted(v.status for v in results) == ["blocked", "succeeded"]
    assert {v.error for v in results} == {None, "runtime.version_reserved"}
    assert fence_count(h) == len(h.remote.sent) == 1


def test_original_route_and_fence_are_required_even_for_receipt_reads(env):
    h = env
    item = h.approve(pending(h))
    assert h.executor.tick()
    h.executor.config = h.settings.model_copy(
        update={"runtime_actions_url": "https://different.example/change"}
    )
    unknown = h.drain(item)
    assert (
        unknown.status == "needs_reconciliation" and unknown.error == "runtime.action_route_changed"
    )
    assert len(h.remote.calls) == 2
    h.runtime.settings = h.executor.config
    with pytest.raises(Problem, match="original receipt route"):
        h.runtime.reconcile(h.operator, item.id)
    h.executor.config = h.runtime.settings = h.settings
    h.runtime.reconcile(h.operator, item.id)
    with h.db.transaction(write=True) as s:
        s.get(RuntimeDispatch, item.id).request_hash = "0" * 64
    assert h.drain(item).error == "runtime.dispatch_changed" and len(h.remote.calls) == 2


def test_external_historical_projection_and_paired_scenarios_never_dispatch(env):
    h = env
    source = pending(h)
    with h.db.transaction() as s:
        proof = s.get(Event, ("alpha", source.events[-1]))
        event = {"sequence": proof.sequence, "hash": proof.hash}
    scenario = SessionScenario(label="未批准的提案", event=event, revision=1)
    child, _ = h.runtime.fork(h.operator, source.id, scenario, "fork-ticket")
    result = h.drain(child)
    assert result.status == "succeeded" and result.result == RESULT and not result.review
    assert evidence(h, result)["runtime.simulated"]["receipt"] == RESULT
    case = {
        "label": "工单路由",
        "source": source.id,
        "event": event,
        "revision": 1,
        "expected": "verified",
        "output": RESULT,
    }
    fault = {
        **case,
        "label": "回执冲突",
        "output": {},
        "fault": "verify_mismatch",
        "expected": "simulation.receipt_mismatch",
    }
    url = "/v1/runtime/experiments"
    with TestClient(create_app(h.settings, h.db), base_url=h.settings.public_url) as client:
        created = client.post(
            url,
            headers={**h.op_auth, "Idempotency-Key": "tickets-pair"},
            json={"name": "工单分派", "cases": [case, fault]},
        )
        assert created.status_code == 201, created.text
        h.drain(source)
        report = (
            client.get(url + "/" + created.json()["id"], headers=h.op_auth)
            .raise_for_status()
            .json()
        )
        assert report["gate"]["passed"] and report["completed"] == 4
    assert len(h.remote.calls) == 1 and not h.remote.sent and fence_count(h) == 0
    assert h.get(source).status == "awaiting_approval"
