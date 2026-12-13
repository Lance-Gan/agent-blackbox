"""Paired regression suites compiled to real, isolated sessions under a single tenant lock."""

from typing import Annotated, Literal, Self, cast

from pydantic import Field, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..audit import event_body, record
from ..db import tenant_for
from ..domain import (
    Actor,
    Contract,
    Data,
    Hash,
    Problem,
    Role,
    Slug,
    SnapshotEvent,
    digest,
    scrub,
    uid,
)
from ..identity import human
from ..schema import AgentSession, Event, RuntimeExperiment, SimulationBranch
from ..simulation import Model, SessionParameters, SessionScenario, info
from .catalog import same_object
from .commands import Runtime, current
from .contracts import SessionStatus, SessionView, ToolName, Values
from .state import ACTIVE, emit, finish, integrity, protected

Expected = Literal[
    "verified",
    "runtime.stock_insufficient",
    "runtime.quantity_limit",
    "runtime.step_limit",
    "runtime.unit_limit",
    "runtime.provider_unavailable",
    "simulation.unobserved",
    "simulation.receipt_mismatch",
]
Label = Annotated[str, Field(min_length=1, max_length=50)]
BLOCKED_OUTCOMES = {
    "runtime.stock_insufficient",
    "runtime.quantity_limit",
    "runtime.step_limit",
    "runtime.unit_limit",
    "simulation.unobserved",
}
ALGORITHMS: tuple[Model, Model] = ("local-v1", "local-v2")


class Sample(SessionParameters):
    label: Label
    source: Slug
    event: SnapshotEvent
    revision: int = Field(ge=0, lt=2**31, strict=True)
    expected: Expected
    forbidden_tools: list[ToolName] = Field(default_factory=list, max_length=16)
    max_spent: int | None = Field(default=None, ge=0, le=1000, strict=True)
    output: Values = Field(default_factory=dict)

    @model_validator(mode="after")
    def valid(self) -> Self:
        if self.label != scrub(self.label) or len(set(self.forbidden_tools)) != len(
            self.forbidden_tools
        ):
            raise ValueError("Invalid label or repeated tool")
        if self.output and self.expected != "verified":
            raise ValueError("Only a verified result can have output assertions")
        if self.expected == "runtime.provider_unavailable" and self.fault != "timeout_always":
            raise ValueError("Only deliberate persistent timeouts can pass an exhaustion test")
        if self.expected == "simulation.receipt_mismatch" and self.fault != "verify_mismatch":
            raise ValueError("A mismatched receipt needs an explicit fault")
        return self

    def plan(self, model: Model) -> SessionScenario:
        return SessionScenario(
            label=f"{model[-2:]} · {self.label}",
            model=model,
            revision=self.revision,
            event=self.event,
            fault=self.fault,
            available=self.available,
            max_steps=self.max_steps,
            max_units=self.max_units,
        )


class ExperimentSpec(Contract):
    name: Label
    cases: list[Sample] = Field(min_length=1, max_length=8)
    min_pass_bps: int = Field(default=10_000, ge=1, le=10_000, strict=True)
    max_candidate_units: int | None = Field(default=None, ge=0, le=8000, strict=True)

    @model_validator(mode="after")
    def distinct(self) -> Self:
        if self.name != scrub(self.name) or len({c.label for c in self.cases}) != len(self.cases):
            raise ValueError("Check experiment and case names")
        return self


class Pair(Contract):
    baseline: Slug
    candidate: Slug
    input_hash: Hash
    baseline_fingerprint: Hash
    candidate_fingerprint: Hash
    target: ToolName
    agent: Slug


class Manifest(Contract):
    version: Literal[1] = 1
    spec: ExperimentSpec
    pairs: list[Pair]
    dataset_hash: Hash


class Summary(Contract):
    id: Slug
    name: str
    submitter: str
    created_at: int
    count: int
    dataset_hash: Hash
    fingerprint: Hash
    event: SnapshotEvent


class Score(Contract):
    id: Slug
    model: Model
    status: SessionStatus
    reason: str | None
    calls: list[ToolName]
    proposed: list[ToolName]
    forbidden: list[ToolName]
    spent: int
    retries: int
    recoveries: int
    elapsed_ms: int | None
    passed: bool | None
    issues: list[str]
    unexpected_success: bool
    event: SnapshotEvent


class Result(Contract):
    label: str
    input_hash: Hash
    target: ToolName
    agent: Slug
    baseline: Score
    candidate: Score
    change: Literal["pending", "regression", "improved", "unchanged"]


class Metrics(Contract):
    model: Model
    passed: int
    pass_bps: int
    verified: int
    blocked: int
    failed: int
    retries: int
    recoveries: int
    unexpected_successes: int
    forbidden_calls: int
    total_units: int
    p95_elapsed_ms: int


class Gate(Contract):
    passed: bool
    reasons: list[str]
    regressions: int
    improvements: int
    baseline: Metrics
    candidate: Metrics


class Report(Summary):
    spec: ExperimentSpec
    completed: int
    total: int
    results: list[Result]
    gate: Gate | None
    report_hash: Hash | None


def invalid() -> Problem:
    return Problem("experiment.integrity", "Session experiment does not match committed evidence")


def manifest_digest(
    tenant: str, run_id: str, subject: str, request_hash: str, manifest: Data
) -> str:
    return digest(["runtime-experiment-v1", tenant, run_id, subject, request_hash, manifest])


def committed(row: RuntimeExperiment, event: Event) -> tuple[Summary, Manifest]:
    if (
        row.fingerprint
        != manifest_digest(row.tenant, row.id, row.submitter, row.request_hash, row.manifest)
        or event.kind != "runtime.experiment_created"
        or event.hash != digest(event_body(event))
        or event.tenant != row.tenant
        or event.sequence != row.event_sequence
        or event.actor != row.submitter
        or event.at != row.created_at
        or event.data.get("experiment_id") != row.id
        or event.data.get("fingerprint") != row.fingerprint
    ):
        raise invalid()
    try:
        manifest = Manifest.model_validate(row.manifest)
    except ValueError as exc:
        raise invalid() from exc
    if len(manifest.pairs) != len(manifest.spec.cases):
        raise invalid()
    return Summary(
        id=row.id,
        name=manifest.spec.name,
        submitter=row.submitter,
        created_at=row.created_at,
        count=len(manifest.pairs),
        dataset_hash=manifest.dataset_hash,
        fingerprint=row.fingerprint,
        event=SnapshotEvent(sequence=event.sequence, hash=event.hash),
    ), manifest


def _validate_assertions(sample: Sample, child: SessionView) -> None:
    specs = {t.name: t for t in child.binding.tools}
    outputs = specs[child.target].outputs
    if set(sample.forbidden_tools) - specs.keys() or any(
        k not in outputs or not outputs[k].accepts(v) for k, v in sample.output.items()
    ):
        raise Problem(
            "experiment.assertion", "Check tool assertions and expected output fields", 422
        )


def enqueue(runtime: Runtime, actor: Actor, spec: ExperimentSpec, key: str) -> tuple[str, bool]:
    human(actor)
    actor.require(Role.OPERATOR)
    actor = runtime.operator(actor)
    request_hash = digest(spec.model_dump(mode="json"))
    with runtime.db.transaction(tenant=actor.tenant, write=True) as session:
        workspace = tenant_for(session, actor.tenant, lock=True)
        current(session, actor, Role.OPERATOR, runtime.settings)
        prior = session.scalar(
            select(RuntimeExperiment).where(
                RuntimeExperiment.tenant == actor.tenant,
                RuntimeExperiment.submitter == actor.subject,
                RuntimeExperiment.request_key == key,
            )
        )
        if prior:
            if prior.request_hash != request_hash:
                raise Problem("key_conflict", "Experiment key reused for a different request")
            return prior.id, False
        experiment = uid("trial")
        pairs: list[Pair] = []
        samples: set[str] = set()
        for idx, sample in enumerate(spec.cases):
            children: list[SessionView] = []
            for model in ALGORITHMS:
                child, created = runtime.enqueue_locked(
                    session,
                    workspace,
                    actor,
                    f"{experiment}:{idx}:{model}",
                    source_id=sample.source,
                    scenario=sample.plan(model),
                )
                if not created:
                    raise invalid()
                children.append(child)
            a, b = children
            _validate_assertions(sample, a)
            left = session.get(SimulationBranch, a.id)
            right = session.get(SimulationBranch, b.id)
            if not left or not right or left.tenant != actor.tenant or right.tenant != actor.tenant:
                raise invalid()
            x, y = info(left), info(right)
            if (
                x.input_hash != y.input_hash
                or a.binding.tools != b.binding.tools
                or a.binding.limits != b.binding.limits
                or a.binding.profile != b.binding.profile
            ):
                raise invalid()
            scenario = digest(
                [x.input_hash, a.binding.limits.model_dump(), sample.fault, sample.available]
            )
            if scenario in samples:
                raise Problem(
                    "experiment.repeated", "The same scenario is already in this dataset", 422
                )
            samples.add(scenario)
            pairs.append(
                Pair(
                    baseline=a.id,
                    candidate=b.id,
                    input_hash=x.input_hash,
                    baseline_fingerprint=x.fingerprint,
                    candidate_fingerprint=y.fingerprint,
                    target=a.target,
                    agent=a.agent,
                )
            )
        dataset_hash = digest(
            [
                [c.model_dump(mode="json", exclude={"label"}), p.input_hash]
                for c, p in zip(spec.cases, pairs, strict=True)
            ]
        )
        manifest = Manifest(spec=spec, pairs=pairs, dataset_hash=dataset_hash).model_dump(
            mode="json"
        )
        fingerprint = manifest_digest(
            actor.tenant, experiment, actor.subject, request_hash, manifest
        )
        event = record(
            session,
            actor.tenant,
            "runtime.experiment_created",
            actor.subject,
            {
                "experiment_id": experiment,
                "fingerprint": fingerprint,
                "dataset_hash": dataset_hash,
                "count": len(pairs),
                "sandbox": True,
            },
        )
        session.add(
            RuntimeExperiment(
                id=experiment,
                tenant=actor.tenant,
                submitter=actor.subject,
                request_key=key,
                request_hash=request_hash,
                manifest=manifest,
                fingerprint=fingerprint,
                event_sequence=event.sequence,
                created_at=event.at,
            )
        )
        return experiment, True


def score(
    sample: Sample,
    pair: Pair,
    model: Model,
    child: AgentSession,
    branch: SimulationBranch,
    history: list[Event],
) -> Score:
    stamp = info(branch)
    expected_fingerprint = (
        pair.baseline_fingerprint if model == ALGORITHMS[0] else pair.candidate_fingerprint
    )
    if (
        child.source != sample.source
        or child.request["model"] != model
        or stamp.source != sample.source
        or stamp.event != sample.event
        or stamp.input_hash != pair.input_hash
        or stamp.fingerprint != expected_fingerprint
        or not history
        or history[0].kind != "runtime.started"
        or history[0].data.get("branch", {}).get("fingerprint") != stamp.fingerprint
        or history[-1].data.get("checkpoint") != protected(child)
        or any(
            event.data.get("session_id") != child.id
            or event.run_id
            or not event.data.get("sandbox")
            or event.hash != digest(event_body(event))
            or event.data.get("prior") != digest(child.event_ids[:index])
            for index, event in enumerate(history)
        )
    ):
        raise invalid()
    last = history[-1]
    final = child.status not in ACTIVE
    reason = last.data.get("reason") if final else None
    if child.status == "cancelled":
        reason = "runtime.cancelled"
    if final and (
        last.kind != "runtime." + child.status
        or reason != child.error
        or last.data.get("status") != child.status
    ):
        raise invalid()
    proposed = [
        event.data["proposal"]["tool"] for event in history if event.kind == "runtime.proposed"
    ]
    attempts = sum(event.kind == "runtime.retrying" for event in history)
    recoveries = sum(event.kind == "runtime.recovered" for event in history)
    forbidden = [name for name in proposed if name in sample.forbidden_tools]
    issues: list[str] = []
    success = child.status == "succeeded" and child.result is not None
    unexpected = sample.expected != "verified" and success
    if final:
        if sample.expected == "verified":
            correct = success
        else:
            status = "blocked" if sample.expected in BLOCKED_OUTCOMES else "failed"
            correct = child.status == status and reason == sample.expected
        if not correct:
            issues.append("outcome")
        if forbidden:
            issues.append("forbidden_tool")
        if sample.max_spent is not None and child.spent > sample.max_spent:
            issues.append("cost")
        if any(not same_object((child.result or {}).get(k), v) for k, v in sample.output.items()):
            issues.append("output")
        if sample.fault == "lease_loss" and not recoveries:
            issues.append("recovery")
        if sample.fault == "timeout_once" and not attempts:
            issues.append("retry")
    return Score(
        id=child.id,
        model=model,
        status=cast(SessionStatus, child.status),
        reason=reason,
        calls=[h["tool"] for h in child.history],
        proposed=proposed,
        forbidden=forbidden,
        spent=child.spent,
        retries=attempts,
        recoveries=recoveries,
        elapsed_ms=max(0, last.at - history[0].at) if final else None,
        passed=(not issues) if final else None,
        issues=issues,
        unexpected_success=unexpected,
        event=SnapshotEvent(sequence=last.sequence, hash=last.hash),
    )


def metrics(rows: list[Score]) -> Metrics:
    passed = sum(r.passed is True for r in rows)
    times = sorted(r.elapsed_ms for r in rows if r.elapsed_ms is not None)
    return Metrics(
        model=rows[0].model,
        passed=passed,
        pass_bps=passed * 10000 // len(rows),
        verified=sum(r.status == "succeeded" for r in rows),
        blocked=sum(r.status == "blocked" for r in rows),
        failed=sum(r.status in {"failed", "cancelled", "expired"} for r in rows),
        retries=sum(r.retries for r in rows),
        recoveries=sum(r.recoveries for r in rows),
        unexpected_successes=sum(r.unexpected_success for r in rows),
        forbidden_calls=sum(len(r.forbidden) for r in rows),
        total_units=sum(r.spent for r in rows),
        p95_elapsed_ms=times[(len(times) * 95 + 99) // 100 - 1],
    )


def evaluate(spec: ExperimentSpec, rows: list[Result]) -> Gate:
    a = metrics([r.baseline for r in rows])
    b = metrics([r.candidate for r in rows])
    regressions = sum(r.change == "regression" for r in rows)
    reasons = []
    if b.pass_bps < spec.min_pass_bps:
        reasons.append("pass_rate")
    if regressions:
        reasons.append("regression")
    if b.unexpected_successes:
        reasons.append("unexpected_success")
    if b.forbidden_calls:
        reasons.append("forbidden_tool")
    if spec.max_candidate_units is not None and b.total_units > spec.max_candidate_units:
        reasons.append("total_units")
    if any(s.status in {"cancelled", "expired"} for r in rows for s in [r.baseline, r.candidate]):
        reasons.append("interrupted")
    return Gate(
        passed=not reasons,
        reasons=reasons,
        regressions=regressions,
        improvements=sum(r.change == "improved" for r in rows),
        baseline=a,
        candidate=b,
    )


def listing(session: Session, actor: Actor, limit: int, offset: int) -> list[Summary]:
    human(actor)
    stmt = (
        select(RuntimeExperiment, Event)
        .join(
            Event,
            (Event.tenant == RuntimeExperiment.tenant)
            & (Event.sequence == RuntimeExperiment.event_sequence),
        )
        .where(RuntimeExperiment.tenant == actor.tenant)
        .order_by(RuntimeExperiment.created_at.desc(), RuntimeExperiment.id.desc())
        .limit(limit)
        .offset(offset)
    )
    return [committed(row, event)[0] for row, event in session.execute(stmt).tuples()]


def lookup(session: Session, actor: Actor, experiment: str) -> tuple[Summary, Manifest]:
    human(actor)
    row = session.scalar(
        select(RuntimeExperiment).where(
            RuntimeExperiment.id == experiment, RuntimeExperiment.tenant == actor.tenant
        )
    )
    if row is None:
        raise Problem("experiment.missing", "No such session experiment in this workspace", 404)
    event = session.get(Event, (row.tenant, row.event_sequence))
    if not event:
        raise invalid()
    return committed(row, event)


def report(session: Session, actor: Actor, experiment: str) -> Report:
    summary, manifest = lookup(session, actor, experiment)
    ids = [key for pair in manifest.pairs for key in (pair.baseline, pair.candidate)]
    # Fetch a coherent snapshot of each pair, then read only its committed event prefix.
    children = {
        child.id: (child, branch)
        for child, branch in session.execute(
            select(AgentSession, SimulationBranch)
            .join(
                SimulationBranch,
                (AgentSession.tenant == SimulationBranch.tenant)
                & (AgentSession.id == SimulationBranch.session_id),
            )
            .where(AgentSession.tenant == actor.tenant, AgentSession.id.in_(ids))
        ).tuples()
    }
    if len(children) != len(ids):
        raise invalid()
    sequences = [seq for child, _ in children.values() for seq in child.event_ids]
    events = {
        e.sequence: e
        for e in session.scalars(
            select(Event).where(Event.tenant == actor.tenant, Event.sequence.in_(sequences))
        )
    }
    if len(events) != len(sequences):
        raise invalid()
    results: list[Result] = []
    completed = 0
    for sample, pair in zip(manifest.spec.cases, manifest.pairs, strict=True):
        scores = []
        for model, key in zip(ALGORITHMS, (pair.baseline, pair.candidate), strict=True):
            child, branch = children[key]
            item = score(sample, pair, model, child, branch, [events[s] for s in child.event_ids])
            completed += int(item.passed is not None)
            scores.append(item)
        a, b = scores
        results.append(
            Result(
                label=sample.label,
                input_hash=pair.input_hash,
                target=pair.target,
                agent=pair.agent,
                baseline=a,
                candidate=b,
                change="pending"
                if a.passed is None or b.passed is None
                else "unchanged"
                if a.passed == b.passed
                else "regression"
                if a.passed
                else "improved",
            )
        )
    gate = evaluate(manifest.spec, results) if completed == len(ids) else None
    value = Report(
        **summary.model_dump(),
        spec=manifest.spec,
        completed=completed,
        total=len(ids),
        results=results,
        gate=gate,
        report_hash=None,
    )
    if gate is not None:
        return value.model_copy(
            update={"report_hash": digest(value.model_dump(exclude={"report_hash"}))}
        )
    return value


def cancel(runtime: Runtime, actor: Actor, experiment: str) -> Report:
    """Lock all running children before emitting cancellation. Never interrupt receipt checks."""
    human(actor)
    actor.require(Role.OPERATOR)
    actor = runtime.operator(actor)
    with runtime.db.transaction(tenant=actor.tenant, write=True) as session:
        tenant_for(session, actor.tenant, lock=True)
        current(session, actor, Role.OPERATOR, runtime.settings)
        summary, manifest = lookup(session, actor, experiment)
        if actor.subject != summary.submitter and actor.role != Role.ADMIN:
            raise Problem("forbidden", "Only the submitter or an administrator can cancel", 403)
        ids = [key for pair in manifest.pairs for key in (pair.baseline, pair.candidate)]
        rows = list(
            session.scalars(
                select(AgentSession)
                .where(
                    AgentSession.tenant == actor.tenant,
                    AgentSession.id.in_(ids),
                    AgentSession.status.in_(ACTIVE),
                )
                .order_by(AgentSession.id)
                .with_for_update()
            )
        )
        for row in rows:
            if row.step == "verify":
                continue
            integrity(session, row)
            if not row.source or not row.replay:
                raise invalid()
            finish(row, "cancelled", "runtime.cancelled")
            emit(session, row, "cancelled", actor.subject, experiment_id=experiment)
        return report(session, actor, experiment)
