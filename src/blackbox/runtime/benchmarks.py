"""Preview-bound paired next-tool predictions. Never issue a business tool call."""

from typing import Literal

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..audit import event_body, record
from ..db import check_capacity, tenant_for
from ..domain import Actor, Contract, Hash, Problem, Role, Slug, SnapshotEvent, digest, now_ms, uid
from ..identity import human
from ..schema import Event, ToolBenchmark
from .commands import Runtime, current
from .decision_scores import Comparison, Prediction
from .decisions import BenchmarkPreview, BenchmarkSubmit, Mode, approve_role, prepare

Status = Literal["queued", "running", "sending", "completed", "cancelled", "failed"]
ACTIVE = ("queued", "running", "sending")


class BenchmarkResults(Contract):
    predictions: list[Prediction]
    gate: Comparison | None


class BenchmarkSummary(Contract):
    id: Slug
    name: str
    submitter: str
    mode: Mode
    baseline: str
    candidate: str
    total: int
    completed: int
    status: Status
    passed: bool | None
    error: str | None
    created_at: int
    finished_at: int | None


class BenchmarkReport(BenchmarkSummary):
    preview: BenchmarkPreview
    predictions: list[Prediction]
    gate: Comparison | None
    recoveries: int
    event: SnapshotEvent
    report_hash: Hash | None


def checkpoint(row: ToolBenchmark) -> str:
    return digest(
        {
            k: getattr(row, k)
            for k in (
                "id",
                "tenant",
                "submitter",
                "credential",
                "request_key",
                "request_hash",
                "manifest",
                "status",
                "results",
                "lease",
                "lease_until",
                "recoveries",
                "error",
                "created_at",
                "finished_at",
            )
        }
    )


def emit(
    session: Session, row: ToolBenchmark, kind: str, actor: str = "runtime", **fields: object
) -> Event:
    if kind == "completed":
        fields["report_hash"] = report_hash(row)
    event = record(
        session,
        row.tenant,
        "runtime.benchmark_" + kind,
        actor,
        {
            "benchmark_id": row.id,
            "status": row.status,
            "preview_hash": row.manifest["preview_hash"],
            "dataset_hash": row.manifest["dataset_hash"],
            "completed": len(row.results["predictions"]),
            "checkpoint": checkpoint(row),
            **fields,
        },
    )
    row.event_sequence = event.sequence
    return event


def verify(session: Session, row: ToolBenchmark) -> Event:
    event = session.get(Event, (row.tenant, row.event_sequence))
    if (
        not event
        or not event.kind.startswith("runtime.benchmark_")
        or event.data.get("benchmark_id") != row.id
        or event.hash != digest(event_body(event))
        or event.data.get("checkpoint") != checkpoint(row)
    ):
        raise Problem("benchmark.integrity", "Benchmark state differs from its audit checkpoint")
    return event


def summary(row: ToolBenchmark) -> BenchmarkSummary:
    spec = row.manifest["spec"]
    gate = row.results["gate"]
    return BenchmarkSummary.model_validate(
        {
            "id": row.id,
            "name": spec["name"],
            "submitter": row.submitter,
            "mode": spec["mode"],
            "baseline": row.manifest["route"]["baseline"],
            "candidate": row.manifest["route"]["candidate"],
            "total": 2 * len(spec["cases"]),
            "completed": len(row.results["predictions"]),
            "status": row.status,
            "passed": gate["passed"] if gate else None,
            "error": row.error,
            "created_at": row.created_at,
            "finished_at": row.finished_at,
        }
    )


def report_hash(row: ToolBenchmark) -> str:
    # Bind the whole public result to the final event, without disclosing the
    # credential, idempotency key, worker lease or any other private DB fields.
    return digest(
        [
            "tool-report-v1",
            row.tenant,
            {
                **summary(row).model_dump(),
                "preview": row.manifest,
                **row.results,
                "recoveries": row.recoveries,
            },
        ]
    )


def report(session: Session, row: ToolBenchmark) -> BenchmarkReport:
    event = verify(session, row)
    stamp = event.data.get("report_hash")
    if stamp is not None and (row.status != "completed" or stamp != report_hash(row)):
        raise Problem("benchmark.integrity", "The public report differs from its final commitment")
    return BenchmarkReport(
        **summary(row).model_dump(),
        preview=BenchmarkPreview.model_validate(row.manifest),
        **BenchmarkResults.model_validate(row.results).model_dump(),
        recoveries=row.recoveries,
        event=SnapshotEvent(sequence=event.sequence, hash=event.hash),
        report_hash=stamp,
    )


def lookup(session: Session, actor: Actor, job: str, *, lock: bool = False) -> ToolBenchmark:
    human(actor)
    query = select(ToolBenchmark).where(
        ToolBenchmark.tenant == actor.tenant, ToolBenchmark.id == job
    )
    row = session.scalar(query.with_for_update() if lock else query)
    if not row:
        raise Problem("benchmark.not_found", "Tool comparison not found", 404)
    return row


def enqueue(
    runtime: Runtime, actor: Actor, body: BenchmarkSubmit, key: str
) -> tuple[BenchmarkReport, bool]:
    required = approve_role(actor, body.spec.mode)
    signed = digest(body.model_dump())
    with runtime.db.transaction(tenant=actor.tenant, write=True) as session:
        workspace = tenant_for(session, actor.tenant, lock=True)
        current(session, actor, required, runtime.settings)
        prior = session.scalar(
            select(ToolBenchmark).where(
                ToolBenchmark.tenant == actor.tenant,
                ToolBenchmark.submitter == actor.subject,
                ToolBenchmark.request_key == key,
            )
        )
        if prior:
            if prior.request_hash != signed:
                raise Problem("key_conflict", "Benchmark key reused with different inputs")
            return report(session, prior), False
        if workspace.policy["suspended"]:
            raise Problem("runtime.suspended", "Workspace execution is paused")
        check_capacity(session, actor.tenant, runtime.settings.max_active_runs)
        preview, _ = prepare(session, runtime.settings, actor, body.spec)
        if preview.preview_hash != body.preview_hash:
            raise Problem("benchmark.stale", "The decision environment changed. Preview again.")
        row = ToolBenchmark(
            id=uid("bench"),
            tenant=actor.tenant,
            submitter=actor.subject,
            credential=actor.credential,
            request_key=key,
            request_hash=signed,
            manifest=preview.model_dump(mode="json"),
            results={"predictions": [], "gate": None},
            status="queued",
            created_at=now_ms(),
            lease=None,
            lease_until=0,
            finished_at=None,
            error=None,
            recoveries=0,
        )
        emit(
            session,
            row,
            "created",
            actor.subject,
            allow_remote=body.allow_remote,
            model_requests=preview.model_requests,
            route=preview.route.fingerprint,
        )
        session.add(row)
        session.flush()
        return report(session, row), True


def finish(row: ToolBenchmark, status: Status, error: str | None = None) -> None:
    row.status = status
    row.error = error
    row.lease = None
    row.lease_until = 0
    row.finished_at = now_ms()


def cancel(runtime: Runtime, actor: Actor, job: str) -> BenchmarkReport:
    human(actor)
    actor.require(Role.OPERATOR)
    with runtime.db.transaction(tenant=actor.tenant, write=True) as session:
        tenant_for(session, actor.tenant, lock=True)
        row = lookup(session, actor, job, lock=True)
        current(
            session,
            actor,
            Role.ADMIN
            if actor.subject != row.submitter or row.manifest["spec"]["mode"] == "remote"
            else Role.OPERATOR,
            runtime.settings,
        )
        verify(session, row)
        if row.status in ACTIVE:
            in_flight = row.status == "sending"
            finish(row, "cancelled")
            emit(session, row, "cancelled", actor.subject, remote_in_flight=in_flight)
        return report(session, row)
