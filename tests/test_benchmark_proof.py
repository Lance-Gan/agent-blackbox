"""Recompute ordinary and remote decisions against independent audit evidence."""

import json
import sys
from copy import deepcopy

import pytest
from blackbox_sdk import AuditIntegrityError, verify_benchmark, verify_signed_benchmark
from blackbox_sdk.audit import MAX_RECORD
from blackbox_sdk.cli import main
from experiment_evidence import archive_for
from test_audit_export import attested as attested
from test_audit_export import sign_head
from test_tool_benchmarks import drain, get, job
from test_tool_benchmarks import env as env

from blackbox.domain import canonical, digest


def complete(h):
    task = job(h)
    assert task["report_hash"] is None
    drain(h)
    return get(h, task["id"])


def rehash(report):
    body = {k: v for k, v in report.items() if k not in ("event", "report_hash")}
    return canonical({**report, "report_hash": digest(["tool-report-v1", "alpha", body])})


def test_rejects_rehashed_reports_against_the_committed_public_result(env, tmp_path):
    report = complete(env)
    source, archive, head = archive_for(env, report, tmp_path)
    assert rehash(report) == canonical(report)
    proof = verify_benchmark(
        source,
        archive,
        checkpoint=head,
        benchmark_id=report["id"],
        dataset_hash=report["preview"]["dataset_hash"],
    )
    assert proof["passed"] and proof["predictions"] == 8
    assert proof["report_hash"] == report["report_hash"]
    assert proof["gate"] == report["gate"]
    claims = [
        ("event.hash", "0" * 64),
        ("event.sequence", 1),
        ("passed", False),
        ("name", "Substituted"),
        ("submitter", "other"),
        ("created_at", 0),
        ("finished_at", None),
        ("recoveries", 10),
        ("extra", True),
        ("gate.passed", False),
        ("gate.regressions", True),
        ("gate.baseline.pass_bps", 10000),
        ("gate.candidate.p95_ms", 9999),
        ("gate.candidate.estimated_cost_usd", 10),
        ("predictions.3.elapsed_ms", False),
        ("predictions.2.passed", True),
        ("predictions.2.choice", "inventory.check"),
        ("predictions.0.sample", True),
        ("predictions.2.input_tokens", 999),
        ("preview.spec.cases.1.expected", "delivery.quote"),
        ("preview.spec.min_pass_bps", 1),
        ("preview.samples.1.original", "delivery.quote"),
        ("preview.samples.1.observed", []),
        ("preview.samples.0.source_fingerprint", "0" * 64),
        ("preview.samples.1.options.0.blocked", "blocked"),
        ("preview.samples.1.options.0.units", 999),
        ("preview.samples.2.event.sequence", 1),
        ("preview.route.candidate", "unreviewed"),
        ("preview.requests.1.input", report["preview"]["requests"][2]["input"]),
        ("preview.requests.0.store", True),
        ("preview.model_requests", 99),
    ]
    for path, change in claims:
        updated = deepcopy(report)
        target = updated
        *trail, last = path.split(".")
        for part in trail:
            target = target[int(part) if part.isdigit() else part]
        assert target.get(last) != change or type(target.get(last)) is not type(change), path
        target[last] = change
        source.write_text(rehash(updated))
        with pytest.raises(AuditIntegrityError):
            verify_benchmark(source, archive, checkpoint=head)


def test_later_events_do_not_change_the_source_prefix_or_replace_the_exact_head(env, tmp_path):
    report = complete(env)
    source, archive, head = archive_for(env, report, tmp_path)
    old = tmp_path / "old.json"
    head.rename(old)
    env.approve(env.task)
    assert env.drain(env.task).status == "succeeded"
    archive_for(env, report, tmp_path)
    assert verify_benchmark(source, archive, checkpoint=head)["valid"]
    for extra, reason in [
        ({"benchmark_id": "bench_" + "1" * 32}, "unexpected_benchmark"),
        ({"dataset_hash": "1" * 64}, "unexpected_dataset"),
    ]:
        with pytest.raises(AuditIntegrityError, match=reason):
            verify_benchmark(source, archive, checkpoint=head, **extra)
    with pytest.raises(AuditIntegrityError, match="needs_exact_head"):
        verify_benchmark(source, archive, checkpoint=old)
    events = archive.read_text().splitlines()
    selected = report["preview"]["samples"][1]["event"]["sequence"]
    changed = json.loads(events[selected])
    changed["data"]["proposal"]["tool"] = "delivery.quote"
    events[selected] = canonical(changed)
    archive.write_text("\n".join(events) + "\n")
    with pytest.raises(AuditIntegrityError, match="event_hash_mismatch"):
        verify_benchmark(source, archive, checkpoint=head)


@pytest.mark.parametrize("env", ["remote"], indirect=True)
def test_signed_cost_gate_survives_json_number_round_trip_and_honors_revocation(
    env, attested, tmp_path
):
    _, policy = attested
    env.spec.update(max_cost_microusd=1279, max_tokens=560)
    report = complete(env)
    source, archive, head = archive_for(env, report, tmp_path)

    # Browsers export rates like 2.0 as 2.
    def convert(value):
        x = float(value)
        return int(x) if x.is_integer() else x

    source.write_text(canonical(json.loads(source.read_text(), parse_float=convert)))
    policy["tenant"] = "alpha"
    with pytest.raises(AuditIntegrityError, match="signature_not_trusted"):
        verify_signed_benchmark(source, archive, **policy)
    sign_head(tmp_path)
    proof = verify_signed_benchmark(source, archive, **policy)
    assert proof["archive"]["signature_verified"] and not proof["passed"]
    assert proof["gate"]["reasons"] == ["cost_limit"]
    assert proof["gate"]["candidate"]["total_tokens"] == 560
    assert proof["gate"]["candidate"]["estimated_cost_usd"] == 0.00128
    policy["revocations"] = tmp_path / "ephemeral.pub"
    with pytest.raises(AuditIntegrityError, match="signature_not_trusted"):
        verify_signed_benchmark(source, archive, **policy)
    report["preview"]["route"]["rates"]["candidate"] = [1, 2]
    source.write_text(rehash(report))
    with pytest.raises(AuditIntegrityError):
        verify_benchmark(source, archive, checkpoint=head)


def test_incomplete_unsealed_or_invalid_reports_never_pass_cli(env, tmp_path, capsys, monkeypatch):
    submitted = job(env)
    source, archive, head = archive_for(env, submitted, tmp_path)

    def cli(code):
        monkeypatch.setattr(
            sys,
            "argv",
            ["blackbox", "benchmark-check", str(source), str(archive), "--checkpoint", str(head)],
        )
        assert main() == code
        return json.loads(capsys.readouterr().out)

    assert cli(2)["code"] == "benchmark_incomplete"
    drain(env)
    report = get(env, submitted["id"])
    archive_for(env, report, tmp_path)
    assert cli(0)["valid"]
    for raw in (
        canonical({**report, "report_hash": None}),
        "{}",
        "[]",
        "{",
        " " * (MAX_RECORD + 1),
        canonical(report).replace('"p95_ms":', '"p95_ms":1,"p95_ms":', 1),
    ):
        source.write_text(raw)
        assert not cli(2)["valid"]
