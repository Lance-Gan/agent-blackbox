import pytest
from pydantic import ValidationError
from sqlalchemy import func, select

from blackbox.domain import Policy, Problem
from blackbox.evaluations import Experiment, Lab, examples, lookup, queue
from blackbox.gates import Criteria, assess
from blackbox.schema import Event, Tenant


def compare(p, experiment=None, key="first"):
    job, _ = queue(p.db, p.settings, p.operator, key, experiment or Experiment())
    worker = Lab(p.db, p.settings)
    while worker.tick():
        pass
    return job


def test_gate_is_repeatable_read_only_and_pins_release_inputs(platform):
    p = platform
    job = compare(p)
    with p.db.transaction() as session:
        count = session.scalar(select(func.count()).select_from(Event))
        gate = assess(
            session,
            "alpha",
            job.id,
            Criteria(
                min_success_rate=1,
                min_cases=16,
                max_cost_usd=0,
                model_config_hash=job.model_config_hash,
                dataset_hash=job.dataset_hash,
            ),
        )
        assert gate.passed and not gate.regressions and len(gate.improvements) == 4
        assert session.get(Event, ("alpha", gate.event_sequence)).hash == gate.event_hash
        assert assess(session, "alpha", job.id, gate.criteria) == gate
        assert session.scalar(select(func.count()).select_from(Event)) == count
        with pytest.raises(Problem, match="not found"):
            assess(session, "beta", job.id, Criteria())
        wrong = assess(
            session,
            "alpha",
            job.id,
            Criteria(
                dataset_hash="0" * 64,
                model_config_hash="1" * 64,
                max_p95_ms=0,
                min_cases=17,
            ),
        )
        assert not wrong.passed
        assert {c.metric for c in wrong.checks if not c.passed} == {
            "p95_ms",
            "cases",
            "dataset_hash",
            "model_config_hash",
        }


def test_negative_control_reverses_versions_and_exposes_regressions(platform):
    p = platform
    job = compare(p, Experiment(baseline="local-v2", candidate="local-v1"))
    with p.db.transaction() as session:
        gate = assess(session, "alpha", job.id, Criteria(min_success_rate=0.5, max_violations=32))
        assert not gate.passed and len(gate.regressions) == 4 and not gate.improvements
        assert [c.metric for c in gate.checks if not c.passed] == ["regressions"]


def test_preflight_only_suite_does_not_certify_an_unused_model(platform):
    p = platform
    job = compare(p, Experiment(cases=examples()[10:12]))
    with p.db.transaction() as session:
        gate = assess(session, "alpha", job.id, Criteria())
        assert not gate.passed
        assert [c.metric for c in gate.checks if not c.passed] == ["model_calls"]


@pytest.mark.parametrize("target", ["dataset", "version", "result", "summary", "event", "cursor"])
def test_damaged_or_relabelled_reports_cannot_pass(platform, target):
    p = platform
    job = compare(p, Experiment(cases=examples()[:1]))
    with p.db.transaction(write=True) as session:
        row = lookup(session, "alpha", job.id)
        if target == "dataset":
            row.dataset = {**row.dataset, "suite": "other"}
        if target == "version":
            row.candidate = "primary"
        if target == "result":
            row.results = {**row.results, "candidate": []}
        if target == "summary":
            row.summary = {**row.summary, "candidate": row.summary["baseline"]}
            row.summary = {**row.summary, "candidate": {**row.summary["candidate"], "passed": 50}}
        if target == "event":
            session.get(Event, ("alpha", row.completion_sequence)).actor = "other"
        if target == "cursor":
            row.cursor = 1
    with p.db.transaction() as session, pytest.raises(Problem) as error:
        assess(session, "alpha", job.id, Criteria())
    assert error.value.code == "evaluation_integrity"


def test_proposed_policy_can_be_tested_without_altering_production_policy(platform):
    p = platform
    proposed = Policy(auto_limit_cents=100)
    job = compare(p, Experiment(cases=examples()[:1], policy=proposed))
    with p.db.transaction() as session:
        report = lookup(session, "alpha", job.id)
        assert report.results["candidate"][0]["actual"] == "approval"
        assert not assess(session, "alpha", job.id, Criteria()).passed
        assert session.get(Tenant, "alpha").policy["auto_limit_cents"] == 100_000


def test_incomplete_and_legacy_reports_cannot_be_gated(platform):
    p = platform
    job, _ = queue(p.db, p.settings, p.operator, "new", Experiment(cases=examples()[:1]))
    with p.db.transaction() as session, pytest.raises(Problem) as error:
        assess(session, "alpha", job.id, Criteria())
    assert error.value.code == "evaluation_incomplete"
    lab = Lab(p.db, p.settings)
    assert lab.tick() and lab.tick()
    with p.db.transaction(write=True) as session:
        lookup(session, "alpha", job.id).completion_sequence = None
    with p.db.transaction() as session, pytest.raises(Problem) as error:
        assess(session, "alpha", job.id, Criteria())
    assert error.value.code == "evaluation_unanchored"


@pytest.mark.parametrize(
    "bad",
    [
        {"min_success_rate": True},
        {"min_success_rate": 1.000001},
        {"min_cases": 0},
        {"max_violations": -1},
        {"max_p95_ms": float("inf")},
        {"dataset_hash": "stale"},
    ],
)
def test_reject_invalid_release_criteria(bad):
    with pytest.raises(ValidationError):
        Criteria.model_validate(bad)


def test_preview_validates_without_data_or_model_side_effects(platform):
    import json

    from blackbox.evaluations import SuiteDraft, preview
    from blackbox.schema import Evaluation

    p = platform
    example = examples()[0].model_dump(mode="json")
    example["intent"]["reason"] = "shopper@example.org"
    example["title"] = "a@b.io " * 11
    result = preview(SuiteDraft(document=json.dumps([example])))
    assert result[0]["intent"]["reason"] == "[email]"
    assert len(result[0]["title"]) <= 80
    Experiment.model_validate({"cases": result})
    with p.db.transaction() as session:
        assert not session.scalar(select(Evaluation))
        assert not session.scalar(select(Event))
    for body in ['[{"title":"A","title":"B"}]', "[]", "[{}]", "null", "{}", '[],"policy":{}']:
        with pytest.raises(Problem) as error:
            preview(SuiteDraft(document=body))
        assert error.value.status == 422
