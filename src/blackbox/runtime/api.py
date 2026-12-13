"""Tenant and machine scoped routes for tool discovery, grants and agent sessions."""

from fastapi import APIRouter, Request, Response
from sqlalchemy import select

from .. import contracts as views
from ..audit import serialize_event
from ..domain import DecisionInput, Problem, Slug
from ..identity import human
from ..routes import Key, PageSize, Principal, config_for, db_for, router
from ..schema import AgentSession, Event, Inventory
from .catalog import catalog, update_profile
from .commands import Runtime, present, session_for, visible
from .contracts import (
    Catalog,
    GrantChange,
    Profile,
    Proposal,
    SessionRequest,
    SessionStatus,
    SessionSummary,
    SessionView,
    Stock,
)
from .state import integrity, summary

runtime_router = APIRouter(
    prefix="/v1/runtime",
    tags=["Agent Runtime"],
    dependencies=router.dependencies,
    responses=views.ERRORS,
)


def runtime(request: Request) -> Runtime:
    return Runtime(db_for(request), config_for(request))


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


@runtime_router.post("/sessions", status_code=201, responses=views.duplicate(SessionView))
def start_session(
    request: Request, response: Response, actor: Principal, key: Key, body: SessionRequest
) -> SessionView:
    result, created = runtime(request).submit(actor, body, key)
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
            e.data.get("session_id") != row.id for e in found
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


@runtime_router.post("/sessions/{session_id}/cancel")
def cancel_session(request: Request, actor: Principal, session_id: Slug) -> SessionView:
    return runtime(request).cancel(actor, session_id)
