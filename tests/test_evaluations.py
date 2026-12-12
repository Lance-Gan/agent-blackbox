import pytest
from sqlalchemy import func, select

from blackbox.domain import Actor, Problem, Role
from blackbox.evaluations import Experiment, Lab, cancel, examples, lookup, queue, view
from blackbox.gates import Criteria, assess
from blackbox.ports import Transient
from blackbox.schema import Evaluation, LedgerEntry, Order


def test_paired_experiment_persists_every_case_and_is_isolated(platform):
    p = platform
    source = Experiment()
    job, created = queue(p.db, p.settings, p.operator, "exp", source)
    assert created
    duplicate, created = queue(p.db, p.settings, p.operator, "exp", source)
    assert not created and duplicate.id == job.id
    with pytest.raises(Problem, match="already running"):
        queue(p.db, p.settings, p.operator, "another", source)
    with pytest.raises(Problem, match="another request"):
        queue(p.db, p.settings, p.operator, "exp", Experiment(cases=examples()[:2]))
    worker = Lab(p.db, p.settings)
    assert worker.tick()
    crashed = worker.claim()
    assert crashed.cursor == 1 and crashed.lease
    with p.db.transaction(write=True) as session:
        session.get(Evaluation, job.id).lease_until = 0
    restarted = Lab(p.db, p.settings)
    for _ in range(2 * len(examples()) - 1):
        assert restarted.tick()
    assert not restarted.tick()
    with p.db.transaction() as session:
        result = lookup(session, "alpha", job.id)
        assert result.status == "completed" and result.recoveries == 1
        assert result.cursor == len(examples()) * 2
        assert result.summary["baseline"]["violations"] >= 1
        assert result.summary["candidate"]["passed"] > result.summary["baseline"]["passed"]
        assert result.summary["candidate"]["cost_usd"] == 0
        assert result.summary["candidate"]["model_calls"] == len(examples()) - 2
        for baseline, candidate in zip(
            result.results["baseline"], result.results["candidate"], strict=True
        ):
            assert (
                baseline["title"] == candidate["title"]
                and baseline["expected"] == candidate["expected"]
            )
        assert session.scalar(select(func.count()).select_from(LedgerEntry)) == 0
        assert session.scalar(select(func.sum(Order.refunded_cents))) == 0
        assert "results" not in view(result, detail=False)
        with pytest.raises(Problem, match="not found"):
            lookup(session, "beta", job.id)


def test_cancel_model_experiment_and_agent_restrictions(platform):
    p = platform
    agent = Actor(tenant="alpha", subject="robot", role=Role.OPERATOR, agent="refund-assistant")
    with pytest.raises(Problem, match="user credential"):
        queue(p.db, p.settings, agent, "exp", Experiment())
    with pytest.raises(Problem, match="not configured"):
        queue(p.db, p.settings, p.admin, "exp", Experiment(candidate="candidate"))
    job, _ = queue(p.db, p.settings, p.operator, "exp", Experiment(cases=examples()[:2]))
    with p.db.transaction(write=True) as session:
        assert cancel(session, p.admin, job.id).status == "cancelled"
    assert not Lab(p.db, p.settings).tick()


def test_comparison_records_cost_unknown_on_provider_errors(platform):
    class Missing:
        def plan(self, intent, snapshot):
            raise Transient("offline")

    p = platform
    settings = p.settings.model_copy(
        update={
            "integration_tenant": "alpha",
            "model_url": "https://provider.example",
            "model_name": "real-v1",
            "candidate_model": "real-v2",
        }
    )
    experiment = Experiment(baseline="primary", candidate="candidate", cases=examples()[:1])
    with pytest.raises(Problem, match="Role"):
        queue(p.db, settings, p.operator, "exp", experiment)
    job, _ = queue(p.db, settings, p.admin, "exp", experiment)
    lab = Lab(p.db, settings, {"primary": Missing(), "candidate": Missing()})
    assert lab.tick() and lab.tick()
    with p.db.transaction() as session:
        summary = lookup(session, "alpha", job.id).summary
        assert summary["baseline"]["provider_errors"] == 1
        assert summary["baseline"]["cost_usd"] is None
        assert summary["candidate"]["success_rate"] == 0
        gate = assess(session, "alpha", job.id, Criteria(min_success_rate=0, max_cost_usd=999))
        assert not gate.passed
        assert {c.metric: c.actual for c in gate.checks if not c.passed} == {
            "provider_errors": 2,
            "cost_usd": None,
        }


def test_custom_dataset_redaction_and_changed_model_guard(platform):
    p = platform
    sample = examples()[0]
    sample = sample.model_copy(
        update={"intent": sample.intent.model_copy(update={"reason": "user@example.com"})}
    )
    job, _ = queue(p.db, p.settings, p.operator, "exp", Experiment(cases=[sample]))
    assert job.dataset["cases"][0]["intent"]["reason"] == "[email]"
    with p.db.transaction(write=True) as session:
        session.get(Evaluation, job.id).model_config_hash = "changed"
    assert not Lab(p.db, p.settings).tick()
    with p.db.transaction() as session:
        assert lookup(session, "alpha", job.id).error == "model.changed"
