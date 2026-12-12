"""Public v1 REST API. All mutations require a credential or a same-origin console request."""

import asyncio
from collections.abc import AsyncIterator
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, Query, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import Field, model_validator
from sqlalchemy import select
from starlette.concurrency import run_in_threadpool

from . import evaluations
from .audit import verify_chain
from .commands import Commands, approval_for
from .config import Settings
from .db import Database, tenant_for
from .domain import (
    Actor,
    Contract,
    Data,
    DecisionInput,
    Fault,
    IdempotencyKey,
    Intent,
    Policy,
    Problem,
    Role,
    Slug,
    Status,
    canonical,
)
from .gateway import snapshot_of
from .identity import DEMO_AGENT, authenticate, describe_key, human, issue, revoke
from .readside import board, describe_approval, describe_run, fetch_events, runs_query, visible_run
from .schema import Approval, Credential, Delivery, Evaluation, Order, Run
from .webhooks import describe_delivery, redeliver

router = APIRouter(prefix="/v1")
Principal = Annotated[Actor, Depends(authenticate)]
Key = Annotated[IdempotencyKey, Header(alias="Idempotency-Key")]
PageSize = Annotated[int, Query(ge=1, le=200)]


def db_for(request: Request) -> Database:
    db: Database = request.app.state.db
    return db


def config_for(request: Request) -> Settings:
    config: Settings = request.app.state.settings
    return config


def commands(request: Request) -> Commands:
    return Commands(db_for(request), config_for(request))


class RunRequest(Contract):
    intent: Intent
    sandbox: bool = False
    fault: Fault = Fault.NONE
    model: Literal["local-v2", "remote"] = "local-v2"


class ReplayRequest(Contract):
    fault: Fault = Fault.NONE


class PolicyUpdate(Contract):
    revision: int = Field(ge=1)
    policy: Policy


class TokenRequest(Contract):
    subject: Slug
    role: Literal["operator", "viewer", "reviewer"]
    agent: Slug | None = None
    ttl_seconds: int = Field(default=86400, ge=60, le=7_776_000)

    @model_validator(mode="after")
    def check_role(self) -> "TokenRequest":
        if self.agent and self.role != "operator":
            raise ValueError("Agent credentials require operator role")
        return self


@router.get("/me")
def me(request: Request, actor: Principal) -> Data:
    cfg = config_for(request)
    return {
        "subject": actor.subject,
        "tenant": actor.tenant,
        "agent": actor.agent,
        "role": actor.role,
        "mode": cfg.mode,
        "target": cfg.target(actor.tenant),
        "remote_model": cfg.model_name
        if cfg.integration_tenant == actor.tenant and cfg.model_url
        else None,
        "sso": bool(cfg.oidc_issuer),
    }


@router.get("/overview")
def overview(request: Request, actor: Principal) -> Data:
    human(actor)
    return board(db_for(request), actor)


@router.get("/orders")
def orders(request: Request, actor: Principal, limit: PageSize = 100) -> list[Data]:
    human(actor)
    if config_for(request).target(actor.tenant) != "ledger":
        return []
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return [
            snapshot_of(order).model_dump()
            for order in session.scalars(
                select(Order).where(Order.tenant == actor.tenant).order_by(Order.id).limit(limit)
            )
        ]


@router.post("/demo/start", status_code=201)
def demo_start(request: Request, response: Response, actor: Principal, key: Key) -> Data:
    if config_for(request).mode != "demo" or actor.tenant != "demo":
        raise Problem("demo_disabled", "Demo unavailable", 404)
    actor.require(Role.ADMIN)
    run, created = commands(request).submit(
        DEMO_AGENT,
        Intent(order_id="sample", amount_cents=500_000, reason="客户申请原路退款，订单已完成支付"),
        key,
        fresh_demo_order=True,
    )
    if not created:
        response.status_code = 200
    return describe_run(run)


@router.post("/runs", status_code=201)
def submit(
    request: Request, response: Response, actor: Principal, key: Key, body: RunRequest
) -> Data:
    if config_for(request).mode == "demo" and actor.tenant == "demo" and actor.credential is None:
        actor = DEMO_AGENT
    run, created = commands(request).submit(
        actor, body.intent, key, sandbox=body.sandbox, fault=body.fault, model=body.model
    )
    if not created:
        response.status_code = 200
    return describe_run(run)


@router.get("/runs")
def runs(
    request: Request,
    actor: Principal,
    limit: PageSize = 50,
    offset: int = Query(0, ge=0, le=100000),
    status: Status | None = None,
    sandbox: bool | None = None,
) -> list[Data]:
    query = runs_query(actor)
    if status:
        query = query.where(Run.status == status)
    if sandbox is not None:
        query = query.where(Run.sandbox == sandbox)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return [describe_run(run) for run in session.scalars(query.limit(limit).offset(offset))]


@router.get("/runs/{run_id}")
def get_run(request: Request, actor: Principal, run_id: Slug) -> Data:
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return describe_run(visible_run(session, actor, run_id))


@router.post("/runs/{run_id}/cancel")
def cancel(request: Request, actor: Principal, run_id: Slug) -> Data:
    return describe_run(commands(request).cancel(actor, run_id))


@router.post("/runs/{run_id}/reconcile")
def reconcile(request: Request, actor: Principal, run_id: Slug) -> Data:
    return describe_run(commands(request).reconcile(actor, run_id))


@router.post("/runs/{run_id}/replay", status_code=201)
def replay(
    request: Request,
    response: Response,
    actor: Principal,
    run_id: Slug,
    key: Key,
    body: ReplayRequest,
) -> Data:
    with db_for(request).transaction(tenant=actor.tenant) as session:
        source = visible_run(session, actor, run_id)
    run, created = commands(request).submit(
        actor,
        Intent.model_validate(source.intent),
        key,
        source_run=source.id,
        sandbox=True,
        fault=body.fault,
    )
    if not created:
        response.status_code = 200
    return describe_run(run)


@router.get("/approvals")
def approvals(
    request: Request,
    actor: Principal,
    state: str | None = "pending",
    limit: PageSize = 50,
    offset: int = Query(0, ge=0, le=100000),
) -> list[Data]:
    human(actor)
    query = select(Approval).where(Approval.tenant == actor.tenant)
    if state and state != "all":
        query = query.where(Approval.state == state)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return [
            describe_approval(row)
            for row in session.scalars(
                query.order_by(Approval.created_at.desc(), Approval.id.desc())
                .limit(limit)
                .offset(offset)
            )
        ]


@router.get("/approvals/{approval_id}")
def approval(request: Request, actor: Principal, approval_id: Slug) -> Data:
    human(actor)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return describe_approval(approval_for(session, actor.tenant, approval_id))


@router.post("/approvals/{approval_id}/decision")
def review(request: Request, actor: Principal, approval_id: Slug, body: DecisionInput) -> Data:
    return describe_run(commands(request).review(actor, approval_id, body))


@router.get("/policy")
def policy(request: Request, actor: Principal) -> Data:
    human(actor)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        tenant = tenant_for(session, actor.tenant)
        return {"revision": tenant.revision, "policy": tenant.policy}


@router.put("/policy")
def update_policy(request: Request, actor: Principal, body: PolicyUpdate) -> Data:
    tenant = commands(request).update_policy(actor, body.policy, body.revision)
    return {"revision": tenant.revision, "policy": tenant.policy}


@router.get("/events")
def events(
    request: Request,
    actor: Principal,
    run_id: Slug | None = None,
    after: int = Query(0, ge=0),
    limit: PageSize = 100,
    descending: bool = False,
) -> list[Data]:
    return fetch_events(db_for(request), actor, after, limit, run_id, descending=descending)


@router.get("/events/stream", response_class=StreamingResponse)
async def stream(
    request: Request,
    actor: Principal,
    after: int = Query(0, ge=0),
    last_event_id: Annotated[str | None, Header()] = None,
) -> StreamingResponse:
    if last_event_id and (not last_event_id.isdecimal() or len(last_event_id) > 18):
        raise Problem("invalid_cursor", "Invalid event cursor", 400)
    cursor = max(after, int(last_event_id or 0))
    db = db_for(request)

    async def generate() -> AsyncIterator[str]:
        nonlocal cursor
        yield "retry: 2000\n\n"
        idle = 0
        while not await request.is_disconnected():
            try:
                current = await run_in_threadpool(authenticate, request)
                if current != actor:
                    return
            except Problem:
                yield "event: revoked\ndata: {}\n\n"
                return
            batch = await run_in_threadpool(fetch_events, db, actor, cursor, 100)
            for event in batch:
                cursor = event["sequence"]
                yield f"id: {cursor}\nevent: audit\ndata: {canonical(event)}\n\n"
            if len(batch) < 100:
                idle += 1
                if idle % 20 == 0:
                    yield ": keepalive\n\n"
                await asyncio.sleep(0.5)

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


@router.get("/audit/verify")
def audit_verify(request: Request, actor: Principal) -> Data:
    human(actor)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return verify_chain(session, actor.tenant)


@router.get("/tokens")
def tokens(request: Request, actor: Principal) -> list[Data]:
    actor.require(Role.ADMIN)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return [
            describe_key(row)
            for row in session.scalars(
                select(Credential)
                .where(Credential.tenant == actor.tenant, Credential.kind == "token")
                .order_by(Credential.created_at.desc())
            )
        ]


@router.post("/tokens", status_code=201)
def create_token(request: Request, actor: Principal, body: TokenRequest) -> Data:
    actor.require(Role.ADMIN)
    if config_for(request).mode == "demo":
        raise Problem("demo_restricted", "Use self-hosted mode to issue tokens", 403)
    principal = Actor(
        tenant=actor.tenant, subject=body.subject, role=Role(body.role), agent=body.agent
    )
    with db_for(request).transaction(write=True, tenant=actor.tenant) as session:
        key, raw = issue(session, principal, issuer=actor.subject, ttl_seconds=body.ttl_seconds)
        return {**describe_key(key), "token": raw}


@router.delete("/tokens/{key_id}", status_code=204)
def revoke_token(request: Request, actor: Principal, key_id: Slug) -> None:
    if actor.credential == key_id:
        raise Problem("own_credential", "Use another administrator to revoke this key")
    with db_for(request).transaction(write=True, tenant=actor.tenant) as session:
        revoke(session, actor, key_id)


@router.get("/deliveries")
def deliveries(request: Request, actor: Principal, limit: PageSize = 100) -> list[Data]:
    actor.require(Role.ADMIN)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        query = (
            select(Delivery)
            .where(Delivery.tenant == actor.tenant)
            .order_by(Delivery.sequence.desc())
            .limit(limit)
        )
        return [describe_delivery(item) for item in session.scalars(query)]


@router.post("/deliveries/{delivery_id}/retry")
def retry_delivery(request: Request, actor: Principal, delivery_id: Slug) -> Data:
    with db_for(request).transaction(write=True, tenant=actor.tenant) as session:
        return redeliver(session, actor, delivery_id)


@router.get("/evaluation-suite")
def suite(request: Request, actor: Principal) -> Data:
    human(actor)
    return {
        "models": evaluations.models_for(config_for(request), actor.tenant),
        "cases": [case.model_dump(mode="json") for case in evaluations.examples()],
        "policy": Policy().model_dump(),
    }


@router.get("/evaluations")
def experiments(request: Request, actor: Principal, limit: PageSize = 25) -> list[Data]:
    human(actor)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        query = (
            select(Evaluation)
            .where(Evaluation.tenant == actor.tenant)
            .order_by(Evaluation.created_at.desc())
            .limit(limit)
        )
        return [evaluations.view(job, detail=False) for job in session.scalars(query)]


@router.post("/evaluations", status_code=202)
def compare(
    request: Request, response: Response, actor: Principal, key: Key, body: evaluations.Experiment
) -> Data:
    job, created = evaluations.queue(db_for(request), config_for(request), actor, key, body)
    if not created:
        response.status_code = 200
    return evaluations.view(job)


@router.get("/evaluations/{evaluation_id}")
def get_evaluation(request: Request, actor: Principal, evaluation_id: Slug) -> Data:
    human(actor)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return evaluations.view(evaluations.lookup(session, actor.tenant, evaluation_id))


@router.post("/evaluations/{evaluation_id}/cancel")
def cancel_evaluation(request: Request, actor: Principal, evaluation_id: Slug) -> Data:
    with db_for(request).transaction(write=True, tenant=actor.tenant) as session:
        return evaluations.view(evaluations.cancel(session, actor, evaluation_id))
