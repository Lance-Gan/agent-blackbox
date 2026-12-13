from io import BytesIO
from urllib.error import HTTPError, URLError
from urllib.request import Request

import pytest
from blackbox_sdk import Blackbox, BlackboxError


@pytest.mark.parametrize(
    "base",
    [
        "http://bad.example",
        "https://token@example.org",
        "file:///tmp/example",
        "https://example.com/api",
    ],
)
def test_sdk_restricts_targets(base):
    with pytest.raises(ValueError):
        Blackbox(base, token="test")


@pytest.mark.parametrize("amount", [0, -1, True, 0.001, "100", 2_000_000_000])
def test_sdk_amount_and_key_validation(amount):
    client = Blackbox(demo=True)
    with pytest.raises(ValueError):
        client.refund("ORD", amount, key="unit")
    with pytest.raises(ValueError):
        client.refund("ORD", 120, key="line\nbreak")
    with pytest.raises(ValueError):
        client.get_run("../other")


def test_sdk_errors(monkeypatch):
    with pytest.raises(ValueError):
        Blackbox()
    with pytest.raises(ValueError):
        Blackbox(token="token", demo=True)
    client = Blackbox(token="secret")

    def fail(req: Request, timeout):
        assert req.get_header("Authorization") == "Bearer secret"
        raise HTTPError(
            req.full_url,
            409,
            "Conflict",
            {"X-Request-Id": "ident"},
            BytesIO(b'{"code":"key_conflict","message":"conflict"}'),
        )

    monkeypatch.setattr(client._client, "open", fail)
    with pytest.raises(BlackboxError) as err:
        client.lookup("a", key="k")
    assert (
        err.value.code == "key_conflict"
        and err.value.request_id == "ident"
        and err.value.status == 409
    )

    def disconnected(*args, **kwargs):
        raise URLError("offline")

    monkeypatch.setattr(client._client, "open", disconnected)
    with pytest.raises(BlackboxError, match="original key"):
        client.evidence("a")


def test_history_freezes_a_sparse_run_and_rejects_truncated_pages(monkeypatch):
    client = Blackbox(demo=True)
    items = [{"run_id": "run_a", "sequence": i * 3} for i in range(1, 406)]

    def batch(run_id, after, limit, through=None, descending=False):
        assert run_id == "run_a"
        if descending:
            assert limit == 1
            latest = items[-1]
            items.append({"run_id": "run_a", "sequence": latest["sequence"] + 3})
            return [latest]
        return [item for item in items if after < item["sequence"] <= through][:limit]

    monkeypatch.setattr(client, "events", batch)
    assert list(client.history("run_a", after=0)) == items[:-1]
    monkeypatch.setattr(
        client, "events", lambda *args, **kwargs: [items[-1]] if kwargs.get("descending") else []
    )
    with pytest.raises(BlackboxError) as error:
        list(client.history("run_a"))
    assert error.value.code == "truncated_events"


def test_paired_experiment_pins_only_identity_and_waits_for_a_final_score(monkeypatch):
    client = Blackbox(demo=True)
    saved = []

    def send(*args):
        saved.append(args)
        if len(saved) < 3:
            return {"id": "trial_1", "gate": None}
        return {"id": "trial_1", "gate": {"passed": False}, "report_hash": "4" * 64}

    monkeypatch.setattr(client, "_request", send)
    with pytest.raises(ValueError):
        client.start_experiment({"cases": []}, key="x")
    with pytest.raises(ValueError):
        client.start_experiment({"cases": [{"source": "ses", "event": None}]}, key="x")
    with pytest.raises(ValueError):
        client.wait_experiment("trial", interval=float("nan"))
    with pytest.raises(ValueError):
        client.cancel_experiment("../experiment")
    point = {"sequence": 7, "hash": "7" * 64}
    case = {"source": "ses_1", "event": {**point, "data": {"discard": "me"}}}
    item = client.start_experiment({"cases": [case]}, key="pinned")
    assert saved[0] == (
        "/runtime/experiments",
        "POST",
        {"cases": [{"source": "ses_1", "event": point}]},
        "pinned",
    )
    assert not client.wait_experiment(item["id"], interval=0.001)["gate"]["passed"]
    assert len(saved) == 3
    client.cancel_experiment(item["id"])
    assert saved[-1] == ("/runtime/experiments/trial_1/cancel", "POST")


def test_preview_hash_checked_before_io_and_never_reused(monkeypatch):
    client = Blackbox(demo=True)
    seen = []

    def receive(req, timeout):
        seen.append((req.full_url, req.get_header("X-blackbox-preview"), req.data))
        return BytesIO(b"{}")

    monkeypatch.setattr(client._client, "open", receive)
    for value in ("invalid", "a" * 64 + "\n", ""):
        with pytest.raises(ValueError):
            client.start_session({}, key="test", preview_hash=value)
    assert not seen
    client.preview_session({})
    client.start_session({}, key="test", preview_hash="a" * 64)
    client.start_session({}, key="test2")
    client.reconcile_session("ses_42")
    assert seen == [
        (client.base_url + "/v1/runtime/sessions/preview", None, b"{}"),
        (client.base_url + "/v1/runtime/sessions", "a" * 64, b"{}"),
        (client.base_url + "/v1/runtime/sessions", None, b"{}"),
        (client.base_url + "/v1/runtime/sessions/ses_42/reconcile", None, None),
    ]


def test_benchmark_clients_do_not_infer_egress_consent_or_transmit_nested_evidence(monkeypatch):
    client = Blackbox(demo=True)
    sent = []

    def call(*args):
        sent.append(args)
        return {"id": "bench_1", "status": "sending" if len(sent) < 4 else "completed"}

    monkeypatch.setattr(client, "_request", call)
    point = {"sequence": 3, "hash": "1" * 64}
    case = {
        "source": "ses_1",
        "event": {**point, "data": {"discard": True}},
        "expected": "catalog.lookup",
    }
    spec = {"name": "trial", "cases": [case], "mode": "remote"}
    options = {"key": "pinned", "preview_hash": "a" * 64}
    with pytest.raises(ValueError):
        client.start_benchmark(spec, **options)
    with pytest.raises(ValueError):
        client.start_benchmark(spec, preview_hash="", key="a", allow_remote=True)
    with pytest.raises(ValueError):
        client.start_benchmark(spec, **options, allow_remote=1)
    with pytest.raises(ValueError):
        client.preview_benchmark({"cases": []})
    with pytest.raises(ValueError):
        client.session_decisions("../other")
    with pytest.raises(ValueError):
        client.wait_benchmark("bench_1", timeout=float("nan"))
    assert not sent
    client.preview_benchmark(spec)
    job = client.start_benchmark(spec, **options, allow_remote=True)
    assert sent[0][2]["cases"][0]["event"] == point and sent[1][2]["spec"] == sent[0][2]
    assert sent[1][2]["allow_remote"] is True and sent[1][-1] == "pinned"
    assert client.wait_benchmark(job["id"], interval=0.001)["status"] == "completed"
    client.cancel_benchmark(job["id"])
    assert sent[-1] == ("/runtime/benchmarks/bench_1/cancel", "POST")


def test_audit_pin_requires_a_positive_server_match(monkeypatch):
    client = Blackbox(demo=True)
    point = {"sequence": 1, "hash": "5" * 64}
    for result in [
        {"valid": True},
        {"valid": True, "matched_event": dict(point, sequence=True)},
        {"valid": True, "matched_event": dict(point, hash="3" * 64)},
    ]:
        monkeypatch.setattr(client, "_request", lambda path, result=result: result)
        with pytest.raises(BlackboxError) as err:
            client.verify_audit(event=point)
        assert err.value.code == "audit.event_unverified"
        assert client.verify_audit() == result


def test_benchmark_accepts_full_graph_but_no_larger_batch_or_mismatched_consent(monkeypatch):
    client = Blackbox(demo=True)
    sent = []
    monkeypatch.setattr(client, "_request", lambda *args: sent.append(args) or {})
    cases = [
        {
            "source": "ses_1",
            "expected": "catalog.lookup",
            "event": {"sequence": i, "hash": f"{i:064x}"},
        }
        for i in range(1, 18)
    ]
    with pytest.raises(ValueError):
        client.preview_benchmark({"cases": cases})
    with pytest.raises(ValueError):
        client.benchmark_release_pin("bench_1", min_cases=17)
    spec = {"name": "sixteen", "mode": "remote", "cases": cases[:16]}
    with pytest.raises(ValueError):
        client.start_benchmark(spec, key="test", preview_hash="c" * 64)
    assert not sent
    client.preview_benchmark(spec)
    client.benchmark_release_pin("bench_1", min_cases=16)
    assert sent[0][2]["cases"] == cases[:16] and sent[1][2]["min_cases"] == 16
