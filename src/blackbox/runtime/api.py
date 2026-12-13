"""Tenant and machine scoped routes for tool discovery, grants and agent sessions."""

from typing import Annotated

from fastapi import APIRouter, Header, Request, Response
from pydantic import Field
from sqlalchemy import or_, select

from .. import contracts as views
from ..audit import event_body, serialize_event
from ..domain import Contract, DecisionInput, Hash, Problem, Slug, digest
from ..identity import human
from ..operations import Window
from ..routes import Key, PageSize, Principal, config_for, db_for, router
from ..schema import AgentSession, Event, Inventory, ToolBenchmark
from . import benchmarks, decisions, experiments, promotion
from .catalog import catalog, update_profile
from .commands import Runtime, present, session_for, visible
from .contracts import (
    Catalog,
    Controller,
    GrantChange,
    Profile,
    Proposal,
    RuntimeReleasePin,
    RuntimeReleasePolicy,
    SessionPreview,
    SessionRequest,
    SessionStatus,
    SessionSummary,
    SessionView,
    Stock,
    ToolName,
)
from .insights import SessionOperations, insights
from .state import integrity, summary

runtime_router = APIRouter(
    prefix="/v1/runtime",
    tags=["Agent Runtime"],
    dependencies=router.dependencies,
    responses=views.ERRORS,
)


def runtime(request: Request) -> Runtime:
    return Runtime(db_for(request), config_for(request))


@runtime_router.get("/operations")
def operations(
    request: Request, actor: Principal, window: Window = "24h", sandbox: bool = False
) -> SessionOperations:
    return insights(db_for(request), actor, window, sandbox)


@runtime_router.get("/catalog")
def tools(request: Request, actor: Principal) -> Catalog:
    return catalog(db_for(request), config_for(request), actor)


@runtime_router.put("/agents/{agent}")
def grant(request: Request, actor: Principal, agent: Slug, body: GrantChange) -> Profile:
    return update_profile(db_for(request), config_for(request), actor, agent, body)


@runtime_router.get("/inventory")
def inventory(request: Request, actor: Principal, limit: PageSize = 100) -> list[Stock]:
    human(actor)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return [
            Stock.model_validate(row, from_attributes=True)
            for row in session.scalars(
                select(Inventory)
                .where(Inventory.tenant == actor.tenant)
                .order_by(Inventory.sku)
                .limit(limit)
            )
        ]


@runtime_router.post("/sessions/preview")
def preview_session(request: Request, actor: Principal, body: SessionRequest) -> SessionPreview:
    """Validate the plan without running any tools or reserving capacity."""
    return runtime(request).preview(actor, body)


@runtime_router.post("/sessions", status_code=201, responses=views.duplicate(SessionView))
def start_session(
    request: Request,
    response: Response,
    actor: Principal,
    key: Key,
    body: SessionRequest,
    preview_hash: Annotated[Hash | None, Header(alias="X-Blackbox-Preview")] = None,
) -> SessionView:
    if len(request.headers.getlist("X-Blackbox-Preview")) > 1:
        raise Problem("runtime.duplicate_preview", "Provide a single preview fingerprint", 422)
    result, created = runtime(request).submit(actor, body, key, preview_hash=preview_hash)
    if not created:
        response.status_code = 200
    return result


@runtime_router.get("/sessions")
def list_sessions(
    request: Request,
    actor: Principal,
    status: SessionStatus | None = None,
    agent: Slug | None = None,
    source: Slug | None = None,
    limit: PageSize = 40,
    offset: int = 0,
) -> list[SessionSummary]:
    if not 0 <= offset <= 1_000_000:
        raise Problem("invalid_offset", "Offset outside permitted range", 422)
    query = visible(actor)
    if status:
        query = query.where(AgentSession.status == status)
    if agent:
        query = query.where(AgentSession.agent == agent)
    if source:
        query = query.where(AgentSession.source == source)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return [
            summary(row)
            for row in session.scalars(
                query.order_by(AgentSession.created_at.desc(), AgentSession.id.desc())
                .limit(limit)
                .offset(offset)
            )
        ]


class SessionSearch(views.CreationRange):
    target: ToolName | None = None
    model: Controller | None = None
    source: Slug | None = None
    q: str | None = Field(
        default=None, min_length=1, max_length=128, pattern=r"^[^\x00-\x1f\x7f]+$"
    )
    status: SessionStatus | None = None
    agent: Slug | None = None
    sandbox: bool | None = Field(default=None, strict=True)
    before: views.RunCursor | None = None
    limit: int = Field(default=40, ge=1, le=100, strict=True)


class SessionPage(Contract):
    items: list[SessionSummary]
    next_cursor: views.RunCursor | None


@runtime_router.post("/sessions/search")
def search(request: Request, actor: Principal, body: SessionSearch) -> SessionPage:
    """Scope before matching. Never put objectives or internal SKU values into query strings."""
    row = AgentSession
    query = visible(actor)
    if body.status:
        query = query.where(row.status == body.status)
    if body.agent:
        query = query.where(row.agent == body.agent)
    if body.sandbox is not None:
        query = query.where(row.source.is_not(None) if body.sandbox else row.source.is_(None))
    if body.created_from is not None:
        query = query.where(row.created_at >= body.created_from)
    if body.created_before is not None:
        query = query.where(row.created_at < body.created_before)
    if body.target is not None:
        query = query.where(row.request["target"].as_string() == body.target)
    if body.model is not None:
        query = query.where(row.request["model"].as_string() == body.model)
    if body.source is not None:
        query = query.where(row.source == body.source)
    if body.q:
        fields = (
            row.id,
            row.agent,
            row.submitter,
            row.request["target"].as_string(),
            row.request["objective"].as_string(),
            row.request["inputs"]["sku"].as_string(),
        )
        query = query.where(or_(*(field.icontains(body.q, autoescape=True) for field in fields)))
    if body.before:
        cursor = body.before
        query = query.where(
            or_(
                row.created_at < cursor.created_at,
                (row.created_at == cursor.created_at) & (row.id < cursor.id),
            )
        )
    with db_for(request).transaction(tenant=actor.tenant) as session:
        rows = list(
            session.scalars(
                query.order_by(row.created_at.desc(), row.id.desc()).limit(body.limit + 1)
            )
        )
        items = [summary(item) for item in rows[: body.limit]]
        return SessionPage(
            items=items,
            next_cursor=views.RunCursor(id=items[-1].id, created_at=items[-1].created_at)
            if len(rows) > body.limit
            else None,
        )


@runtime_router.get("/sessions/{session_id}")
def get_session(request: Request, actor: Principal, session_id: Slug) -> SessionView:
    with db_for(request).transaction(tenant=actor.tenant) as session:
        row = session_for(session, actor, session_id)
        integrity(session, row)
        return present(row, actor)


@runtime_router.get("/sessions/{session_id}/events", response_model_exclude_unset=True)
def session_events(request: Request, actor: Principal, session_id: Slug) -> list[views.AuditEvent]:
    human(actor)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        row = session_for(session, actor, session_id)
        integrity(session, row)
        found = list(
            session.scalars(
                select(Event)
                .where(Event.tenant == actor.tenant, Event.sequence.in_(row.event_ids))
                .order_by(Event.sequence)
            )
        )
        if [event.sequence for event in found] != row.event_ids or any(
            e.data.get("session_id") != row.id
            or e.hash != digest(event_body(e))
            or e.data.get("prior") != digest(row.event_ids[:i])
            for i, e in enumerate(found)
        ):
            raise Problem("runtime.checkpoint_changed", "Session event list is incomplete")
        return [views.AuditEvent.model_validate(serialize_event(event)) for event in found]


@runtime_router.post("/sessions/{session_id}/proposals")
def accept_proposal(
    request: Request, actor: Principal, session_id: Slug, body: Proposal
) -> SessionView:
    return runtime(request).propose(actor, session_id, body)


@runtime_router.post("/sessions/{session_id}/decision")
def review_session(
    request: Request, actor: Principal, session_id: Slug, body: DecisionInput
) -> SessionView:
    return runtime(request).review(actor, session_id, body)


@runtime_router.post("/sessions/{session_id}/reconcile")
def reconcile_session(request: Request, actor: Principal, session_id: Slug) -> SessionView:
    return runtime(request).reconcile(actor, session_id)


@runtime_router.post("/sessions/{session_id}/cancel")
def cancel_session(request: Request, actor: Principal, session_id: Slug) -> SessionView:
    return runtime(request).cancel(actor, session_id)


@runtime_router.post("/experiments", status_code=201, responses=views.duplicate(experiments.Report))
def queue_experiment(
    request: Request,
    response: Response,
    actor: Principal,
    key: Key,
    body: experiments.ExperimentSpec,
) -> experiments.Report:
    trial, created = experiments.enqueue(runtime(request), actor, body, key)
    if not created:
        response.status_code = 200
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return experiments.report(session, actor, trial)


@runtime_router.get("/experiments")
def experiments_history(
    request: Request, actor: Principal, limit: PageSize = 20, offset: int = 0
) -> list[experiments.Summary]:
    if not 0 <= offset <= 1_000_000:
        raise Problem("invalid_offset", "Offset outside permitted range", 422)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return experiments.listing(session, actor, limit, offset)


@runtime_router.get("/experiments/{experiment_id}")
def read_experiment(request: Request, actor: Principal, experiment_id: Slug) -> experiments.Report:
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return experiments.report(session, actor, experiment_id)


@runtime_router.post("/experiments/{experiment_id}/cancel")
def cancel_experiment(
    request: Request, actor: Principal, experiment_id: Slug
) -> experiments.Report:
    return experiments.cancel(runtime(request), actor, experiment_id)


@runtime_router.get("/sessions/{session_id}/decisions")
def session_decisions(
    request: Request, actor: Principal, session_id: Slug
) -> decisions.DecisionSource:
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return decisions.decisions(session, config_for(request), actor, session_id)


@runtime_router.get("/releases")
def runtime_releases(request: Request, actor: Principal) -> promotion.Releases:
    """Read the deployment's tool-selection evidence. Does not contact external models."""
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return promotion.inspect(session, config_for(request), actor)


@runtime_router.post("/benchmarks/{job_id}/release-pin")
def runtime_pin(
    request: Request, actor: Principal, job_id: Slug, policy: RuntimeReleasePolicy
) -> RuntimeReleasePin:
    """Prepare release evidence. Activation is an independent deployment operation."""
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return promotion.create_pin(session, config_for(request), actor, job_id, policy)


@runtime_router.post("/benchmarks/preview")
def preview_benchmark(
    request: Request, actor: Principal, body: decisions.BenchmarkSpec
) -> decisions.BenchmarkPreview:
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return decisions.prepare(session, config_for(request), actor, body)[0]


@runtime_router.post(
    "/benchmarks", status_code=201, responses=views.duplicate(benchmarks.BenchmarkReport)
)
def queue_benchmark(
    request: Request,
    response: Response,
    actor: Principal,
    key: Key,
    body: decisions.BenchmarkSubmit,
) -> benchmarks.BenchmarkReport:
    report, created = benchmarks.enqueue(runtime(request), actor, body, key)
    if not created:
        response.status_code = 200
    return report


@runtime_router.get("/benchmarks")
def list_benchmarks(
    request: Request, actor: Principal, limit: PageSize = 20, offset: int = 0
) -> list[benchmarks.BenchmarkSummary]:
    human(actor)
    if not 0 <= offset <= 1000000:
        raise Problem("invalid_offset", "Offset outside permitted range", 422)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        rows = session.scalars(
            select(ToolBenchmark)
            .where(ToolBenchmark.tenant == actor.tenant)
            .order_by(ToolBenchmark.created_at.desc(), ToolBenchmark.id.desc())
            .limit(limit)
            .offset(offset)
        )
        return [benchmarks.summary(row) for row in rows]


@runtime_router.get("/benchmarks/{job_id}")
def read_benchmark(request: Request, actor: Principal, job_id: Slug) -> benchmarks.BenchmarkReport:
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return benchmarks.report(session, benchmarks.lookup(session, actor, job_id))


@runtime_router.post("/benchmarks/{job_id}/cancel")
def cancel_benchmark(
    request: Request, actor: Principal, job_id: Slug
) -> benchmarks.BenchmarkReport:
    return benchmarks.cancel(runtime(request), actor, job_id)
