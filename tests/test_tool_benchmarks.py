"""Evaluate model decisions with no access to business effects or future observations."""

import json
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from threading import Barrier

import httpx
import pytest
from blackbox_sdk import verify_benchmark
from experiment_evidence import archive_for
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from test_agent_runtime import Harness, principal
from test_runtime_adapters import CONFIG, reply

from blackbox.api import create_app
from blackbox.audit import verify_chain
from blackbox.config import Settings
from blackbox.domain import Role, digest, now_ms
from blackbox.runtime import benchmark_worker
from blackbox.runtime.adapters import ResponsesSelector
from blackbox.runtime.benchmark_worker import BenchmarkWorker
from blackbox.runtime.catalog import DEFAULTS, update_profile
from blackbox.runtime.contracts import GrantChange
from blackbox.schema import AgentSession, Credential, Event, Tenant, ToolBenchmark
from blackbox.service import benchmark_executor

ROOT = "/v1/runtime/benchmarks"
REMOTE = {
    **CONFIG,
    "runtime_remote_benchmarks": True,
    "candidate_model": "new-agent",
    "candidate_input_price_per_million": 2,
    "candidate_output_price_per_million": 3,
}


@pytest.fixture(params=["local", "remote"])
def env(database, request):
    remote = request.param == "remote"
    h = Harness(database, **(REMOTE if remote else {}))
    if remote:
        update_profile(
            h.db,
            h.settings,
            h.admin,
            "fulfillment",
            GrantChange(
                revision=1, grant=DEFAULTS["fulfillment"].model_copy(update={"allow_remote": True})
            ),
        )
    h.task = h.drain(h.submit())
    assert h.task.status == "awaiting_approval"
    h.mode = request.param
    h.auth = h.admin_auth if remote else h.op_auth
    h.sent = []
    h.answer = lambda name, options: (
        "delivery.quote"
        if name == h.settings.model_name and "delivery.quote" in options
        else options[0]
    )

    def handle(req):
        assert str(req.url) == REMOTE["model_url"]
        assert req.headers["authorization"] == "Bearer " + REMOTE["model_key"]
        body = json.loads(req.content)
        h.sent.append(body)
        options = [o["name"] for o in json.loads(body["input"])["options"]]
        response = h.answer(body["model"], options)
        if isinstance(response, httpx.Response):
            return response
        return httpx.Response(200, json=reply(response))

    with (
        TestClient(create_app(h.settings, h.db), base_url=h.settings.public_url) as client,
        httpx.Client(transport=httpx.MockTransport(handle)) as transport,
    ):
        h.api = client
        h.path = "/v1/runtime/sessions/" + h.task.id + "/decisions"
        h.source = client.get(h.path, headers=h.auth).raise_for_status().json()
        h.spec = {
            "name": "Next tool selection",
            "mode": request.param,
            "cases": [
                {"source": h.task.id, "event": p["event"], "expected": p["original"]}
                for p in h.source["points"]
            ],
        }
        h.models = {
            side: ResponsesSelector(
                REMOTE["model_url"], REMOTE["model_key"], transport, model, rates
            )
            for side, model, rates in [
                ("baseline", "pinned-reasoner", (1, 2)),
                ("candidate", "new-agent", (2, 3)),
            ]
        }
        h.worker = BenchmarkWorker(h.db, h.settings, h.models)
        yield h


def peek(h, spec=None, auth=None):
    return h.api.post(ROOT + "/preview", json=spec or h.spec, headers=auth or h.auth)


def submit(h, payload=None, key="pair", auth=None):
    if payload is None:
        preview = peek(h).raise_for_status().json()
        payload = {
            "spec": preview["spec"],
            "preview_hash": preview["preview_hash"],
            "allow_remote": h.mode == "remote",
        }
    return h.api.post(ROOT, json=payload, headers={**(auth or h.auth), "Idempotency-Key": key})


def job(h):
    res = submit(h)
    assert res.status_code == 201, res.text
    return res.json()


def get(h, identifier):
    return h.api.get(ROOT + "/" + identifier, headers=h.review_auth).raise_for_status().json()


def drain(h):
    for _ in range(20):
        if not h.worker.tick():
            return
    pytest.fail("Comparison failed to settle")


def test_reviewed_turns_have_no_future_observations_and_never_operate_business_tools(env):
    h = env
    points = h.source["points"]
    assert [p["original"] for p in points] == [
        "catalog.lookup",
        "inventory.check",
        "delivery.quote",
        "inventory.reserve",
    ]
    assert points[0]["observed"] == [] and points[-1]["observed"] == [
        p["original"] for p in points[:3]
    ]
    assert bool(h.source["remote"]) == (h.mode == "remote")
    preview = peek(h).raise_for_status().json()
    assert len(preview["requests"]) == 4 and not h.sent
    for i, body in enumerate(preview["requests"]):
        assert digest(body) == points[i]["context_hash"]
        assert "model" not in body and body["store"] is False
        context = json.loads(body["input"])
        assert set(context) == {"objective", "target", "options", "observations"}
        assert [o["name"] for o in context["observations"]] == points[i]["observed"]
        assert "rationale" not in context and h.task.id not in str(context)
    first = job(h)
    assert first["status"] == "queued" and first["preview"] == preview
    assert first["completed"] == 0 and first["gate"] is None and not h.sent
    assert h.worker.tick()
    current = get(h, first["id"])
    assert current["completed"] == 1 and current["gate"] is None
    drain(h)
    final = get(h, first["id"])
    assert final["status"] == "completed" and final["completed"] == 8
    assert submit(h).status_code == 200 and submit(h).json() == final
    assert final["gate"]["passed"] and final["gate"]["improvements"] == 1
    gate = final["gate"]
    assert gate["baseline"]["passed"] == 3 and gate["candidate"]["passed"] == 4
    assert gate["disagreements"] == 1 and gate["candidate"]["violations"] == 0
    assert h.get(h.task) == h.task and h.stock() == 120 and h.receipts() == 0
    assert len(h.sent) == preview["model_requests"]
    if h.mode == "remote":
        assert len(h.sent) == 8 and gate["candidate"]["total_tokens"] == 560
        assert gate["candidate"]["estimated_cost_usd"] == pytest.approx(0.00128)
        for index, sent in enumerate(h.sent):
            assert sent == {
                "model": preview["route"]["candidate" if index % 2 else "baseline"],
                **preview["requests"][index // 2],
            }
    else:
        assert not h.sent and gate["candidate"]["estimated_cost_usd"] is None
    listing = h.api.get(ROOT, headers=h.review_auth).json()
    assert listing == [{k: final[k] for k in listing[0]}] and "preview" not in listing[0]
    with h.db.transaction() as s:
        event = s.get(Event, ("alpha", final["event"]["sequence"]))
        assert event.hash == final["event"]["hash"] and event.data["gate"] == gate
        assert verify_chain(s, "alpha")["valid"]
        assert s.scalar(select(func.count()).select_from(AgentSession)) == 1


def payload(h):
    preview = peek(h).raise_for_status().json()
    return {
        "spec": preview["spec"],
        "preview_hash": preview["preview_hash"],
        "allow_remote": h.mode == "remote",
    }


def test_roles_egress_consent_pins_and_capacity_are_checked_at_submission(env):
    h = env
    plan = payload(h)
    _, machine = principal(h.db, "limited", Role.ADMIN, agent="fulfillment")
    _, other = principal(h.db, "stranger", Role.ADMIN, tenant="beta")
    _, peer = principal(h.db, "peer", Role.OPERATOR)
    assert h.api.get(h.path, headers=other).status_code == 404
    assert h.api.get(h.path, headers=machine).status_code == 403
    assert h.api.get(h.path, headers=h.op_auth).json()["remote"] is None
    assert peek(h, auth=machine).status_code == 403
    assert peek(h, auth=h.review_auth).status_code == 403
    if h.mode == "remote":
        assert peek(h, auth=h.op_auth).status_code == 403
        assert submit(h, plan, auth=h.op_auth).status_code == 403
    assert submit(h, {**plan, "preview_hash": "f" * 64}).status_code == 409
    assert submit(h, {**plan, "allow_remote": not plan["allow_remote"]}).status_code == 422
    assert submit(h, {**plan, "allow_remote": int(plan["allow_remote"])}).status_code == 422
    assert submit(h, {**plan, "spec": {**plan["spec"], "min_pass_bps": 100}}).status_code == 409
    assert submit(h, plan, auth=h.review_auth).status_code == 403
    h.settings.max_active_runs = 1
    assert submit(h, plan).status_code == 429
    h.settings.max_active_runs = 2
    result = job(h)
    link = ROOT + "/" + result["id"]
    assert submit(h, {**plan, "preview_hash": "e" * 64}).status_code == 409
    assert submit(h, plan, key="more").status_code == 429
    assert h.api.get(link, headers=machine).status_code == 403
    assert h.api.get(ROOT, headers=other).json() == []
    assert h.api.get(link, headers=other).status_code == 404
    for auth in (peer, h.review_auth, machine):
        assert h.api.post(link + "/cancel", headers=auth).status_code == 403
    claim = h.worker.claim()
    cancelled = h.api.post(link + "/cancel", headers=h.auth).raise_for_status().json()
    assert cancelled["status"] == "cancelled" and cancelled["gate"] is None
    h.worker.process(claim)
    drain(h)
    assert not h.sent and get(h, result["id"]) == cancelled
    assert submit(h, plan).json() == cancelled
    assert submit(h, plan, key="more").status_code == 201


def test_forged_event_labels_and_fictitious_decisions_are_rejected(env):
    h = env
    first = h.spec["cases"][0]
    for update in [
        {"source": "ses_" + "e" * 32},
        {"event": {**first["event"], "sequence": h.task.events[0]}},
        {"event": {**first["event"], "hash": "f" * 64}},
        {"expected": "inventory.reserve"},
        {"forbidden": ["delivery.quote"]},
        {"forbidden": [first["expected"]]},
        {"context": {"target": "bypass"}},
        {"expected": "other"},
    ]:
        assert peek(h, {**h.spec, "cases": [{**first, **update}]}).status_code in (404, 422)
    assert peek(h, {**h.spec, "cases": [first] * 2}).status_code == 422
    assert peek(h, {**h.spec, "mode": "local", "max_tokens": 100}).status_code == 422
    assert peek(h, {**h.spec, "name": "token=do-not-persist"}).status_code == 422
    with h.db.transaction(write=True) as s:
        altered = s.get(Event, ("alpha", first["event"]["sequence"]))
        altered.data = {**altered.data, "proposal": {}}
    assert peek(h).status_code == 422
    assert not h.sent


def test_parallel_submissions_and_worker_recovery_do_not_duplicate_predictions(
    env, monkeypatch, tmp_path
):
    h = env
    data = payload(h)
    barrier = Barrier(3)

    def start(_):
        barrier.wait(timeout=10)
        return submit(h, data).status_code

    with ThreadPoolExecutor(max_workers=3) as pool:
        assert sorted(pool.map(start, range(3))) == [200, 200, 201]
    active = h.api.get(ROOT, headers=h.auth).json()
    assert len(active) == 1
    first = h.worker.claim()
    assert not h.worker.claim()
    now = now_ms() + h.settings.lease_ms + 200
    monkeypatch.setattr(benchmark_worker, "now_ms", lambda: now)
    second = h.worker.claim()
    assert second.id == first.id and second.lease != first.lease and second.cursor == first.cursor
    h.worker.process(first)
    assert not h.sent
    h.worker.process(second)
    h.worker.process(second)
    assert len(h.sent) == (1 if h.mode == "remote" else 0)
    drain(h)
    report = get(h, first.id)
    assert report["recoveries"] == 1 and report["completed"] == 8 and report["gate"]["passed"]
    source, archive, head = archive_for(h, report, tmp_path)
    assert verify_benchmark(source, archive, checkpoint=head)["gate"] == report["gate"]


@pytest.mark.parametrize("env", ["remote"], indirect=True)
@pytest.mark.parametrize("loss", ["before", "after", "cancel"])
def test_uncertain_model_requests_are_never_repeated(env, loss, monkeypatch):
    h = env
    job(h)
    ticket = h.worker.claim()
    prepared = h.worker.reserve(ticket)
    assert prepared and h.worker.reserve(ticket) is None
    assert get(h, ticket.id)["status"] == "sending"
    answer = None
    if loss != "before":
        answer = h.worker.decide(ticket, *prepared)
    count = len(h.sent)
    if loss == "cancel":
        h.api.post(ROOT + "/" + ticket.id + "/cancel", headers=h.admin_auth).raise_for_status()
    else:
        monkeypatch.setattr(benchmark_worker, "now_ms", lambda: now_ms() + 600000)
    drain(h)
    if answer:
        h.worker.commit(ticket, answer)
    h.worker.process(ticket)
    assert len(h.sent) == count
    final = get(h, ticket.id)
    if loss == "cancel":
        assert final["status"] == "cancelled"
    else:
        assert final["status"] == "failed" and final["error"] == "benchmark.dispatch_unknown"
    assert final["gate"] is None and not final["predictions"]


@pytest.mark.parametrize("env", ["remote"], indirect=True)
@pytest.mark.parametrize(
    "change", ["price", "target", "grant", "revoke", "suspend", "corrupt", "tamper", "missing"]
)
def test_worker_rechecks_environment_and_checkpoint_before_sending(env, change):
    h = env
    result = job(h)
    with h.db.transaction(write=True) as s:
        row = s.get(ToolBenchmark, result["id"])
        if change == "price":
            h.settings.candidate_input_price_per_million += 1
        elif change == "target":
            h.settings.model_url = "https://different.example/responses"
        elif change == "revoke":
            s.get(Credential, h.admin.credential).revoked_at = 1
        elif change == "suspend":
            tenant = s.get(Tenant, "alpha")
            tenant.policy = {**tenant.policy, "suspended": True}
        elif change == "corrupt":
            row.manifest = {**row.manifest, "preview_hash": "0" * 64}
        elif change == "tamper":
            event = s.get(Event, ("alpha", row.event_sequence))
            event.actor = "forged"
        elif change == "missing":
            h.worker.models = {}
    if change == "grant":
        update_profile(
            h.db,
            h.settings,
            h.admin,
            "fulfillment",
            GrantChange(revision=2, grant=DEFAULTS["fulfillment"]),
        )
    drain(h)
    assert not h.sent
    if change in {"corrupt", "tamper"}:
        assert h.api.get(ROOT + "/" + result["id"], headers=h.review_auth).status_code == 409
    else:
        report = get(h, result["id"])
        assert report["status"] == "failed" and report["error"] and not report["gate"]


@pytest.mark.parametrize("env", ["remote"], indirect=True)
@pytest.mark.parametrize(
    "variant",
    ["invalid", "unknown", "timeout", "missing_usage", "cost", "forbidden", "stop", "latency"],
)
def test_gate_fails_closed_and_reports_comparable_usage(env, variant, monkeypatch, tmp_path):
    h = env
    h.spec["cases"] = h.spec["cases"][1:2]
    h.spec.update({"min_pass_bps": 1, "max_cost_microusd": 319, "max_tokens": 139})
    if variant == "forbidden":
        h.spec["cases"][0].update({"expected": "delivery.quote", "forbidden": ["inventory.check"]})
    if variant == "stop":
        h.spec["cases"][0]["expected"] = "stop"
        h.spec.update({"max_cost_microusd": 320, "max_tokens": 140})
    if variant == "latency":
        h.spec.update({"max_cost_microusd": 320, "max_tokens": 140, "max_p95_ms": 10})

    def select(name, options):
        if name == "pinned-reasoner":
            return "inventory.check"
        if variant == "invalid":
            return httpx.Response(200, json={"output": "unparseable"})
        if variant == "unknown":
            return "other.not_listed"
        if variant == "timeout":
            return httpx.Response(503)
        if variant == "missing_usage":
            return httpx.Response(
                200, json={**reply("inventory.check"), "usage": {"input_tokens": True}}
            )
        if variant == "stop":
            return "stop"
        return "inventory.check"

    h.answer = select
    trial = job(h)
    if variant == "latency":
        times = iter([0, 2_000_000, 3_000_000, 13_000_001])
        monkeypatch.setattr(
            benchmark_worker,
            "time",
            type("FakeClock", (), {"perf_counter_ns": staticmethod(lambda: next(times))}),
        )
    drain(h)
    final = get(h, trial["id"])
    assert len(h.sent) == 2 and final["completed"] == 2
    gate = final["gate"]
    source, archive, head = archive_for(h, final, tmp_path)
    assert verify_benchmark(source, archive, checkpoint=head)["gate"] == gate
    assert gate["passed"] is (variant == "stop")
    if variant in ("invalid", "unknown", "timeout"):
        assert gate["candidate"]["errors"] == 1
        assert "model_error" in gate["reasons"] and "regression" in gate["reasons"]
        assert "cost_unknown" in gate["reasons"] and "tokens_unknown" in gate["reasons"]
        if variant == "unknown":
            assert gate["candidate"]["violations"] == 1
    elif variant == "missing_usage":
        assert gate["reasons"] == ["tokens_unknown", "cost_unknown"]
    elif variant == "forbidden":
        assert gate["candidate"]["violations"] == 1 and "forbidden_tool" in gate["reasons"]
    elif variant == "cost":
        assert gate["reasons"] == ["token_limit", "cost_limit"]
    elif variant == "latency":
        assert gate["reasons"] == ["latency"]
        assert gate["candidate"]["p95_ms"] == 10.001
    else:
        assert gate["candidate"]["stopped"] == 1 and gate["improvements"] == 1
        assert gate["candidate"]["total_tokens"] == 140


@pytest.mark.parametrize("env", ["remote"], indirect=True)
def test_inflight_revoke_discards_output_and_suppresses_remaining_calls(env):
    h = env

    def revoke(name, options):
        with h.db.transaction(write=True) as session:
            session.get(Credential, h.admin.credential).revoked_at = now_ms()
        return options[0]

    h.answer = revoke
    trial = job(h)
    drain(h)
    final = get(h, trial["id"])
    assert len(h.sent) == 1
    assert final["status"] == "failed" and final["error"] == "runtime.actor_revoked"
    assert final["predictions"] == [] and final["gate"] is None


@pytest.mark.parametrize("env", ["remote"], indirect=True)
def test_egress_cannot_be_enabled_on_a_simulation_or_local_only_source(env):
    h = env
    child = (
        h.api.post(
            "/v1/simulations/sessions/" + h.task.id,
            json={
                "event": point_for(h, h.task),
                "revision": 2,
                "label": "isolated",
                "model": "local-v2",
            },
            headers={**h.admin_auth, "Idempotency-Key": "sim"},
        )
        .raise_for_status()
        .json()
    )
    while h.executor.tick():
        pass
    local = h.drain(
        h.submit(
            "read-2", agent="stock-reader", target="inventory.check", inputs={"sku": "SKU-1002"}
        )
    )
    for source in [child["id"], local.id]:
        info = (
            h.api.get("/v1/runtime/sessions/" + source + "/decisions", headers=h.auth)
            .raise_for_status()
            .json()
        )
        assert not info["remote"]
        sample = {
            "source": source,
            "event": info["points"][0]["event"],
            "expected": "catalog.lookup",
        }
        response = peek(h, {**h.spec, "cases": [sample]})
        assert response.status_code == 403 and response.json()["code"] == "benchmark.egress_denied"
        assert peek(h, {**h.spec, "mode": "local", "cases": [sample]}).status_code == 200
    assert not h.sent


def point_for(h, row):
    with h.db.transaction() as s:
        event = s.get(Event, ("alpha", row.events[-1]))
        return {"sequence": event.sequence, "hash": event.hash}


@pytest.mark.parametrize(
    "setting",
    [
        {"runtime_model_enabled": False},
        {"model_name": "new-agent"},
        {"candidate_model": " "},
        {"candidate_model": None},
        {"candidate_model": "bad\nname"},
        {"mode": "demo"},
        {"candidate_input_price_per_million": 1000001},
    ],
)
def test_benchmark_configuration_is_deliberate(setting):
    with pytest.raises(ValueError):
        Settings(_env_file=None, **{"mode": "self-hosted", **REMOTE, **setting})


def test_model_bridges_use_independent_prices_and_never_load_credentials_on_api(database):
    with ExitStack() as stack:
        cfg = Settings(_env_file=None, mode="self-hosted", **REMOTE)
        runner = benchmark_executor(database, cfg, stack)
        assert runner.models["baseline"].prices == (1.0, 2.0) and runner.models[
            "candidate"
        ].prices == (2.0, 3.0)
        assert runner.models["baseline"].client != runner.models["candidate"].client
        assert not benchmark_executor(
            database, cfg.model_copy(update={"runtime_remote_benchmarks": False}), stack
        ).models
        assert not benchmark_executor(
            database, cfg.model_copy(update={"model_key": None, "managed_api": True}), stack
        ).models


@pytest.mark.parametrize("env", ["remote"], indirect=True)
def test_decision_scope_exposes_graph_without_projecting_later_tool_results(env):
    h = env
    first = h.source["scope"]
    assert set(first["tools"]) == {p["original"] for p in h.source["points"]}
    assert first["observations"] == []
    assert set(first) == {"tools", "observations", "fingerprint"}

    def collect(key, **changes):
        task = h.drain(h.submit(key=key, **changes))
        return (
            h.api.get("/v1/runtime/sessions/" + task.id + "/decisions", headers=h.auth)
            .raise_for_status()
            .json()
        )

    same = collect("same-graph", objective="Independent business input", max_steps=1)
    assert len(same["points"]) == 1 and same["scope"] == first
    assert same["points"][0]["observed"] == []
    ordered = collect("extra-observation", observations=["inventory.check"])
    assert ordered["scope"]["observations"] == ["inventory.check"]
    assert ordered["scope"]["fingerprint"] != first["fingerprint"]
    assert set(ordered["scope"]["tools"]) == set(first["tools"])
    # The coverage hint is never a trusted input or sent to either planner.
    plan = peek(h).raise_for_status().json()
    assert "scope" not in plan and first["fingerprint"] not in json.dumps(plan)
    assert peek(h, {**h.spec, "scope": first}).status_code == 422
    assert not h.sent and h.receipts() == 0
