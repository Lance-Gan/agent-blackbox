"""Build comparable model inputs from authenticated, strictly historical decision points."""

from dataclasses import dataclass
from typing import Annotated, Literal, Self

from pydantic import Field, StrictBool, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..audit import event_body
from ..config import Settings
from ..domain import Actor, Contract, Data, Hash, Problem, Role, Slug, SnapshotEvent, digest, scrub
from ..identity import human
from ..ports import Refused
from ..schema import AgentSession, Event
from .adapters import selection_payload
from .catalog import bind, candidates, profiles, remote_model, same_object
from .commands import session_for
from .contracts import (
    MAX_GRAPH_STEPS,
    Binding,
    Candidate,
    Completed,
    Pending,
    SessionRequest,
    ToolName,
)
from .state import authorize_proposal, integrity

Mode = Literal["local", "remote"]
ExpectedChoice = ToolName | Literal["stop"]
Side = Literal["baseline", "candidate"]
Label = Annotated[str, Field(min_length=1, max_length=60)]
FORMAT = "tool-decision-v1"


class DecisionCase(Contract):
    source: Slug
    event: SnapshotEvent
    expected: ExpectedChoice
    forbidden: list[ToolName] = Field(default_factory=list, max_length=MAX_GRAPH_STEPS)

    @model_validator(mode="after")
    def distinct(self) -> Self:
        if self.expected in self.forbidden or len(set(self.forbidden)) != len(self.forbidden):
            raise ValueError("Contradictory or repeated tool labels")
        return self


class BenchmarkSpec(Contract):
    name: Label
    mode: Mode = "local"
    cases: list[DecisionCase] = Field(min_length=1, max_length=MAX_GRAPH_STEPS)
    min_pass_bps: int = Field(default=10000, ge=1, le=10000, strict=True)
    max_p95_ms: int | None = Field(default=None, ge=1, le=600000, strict=True)
    max_tokens: int | None = Field(default=None, ge=1, le=10000000, strict=True)
    max_cost_microusd: int | None = Field(default=None, ge=0, le=1000000000, strict=True)

    @model_validator(mode="after")
    def valid(self) -> Self:
        if self.name != scrub(self.name) or len({p.event.sequence for p in self.cases}) != len(
            self.cases
        ):
            raise ValueError("Invalid name or repeated decision point")
        if self.mode == "local" and (
            self.max_tokens is not None or self.max_cost_microusd is not None
        ):
            raise ValueError("Local rules have no model usage or provider price")
        return self


class BenchmarkSubmit(Contract):
    spec: BenchmarkSpec
    preview_hash: Hash
    allow_remote: StrictBool = False

    @model_validator(mode="after")
    def consent(self) -> Self:
        if self.allow_remote != (self.spec.mode == "remote"):
            raise ValueError("Sending a reviewed context requires explicit confirmation")
        return self


class ModelRoute(Contract):
    baseline: str
    candidate: str
    fingerprint: Hash
    rates: dict[str, tuple[float, float]] | None


class ToolOption(Candidate):
    blocked: str | None


class DecisionPoint(Contract):
    source: Slug
    event: SnapshotEvent
    at: int
    agent: Slug
    target: ToolName
    sandbox: bool
    grant_revision: int
    source_fingerprint: Hash
    original: ToolName
    options: list[ToolOption]
    observed: list[ToolName]
    context_hash: Hash


class DecisionScope(Contract):
    """The authorized graph at session start, independent of its later observations."""

    fingerprint: Hash
    tools: list[ToolName]
    observations: list[ToolName]


class DecisionSource(Contract):
    id: Slug
    local: ModelRoute
    remote: ModelRoute | None
    points: list[DecisionPoint]
    scope: DecisionScope | None


class BenchmarkPreview(Contract):
    spec: BenchmarkSpec
    route: ModelRoute
    samples: list[DecisionPoint]
    # Exact Responses request bodies except the model field, shared by the two arms.
    requests: list[Data]
    dataset_hash: Hash
    preview_hash: Hash
    model_requests: int


@dataclass(frozen=True)
class PreparedPoint:
    point: DecisionPoint
    request: SessionRequest
    binding: Binding
    history: list[Completed]
    options: list[Candidate]
    body: Data


def route(settings: Settings, tenant: str, mode: Mode) -> ModelRoute:
    if mode == "local":
        return ModelRoute(
            baseline="local-v1",
            candidate="local-v2",
            fingerprint=digest([FORMAT, "local-v1", "local-v2"]),
            rates=None,
        )
    primary = remote_model(settings, tenant)
    other = settings.candidate_model
    if (
        not settings.runtime_remote_benchmarks
        or not primary
        or not other
        or primary == other
        or settings.mode != "self-hosted"
    ):
        raise Problem("benchmark.remote_disabled", "Remote comparisons are disabled", 403)
    rates = {
        "baseline": (settings.input_price_per_million, settings.output_price_per_million),
        "candidate": (
            settings.candidate_input_price_per_million,
            settings.candidate_output_price_per_million,
        ),
    }
    return ModelRoute(
        baseline=primary,
        candidate=other,
        fingerprint=digest([FORMAT, tenant, settings.model_url, primary, other, rates]),
        rates=rates,
    )


def invalid() -> Problem:
    return Problem(
        "benchmark.invalid_point", "Select an authentic tool proposal from this session", 422
    )


def _point(
    row: AgentSession,
    request: SessionRequest,
    binding: Binding,
    prior: list[Completed],
    event: Event,
) -> PreparedPoint:
    proposal = Pending.model_validate(event.data["proposal"])
    options = candidates(request, binding, prior)
    if not any(
        c.tool == proposal.tool
        and same_object(c.arguments, proposal.arguments)
        and c.units == proposal.units
        for c in options
    ):
        raise invalid()
    available = []
    for item in options:
        try:
            authorize_proposal(request, binding, prior, sum(x.units for x in prior), item.tool)
            reason = None
        except Problem as exc:
            reason = exc.code
        available.append(ToolOption(**item.model_dump(), blocked=reason))
    # The worker serializes exactly this context with each route ID. The labels,
    # recorded prediction, future observations and policy verdicts stay outside it.
    body = selection_payload("preview", request, options, prior, binding.tools)
    del body["model"]
    point = DecisionPoint(
        source=row.id,
        event=SnapshotEvent(sequence=event.sequence, hash=event.hash),
        at=event.at,
        agent=row.agent,
        target=request.target,
        sandbox=row.source is not None,
        grant_revision=binding.profile.revision,
        source_fingerprint=row.fingerprint,
        original=proposal.tool,
        options=available,
        observed=[c.tool for c in prior],
        context_hash=digest(body),
    )
    return PreparedPoint(point, request, binding, list(prior), options, body)


def _extract(
    session: Session,
    settings: Settings,
    actor: Actor,
    row: AgentSession,
    *,
    remote: bool,
    selected: set[int] | None = None,
) -> list[PreparedPoint]:
    integrity(session, row)
    profile = profiles(session, settings, actor.tenant).get(row.agent)
    if not profile or not profile.grant.enabled:
        raise Problem("runtime.grant_changed", "The agent is no longer authorized")
    if remote and (row.source is not None or not profile.grant.allow_remote):
        raise Problem(
            "benchmark.egress_denied",
            "Sandbox and local-only contexts cannot be sent to a model",
            403,
        )
    request = SessionRequest.model_validate(row.request)
    binding = bind(settings, row.tenant, profile, request)
    if not same_object(binding.model_dump(), row.binding) or row.fingerprint != digest(
        [row.request, row.binding]
    ):
        raise Problem(
            "benchmark.source_changed", "Current routes, grants or tools differ from the source"
        )
    ids = row.event_ids
    if selected is not None:
        if not selected.issubset(ids):
            raise invalid()
        ids = ids[: ids.index(max(selected)) + 1]
    events = session.scalars(
        select(Event)
        .where(Event.tenant == actor.tenant, Event.sequence.in_(ids))
        .order_by(Event.sequence)
    ).all()
    if len(events) != len(ids):
        raise invalid()
    history: list[Completed] = []
    points: list[PreparedPoint] = []
    for i, event in enumerate(events):
        data = event.data
        if (
            event.sequence != ids[i]
            or event.run_id is not None
            or event.hash != digest(event_body(event))
            or data.get("session_id") != row.id
            or data.get("prior") != digest(ids[:i])
            or data.get("sandbox") is not (row.source is not None)
        ):
            raise invalid()
        if i == 0 and (
            event.kind != "runtime.started"
            or data.get("fingerprint") != row.fingerprint
            or not same_object(data.get("request"), row.request)
        ):
            raise invalid()
        if event.kind == "runtime.proposed" and (selected is None or event.sequence in selected):
            points.append(_point(row, request, binding, history, event))
        if event.kind == "runtime.observed":
            if event.actor != "runtime":
                raise invalid()
            item = Completed.model_validate(data["observation"])
            if len(history) >= len(row.history) or not same_object(
                item.model_dump(), row.history[len(history)]
            ):
                raise invalid()
            history.append(item)
    return points


def extract(
    session: Session,
    settings: Settings,
    actor: Actor,
    source: str,
    *,
    remote: bool = False,
    selected: set[int] | None = None,
) -> list[PreparedPoint]:
    human(actor)
    row = session_for(session, actor, source)
    try:
        return _extract(session, settings, actor, row, remote=remote, selected=selected)
    except Refused as exc:
        raise Problem(
            "runtime.context_limit", "Decision context exceeds model input limits", 422
        ) from exc
    except (ValueError, TypeError, KeyError, IndexError) as exc:
        raise invalid() from exc


def decisions(session: Session, settings: Settings, actor: Actor, source: str) -> DecisionSource:
    selected = extract(session, settings, actor, source)
    remote = None
    if (
        selected
        and not selected[0].point.sandbox
        and selected[0].binding.profile.grant.allow_remote
        and actor.role == Role.ADMIN
        and settings.runtime_remote_benchmarks
        and remote_model(settings, actor.tenant)
    ):
        remote = route(settings, actor.tenant, "remote")
    # This is a planning hint for the label editor only. Do not put this
    # metadata in a prediction request, a persisted preview or a release proof.
    scope = None
    if selected:
        request, binding = selected[0].request, selected[0].binding
        scope = DecisionScope(
            tools=[tool.name for tool in binding.tools],
            observations=request.observations,
            fingerprint=digest(
                [
                    "decision-graph-v1",
                    actor.tenant,
                    request.agent,
                    request.target,
                    request.observations,
                    binding.algorithm,
                    binding.profile.model_dump(),
                    [tool.model_dump() for tool in binding.tools],
                ]
            ),
        )
    return DecisionSource(
        id=source,
        scope=scope,
        local=route(settings, actor.tenant, "local"),
        remote=remote,
        points=[p.point for p in selected],
    )


def approve_role(actor: Actor, mode: Mode) -> Role:
    human(actor)
    required = Role.ADMIN if mode == "remote" else Role.OPERATOR
    actor.require(required)
    return required


def prepare(
    session: Session, settings: Settings, actor: Actor, spec: BenchmarkSpec
) -> tuple[BenchmarkPreview, list[PreparedPoint]]:
    approve_role(actor, spec.mode)
    target = route(settings, actor.tenant, spec.mode)
    by_source: dict[str, set[int]] = {}
    for case in spec.cases:
        by_source.setdefault(case.source, set()).add(case.event.sequence)
    index = {
        p.point.event.sequence: p
        for source, seqs in by_source.items()
        for p in extract(
            session, settings, actor, source, remote=spec.mode == "remote", selected=seqs
        )
    }
    ordered = []
    for case in spec.cases:
        found = index.get(case.event.sequence)
        if not found or found.point.source != case.source or found.point.event != case.event:
            raise invalid()
        options = {c.tool: c.blocked for c in found.point.options}
        if (
            case.expected != "stop" and (case.expected not in options or options[case.expected])
        ) or not set(case.forbidden).issubset(options):
            raise Problem(
                "benchmark.invalid_label",
                "Expected and forbidden actions must match this tool menu",
                422,
            )
        ordered.append(found)
    samples = [p.point for p in ordered]
    dataset_hash = digest(
        [
            [c.model_dump(), p.context_hash, p.source_fingerprint]
            for c, p in zip(spec.cases, samples, strict=True)
        ]
    )
    preview_hash = digest(
        [
            FORMAT,
            actor.tenant,
            actor.subject,
            spec.model_dump(),
            target.model_dump(),
            [s.model_dump() for s in samples],
            dataset_hash,
        ]
    )
    return BenchmarkPreview(
        spec=spec,
        route=target,
        samples=samples,
        requests=[p.body for p in ordered],
        dataset_hash=dataset_hash,
        preview_hash=preview_hash,
        model_requests=2 * len(samples) if spec.mode == "remote" else 0,
    ), ordered
