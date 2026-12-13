"""Reports are untrusted inputs. Even a correctly rehashed forgery must fail offline."""

import json
import sys
from copy import deepcopy

import pytest
from blackbox_sdk import AuditIntegrityError, verify_experiment, verify_signed_experiment
from blackbox_sdk.audit import MAX_RECORD
from blackbox_sdk.cli import main
from experiment_evidence import archive_for
from test_audit_export import attested as attested
from test_audit_export import sign_head
from test_experiments import drain, read, start
from test_experiments import env as env

from blackbox.domain import canonical, digest


def completed(h, body=None):
    trial = start(h, body).raise_for_status().json()
    drain(h)
    return read(h, trial["id"])


def rehash(report):
    body = {k: v for k, v in report.items() if k != "report_hash"}
    return canonical({**body, "report_hash": digest(body)})


def test_rehashed_claims_do_not_replace_committed_evidence(env, tmp_path):
    report = completed(env)
    source, history, head = archive_for(env, report, tmp_path)
    claims = [
        ("gate.passed", False, "gate_mismatch"),
        ("gate.candidate.total_units", 0, "gate_mismatch"),
        ("gate.candidate.p95_elapsed_ms", 987654321, "gate_mismatch"),
        ("gate.improvements", True, "gate_mismatch"),
        ("results.0.candidate.spent", 0, "score_mismatch"),
        ("results.0.candidate.elapsed_ms", -1, "score_mismatch"),
        ("results.0.candidate.event.hash", "0" * 64, "score_mismatch"),
        ("results.0.baseline.recoveries", 15, "score_mismatch"),
        ("results.1.candidate.proposed", [], "score_mismatch"),
        ("results.1.baseline.forbidden", [], "score_mismatch"),
        ("results.1.baseline.issues", [], "score_mismatch"),
        ("results.1.candidate.reason", None, "score_mismatch"),
        ("results.1.change", "regression", "score_mismatch"),
        ("results.0.baseline.id", report["results"][0]["candidate"]["id"], "repeated_child"),
        ("spec.min_pass_bps", 1, "manifest_mismatch"),
        ("spec.name", "另一套标准", "manifest_mismatch"),
        ("spec.cases.0.revision", 8, "branch_mismatch"),
        ("spec.cases.0.event.hash", "f" * 64, "source_mismatch"),
        ("spec.cases.1.available", 2, "observation_mismatch"),
        ("name", "另一套标准", "summary_mismatch"),
        ("submitter", "other", "summary_mismatch"),
        ("total", 99, "summary_mismatch"),
        ("event.sequence", 10000000, "summary_mismatch"),
        ("extra", {"valid": True}, "summary_mismatch"),
    ]
    for path, value, expected in claims:
        altered = deepcopy(report)
        target = altered
        *parts, key = path.split(".")
        for part in parts:
            target = target[int(part)] if part.isdigit() else target[part]
        target[key] = value
        source.write_text(rehash(altered))
        with pytest.raises(AuditIntegrityError, match=expected):
            verify_experiment(source, history, checkpoint=head)


def test_requires_the_exact_head_and_rejects_supplied_alternate_identity(env, tmp_path):
    trial = start(env).json()
    path, history, head = archive_for(env, trial, tmp_path)
    with pytest.raises(AuditIntegrityError, match="incomplete"):
        verify_experiment(path, history, checkpoint=head)
    old_head = tmp_path / "before.json"
    head.rename(old_head)
    drain(env)
    report = read(env, trial["id"])
    archive_for(env, report, tmp_path)
    for extra, error in [
        ({"experiment_id": "trial_" + "1" * 32}, "unexpected_experiment"),
        ({"dataset_hash": "0" * 64}, "unexpected_dataset"),
    ]:
        with pytest.raises(AuditIntegrityError, match=error):
            verify_experiment(path, history, checkpoint=head, **extra)
    with pytest.raises(AuditIntegrityError, match="experiment_needs_exact_head"):
        verify_experiment(path, history, checkpoint=old_head)
    rows = history.read_text().splitlines()
    unrelated = json.loads(rows[1])
    unrelated["actor"] = "changed"
    rows[1] = canonical(unrelated)
    history.write_text("\n".join(rows) + "\n")
    with pytest.raises(AuditIntegrityError, match="event_hash_mismatch"):
        verify_experiment(path, history, checkpoint=head)


def test_signed_report_requires_scoped_signature_and_returns_an_unmet_gate(env, attested, tmp_path):
    _, policy = attested
    report = completed(env, {**env.spec, "max_candidate_units": 12})
    source, history, head = archive_for(env, report, tmp_path)
    policy["tenant"] = "alpha"
    with pytest.raises(AuditIntegrityError, match="signature_not_trusted"):
        verify_signed_experiment(source, history, **policy)
    sign_head(tmp_path)
    proof = verify_signed_experiment(source, history, **policy)
    assert proof["valid"] and not proof["passed"] and proof["archive"]["signature_verified"]
    assert proof["archive"]["hash"] == json.loads(head.read_text())["hash"]
    assert proof["gate"]["reasons"] == ["total_units"]
    policy["revocations"] = tmp_path / "ephemeral.pub"
    with pytest.raises(AuditIntegrityError, match="signature_not_trusted"):
        verify_signed_experiment(source, history, **policy)


def test_fail_closed_invalid_files_and_exit_codes(env, tmp_path, monkeypatch, capsys):
    report = completed(env)
    source, history, head = archive_for(env, report, tmp_path)
    monkeypatch.delenv("BB_TOKEN", raising=False)
    monkeypatch.setenv("BB_URL", "invalid")
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "blackbox",
            "experiment-check",
            str(source),
            str(history),
            "--checkpoint",
            str(head),
            "--id",
            report["id"],
            "--dataset-hash",
            report["dataset_hash"],
        ],
    )
    assert main() == 0
    assert json.loads(capsys.readouterr().out)["gate"] == report["gate"]
    for raw in [
        "{}",
        "{",
        '{"gate":{},"gate":{}}',
        "null",
        "[" * 2000,
        "x" * (MAX_RECORD + 1),
        rehash({**report, "results": [{"baseline": True}, {}]}),
        rehash({**report, "spec": {"cases": None}}),
        rehash({**report, "spec": {"cases": [{"source": env.original.id, "event": []}, {}]}}),
        rehash({**report, "id": 7}),
        canonical({**report, "gate": {"passed": False}}),
    ]:
        source.write_text(raw)
        assert main() == 2
        failure = json.loads(capsys.readouterr().out)
        assert not failure["valid"] and "gate" not in failure
