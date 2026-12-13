"""Public v1 REST API. All mutations require a credential or a same-origin console request."""

import asyncio
from collections.abc import AsyncIterator
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, Query, Request, Response
from fastapi.responses import StreamingResponse
from fastapi.security import APIKeyCookie, HTTPBearer
from pydantic import Field, model_validator
from sqlalchemy import or_, select
from starlette.concurrency import run_in_threadpool

from . import __version__, budgets, evaluations, gates, impact, operations, release, suites
from . import contracts as views
from .audit import verify_chain
from .commands import Commands, approval_for
from .config import ReleasePin, ReleasePolicy, Settings
from .db import Database, tenant_for
from .domain import (
    Actor,
    Contract,
    Data,
    DecisionInput,
    Fault,
    Hash,
    IdempotencyKey,
    Intent,
    Policy,
    Problem,
    Role,
    Slug,
    Snapshot,
    SnapshotEvent,
    Status,
    Tool,
    canonical,
    now_ms,
    reference_hash,
)
from .gateway import snapshot_of
from .identity import DEMO_AGENT, authenticate, describe_key, human, issue, revoke
from .readside import (
    audit_sequence,
    board,
    describe_approval,
    describe_run,
    fetch_events,
    runs_query,
    visible_run,
)
from .schema import Approval, Credential, Delivery, Evaluation, Order, Run
from .webhooks import describe_delivery, redeliver

# Declare both credential transports in OpenAPI. The shared authenticate()
# dependency also enforces same-origin browser writes and explicit demo mode.
router = APIRouter(
    prefix="/v1",
    dependencies=[
        Depends(HTTPBearer(scheme_name="AccessToken", auto_error=False)),
        Depends(APIKeyCookie(name="bb_session", scheme_name="BrowserSession", auto_error=False)),
    ],
    responses=views.ERRORS,
)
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


class RefundLookup(Contract):
    refund_reference: Slug


class RunRequest(Contract):
    refund_reference: Slug | None = None
    intent: Intent
    sandbox: bool = False
    fault: Fault = Fault.NONE
    model: Literal["local-v2", "remote"] = "local-v2"


class RunSearch(views.CreationRange):
    q: str | None = Field(
        default=None, min_length=1, max_length=128, pattern=r"^[^\x00-\x1f\x7f]+$"
    )
    status: Status | None = None
    sandbox: bool | None = Field(default=None, strict=True)
    tool: Tool | None = None
    limit: int = Field(default=50, ge=1, le=200, strict=True)
    before: views.RunCursor | None = None


class ReplayRequest(Contract):
    fault: Fault = Fault.NONE
    snapshot_event: SnapshotEvent | None = None


class PolicyUpdate(Contract):
    revision: int = Field(ge=1, strict=True)
    policy: Policy
    expected_hash: Hash | None = None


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


@router.get(
    "/me", tags=["Identity"], response_model=views.PrincipalView, response_model_exclude_unset=True
)
def me(request: Request, actor: Principal) -> Data:
    cfg = config_for(request)
    return {
        "subject": actor.subject,
        "tenant": actor.tenant,
        "agent": actor.agent,
        "role": actor.role,
        "mode": cfg.mode,
        "version": __version__,
        "target": cfg.target(actor.tenant),
        "remote_model": cfg.model_name
        if cfg.integration_tenant == actor.tenant and cfg.model_url
        else None,
        "sso": bool(cfg.oidc_issuer),
    }


@router.get("/operations", tags=["Execution"], response_model=operations.Operations)
def operations_center(
    request: Request, actor: Principal, window: operations.Window = "24h"
) -> operations.Operations:
    """Submission cohorts without sandboxes and unresolved work of any age."""
    return operations.summary(db_for(request), actor, window)


@router.get(
    "/overview",
    tags=["Execution"],
    response_model=views.Overview,
    response_model_exclude_unset=True,
)
def overview(request: Request, actor: Principal) -> Data:
    human(actor)
    return board(db_for(request), actor)


@router.get(
    "/orders",
    tags=["Execution"],
    response_model=list[Snapshot],
    response_model_exclude_unset=True,
)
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


@router.post(
    "/demo/start",
    status_code=201,
    tags=["Demo"],
    response_model=views.RunView,
    response_model_exclude_unset=True,
    responses=views.duplicate(views.RunView),
)
def demo_start(
    request: Request,
    response: Response,
    actor: Principal,
    key: Key,
    sample_language: Literal["en", "zh-CN"] = "zh-CN",
) -> Data:
    """Select the new demo request's wording. Omitted language preserves legacy retries."""
    if config_for(request).mode != "demo" or actor.tenant != "demo":
        raise Problem("demo_disabled", "Demo unavailable", 404)
    actor.require(Role.ADMIN)
    run, created = commands(request).submit(
        DEMO_AGENT,
        Intent(
            order_id="sample",
            amount_cents=500_000,
            reason=(
                "The customer requested a refund to the original payment method."
                if sample_language == "en"
                else "客户申请原路退款，订单已完成支付"
            ),
        ),
        key,
        fresh_demo_order=True,
    )
    if not created:
        response.status_code = 200
    return describe_run(run)


@router.post(
    "/runs",
    status_code=201,
    tags=["Execution"],
    response_model=views.RunView,
    response_model_exclude_unset=True,
    responses=views.duplicate(views.RunView),
)
def submit(
    request: Request, response: Response, actor: Principal, key: Key, body: RunRequest
) -> Data:
    if config_for(request).mode == "demo" and actor.tenant == "demo" and actor.credential is None:
        actor = DEMO_AGENT
    run, created = commands(request).submit(
        actor,
        body.intent,
        key,
        sandbox=body.sandbox,
        fault=body.fault,
        model=body.model,
        refund_reference=body.refund_reference,
    )
    if not created:
        response.status_code = 200
    return describe_run(run)


@router.post(
    "/refunds/resolve",
    tags=["Execution"],
    response_model=views.RunView,
    response_model_exclude_unset=True,
)
def resolve_refund(request: Request, actor: Principal, body: RefundLookup) -> Data:
    """Find the visible original operation without submitting another payment."""
    with db_for(request).transaction(tenant=actor.tenant) as session:
        run = session.scalar(
            runs_query(actor).where(
                Run.refund_reference_hash == reference_hash(actor.tenant, body.refund_reference)
            )
        )
        if not run:
            raise Problem("run_not_found", "Run not found", 404)
        return describe_run(run)


@router.get(
    "/runs",
    tags=["Execution"],
    response_model=list[views.RunView],
    response_model_exclude_unset=True,
)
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


@router.post(
    "/runs/search",
    tags=["Execution"],
    response_model=views.RunPage,
    response_model_exclude_unset=True,
)
def search_runs(request: Request, actor: Principal, body: RunSearch) -> Data:
    """Seek through visible runs. Keep order IDs and other search text out of access URLs."""
    query = runs_query(actor)
    if body.status:
        query = query.where(Run.status == body.status)
    if body.sandbox is not None:
        query = query.where(Run.sandbox == body.sandbox)
    if body.tool:
        query = query.where(Run.intent["tool"].as_string() == body.tool)
    if body.created_from is not None:
        query = query.where(Run.created_at >= body.created_from)
    if body.created_before is not None:
        query = query.where(Run.created_at < body.created_before)
    if body.q:
        text = body.q
        fields = (
            Run.id,
            Run.submitter,
            *(Run.intent[key].as_string() for key in ("order_id", "agent", "tool", "reason")),
        )
        query = query.where(or_(*(column.icontains(text, autoescape=True) for column in fields)))
    if body.before:
        cursor = body.before
        query = query.where(
            or_(
                Run.created_at < cursor.created_at,
                (Run.created_at == cursor.created_at) & (Run.id < cursor.id),
            )
        )
    with db_for(request).transaction(tenant=actor.tenant) as session:
        rows = session.scalars(query.limit(body.limit + 1)).all()
        items = [describe_run(run) for run in rows[: body.limit]]
        next_cursor = None
        if len(rows) > body.limit:
            last = rows[body.limit - 1]
            next_cursor = {"id": last.id, "created_at": last.created_at}
        return {"items": items, "next_cursor": next_cursor}


@router.get(
    "/runs/{run_id}",
    tags=["Execution"],
    response_model=views.RunView,
    response_model_exclude_unset=True,
)
def get_run(request: Request, actor: Principal, run_id: Slug) -> Data:
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return describe_run(visible_run(session, actor, run_id))


@router.post(
    "/runs/{run_id}/cancel",
    tags=["Execution"],
    response_model=views.RunView,
    response_model_exclude_unset=True,
)
def cancel(request: Request, actor: Principal, run_id: Slug) -> Data:
    return describe_run(commands(request).cancel(actor, run_id))


@router.post(
    "/runs/{run_id}/reconcile",
    tags=["Execution"],
    response_model=views.RunView,
    response_model_exclude_unset=True,
)
def reconcile(request: Request, actor: Principal, run_id: Slug) -> Data:
    return describe_run(commands(request).reconcile(actor, run_id))


@router.post(
    "/runs/{run_id}/replay",
    status_code=201,
    tags=["Execution"],
    response_model=views.RunView,
    response_model_exclude_unset=True,
    responses=views.duplicate(views.RunView),
)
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
        snapshot_event=body.snapshot_event,
        sandbox=True,
        fault=body.fault,
    )
    if not created:
        response.status_code = 200
    return describe_run(run)


@router.get(
    "/approvals",
    tags=["Governance"],
    response_model=list[views.ApprovalView],
    response_model_exclude_unset=True,
)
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


@router.get(
    "/approvals/{approval_id}",
    tags=["Governance"],
    response_model=views.ApprovalView,
    response_model_exclude_unset=True,
)
def approval(request: Request, actor: Principal, approval_id: Slug) -> Data:
    human(actor)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return describe_approval(approval_for(session, actor.tenant, approval_id))


@router.post(
    "/approvals/{approval_id}/decision",
    tags=["Governance"],
    response_model=views.RunView,
    response_model_exclude_unset=True,
)
def review(request: Request, actor: Principal, approval_id: Slug, body: DecisionInput) -> Data:
    return describe_run(commands(request).review(actor, approval_id, body))


@router.get(
    "/policy",
    tags=["Governance"],
    response_model=views.PolicyVersion,
    response_model_exclude_unset=True,
)
def policy(request: Request, actor: Principal) -> Data:
    human(actor)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        tenant = tenant_for(session, actor.tenant)
        return {"revision": tenant.revision, "policy": tenant.policy}


@router.get("/refund-budget", tags=["Governance"], response_model=budgets.BudgetReport)
def refund_budget(request: Request, actor: Principal) -> budgets.BudgetReport:
    """Read confirmed and unresolved CNY refund exposure for this workspace."""
    human(actor)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return budgets.report(session, tenant_for(session, actor.tenant))


@router.post("/policy/preview", tags=["Governance"], response_model=impact.Report)
def preview_policy(request: Request, actor: Principal, body: impact.Candidate) -> impact.Report:
    """Compare a policy with recent non-sandbox inputs as new requests, without side effects."""
    human(actor)
    return impact.preview(db_for(request), actor, body)


@router.put(
    "/policy",
    tags=["Governance"],
    response_model=views.PolicyVersion,
    response_model_exclude_unset=True,
)
def update_policy(request: Request, actor: Principal, body: PolicyUpdate) -> Data:
    tenant = commands(request).update_policy(
        actor, body.policy, body.revision, expected_hash=body.expected_hash
    )
    return {"revision": tenant.revision, "policy": tenant.policy}


@router.get(
    "/events",
    tags=["Audit"],
    response_model=list[views.AuditEvent],
    response_model_exclude_unset=True,
)
def events(
    request: Request,
    actor: Principal,
    run_id: Slug | None = None,
    after: int = Query(0, ge=0, le=9_223_372_036_854_775_807),
    limit: PageSize = 100,
    descending: bool = False,
    through: int | None = Query(default=None, ge=0, le=9_223_372_036_854_775_807),
    q: str | None = Query(
        default=None, min_length=1, max_length=128, pattern=r"^[^\x00-\x1f\x7f]+$"
    ),
    kind: list[Slug] | None = Query(default=None, max_length=48),
) -> list[Data]:
    """Sequence in (after, through]. Match q in metadata or any of the supplied kinds."""
    return fetch_events(
        db_for(request),
        actor,
        after,
        limit,
        run_id,
        descending=descending,
        through=through,
        search=q,
        kinds=kind,
    )


@router.get(
    "/events/stream",
    response_class=StreamingResponse,
    tags=["Audit"],
    responses={
        200: {
            "description": "SSE stream. Resume with Last-Event-ID or after. Events are audit (default), cursor (user accounts) or revoked.",
            "content": {"text/event-stream": {"schema": {"type": "string"}}},
        }
    },
)
async def stream(
    request: Request,
    actor: Principal,
    after: int = Query(0, ge=0, le=9_223_372_036_854_775_807),
    last_event_id: Annotated[str | None, Header()] = None,
    mode: Literal["audit", "cursor"] = "audit",
) -> StreamingResponse:
    if mode == "cursor":
        human(actor)
    if last_event_id and (
        not last_event_id.isascii()
        or not last_event_id.isdecimal()
        or len(last_event_id) > 19
        or int(last_event_id) > 2**63 - 1
    ):
        raise Problem("invalid_cursor", "Invalid event cursor", 400)
    cursor = max(after, int(last_event_id or 0))
    draining = request.app.state.draining
    db = db_for(request)

    async def generate() -> AsyncIterator[str]:
        nonlocal cursor
        yield "retry: 2000\n\n"
        idle = 0
        while not draining() and not await request.is_disconnected():
            try:
                current = await run_in_threadpool(authenticate, request)
                if current != actor:
                    return
            except Problem:
                yield "event: revoked\ndata: {}\n\n"
                return
            if mode == "cursor":
                latest = await run_in_threadpool(audit_sequence, db, actor)
                if latest > cursor:
                    cursor = latest
                    yield f"id: {cursor}\nevent: cursor\ndata: {{}}\n\n"
            else:
                batch = await run_in_threadpool(fetch_events, db, actor, cursor, 100)
                for event in batch:
                    if draining():
                        return
                    cursor = event["sequence"]
                    yield f"id: {cursor}\nevent: audit\ndata: {canonical(event)}\n\n"
                if len(batch) == 100:
                    continue
            idle += 1
            if idle % 20 == 0:
                yield ": keepalive\n\n"
            await asyncio.sleep(0.5)

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


@router.get(
    "/audit/verify",
    tags=["Audit"],
    response_model=views.AuditCheck,
    response_model_exclude_unset=True,
)
def audit_verify(
    request: Request,
    actor: Principal,
    sequence: int | None = Query(None, ge=1, le=2**63 - 1),
    event_hash: Hash | None = None,
) -> Data:
    """Verify the full chain. An optional (sequence, event_hash) must match the same scan."""
    human(actor)
    if (sequence is None) != (event_hash is None) or any(
        len(request.query_params.getlist(k)) > 1 for k in ("sequence", "event_hash")
    ):
        raise Problem(
            "audit.invalid_reference", "Supply one sequence and one event hash together", 422
        )
    expected = (
        SnapshotEvent(sequence=sequence, hash=event_hash)
        if sequence is not None and event_hash is not None
        else None
    )
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return verify_chain(session, actor.tenant, expected=expected)


@router.get(
    "/tokens",
    tags=["Identity"],
    response_model=list[views.TokenView],
    response_model_exclude_unset=True,
)
def tokens(
    request: Request,
    actor: Principal,
    kind: Literal["token", "session"] = "token",
    state: Literal["active", "expired", "revoked"] | None = None,
    q: str | None = Query(None, min_length=1, max_length=64),
    limit: int | None = Query(None, ge=1, le=200),
    offset: int = Query(0, ge=0, le=2**31 - 1),
) -> list[Data]:
    """List redacted credential metadata. OIDC sessions are an explicit opt-in."""
    actor.require(Role.ADMIN)
    now = now_ms()
    query = select(Credential).where(Credential.tenant == actor.tenant, Credential.kind == kind)
    if q:
        query = query.where(Credential.subject.icontains(q, autoescape=True))
    if state == "active":
        query = query.where(
            Credential.revoked_at.is_(None),
            or_(
                Credential.expires_at.is_(None),
                Credential.expires_at > now,
            ),
        )
    elif state == "expired":
        query = query.where(Credential.revoked_at.is_(None), Credential.expires_at <= now)
    elif state == "revoked":
        query = query.where(Credential.revoked_at.is_not(None))
    query = (
        query.order_by(Credential.created_at.desc(), Credential.id.desc())
        .offset(offset)
        .limit(limit)
    )
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return [
            {**describe_key(row), "current": row.id == actor.credential}
            for row in session.scalars(query)
        ]


@router.post(
    "/tokens",
    status_code=201,
    tags=["Identity"],
    response_model=views.IssuedToken,
    response_model_exclude_unset=True,
)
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


@router.delete("/tokens/{key_id}", status_code=204, tags=["Identity"])
def revoke_token(request: Request, actor: Principal, key_id: Slug) -> None:
    if actor.credential == key_id:
        raise Problem("own_credential", "Use another administrator to revoke this key")
    with db_for(request).transaction(write=True, tenant=actor.tenant) as session:
        revoke(session, actor, key_id)


@router.get(
    "/deliveries",
    tags=["Webhooks"],
    response_model=list[views.DeliveryView],
    response_model_exclude_unset=True,
)
def deliveries(
    request: Request,
    actor: Principal,
    limit: PageSize = 100,
    state: views.DeliveryState | None = None,
    before: int | None = Query(None, ge=1, le=2**63 - 1),
) -> list[Data]:
    actor.require(Role.ADMIN)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        query = (
            select(Delivery)
            .where(Delivery.tenant == actor.tenant)
            .order_by(Delivery.sequence.desc())
            .limit(limit)
        )
        if state is not None:
            query = query.where(Delivery.state == state)
        if before is not None:
            query = query.where(Delivery.sequence < before)
        return [describe_delivery(item) for item in session.scalars(query)]


@router.post(
    "/deliveries/{delivery_id}/retry",
    tags=["Webhooks"],
    response_model=views.DeliveryView,
    response_model_exclude_unset=True,
)
def retry_delivery(request: Request, actor: Principal, delivery_id: Slug) -> Data:
    with db_for(request).transaction(write=True, tenant=actor.tenant) as session:
        return redeliver(session, actor, delivery_id, config_for(request))


@router.get(
    "/evaluation-suite",
    tags=["Evaluations"],
    response_model=views.Suite,
    response_model_exclude_unset=True,
)
def suite(request: Request, actor: Principal) -> Data:
    human(actor)
    return {
        "models": evaluations.models_for(config_for(request), actor.tenant),
        "cases": [case.model_dump(mode="json") for case in evaluations.examples()],
        "policy": Policy().model_dump(),
    }


@router.post(
    "/evaluation-suite/preview",
    tags=["Evaluations"],
    response_model=list[suites.Case],
)
def preview_cases(actor: Principal, body: evaluations.SuiteDraft) -> list[Data]:
    """Validate and redact a case array without storing data or running a model."""
    human(actor)
    actor.require(Role.OPERATOR)
    return evaluations.preview(body)


@router.post("/evaluation-suite/from-run", tags=["Evaluations"], response_model=suites.Case)
def case_from_run(request: Request, actor: Principal, body: suites.FromRun) -> Data:
    """Preview an isolated, manually labelled case without saving or invoking a model."""
    return suites.from_run(db_for(request), actor, body)


@router.post(
    "/suites",
    tags=["Evaluations"],
    status_code=201,
    response_model=suites.Detail,
    responses=views.duplicate(suites.Detail),
)
def create_suite(
    request: Request, response: Response, actor: Principal, key: Key, body: suites.NewSuite
) -> Data:
    detail, created = suites.save(db_for(request), actor, key, body)
    if not created:
        response.status_code = 200
    return detail


@router.post(
    "/suites/{suite_id}/revisions",
    tags=["Evaluations"],
    status_code=201,
    response_model=suites.Detail,
    responses=views.duplicate(suites.Detail),
)
def revise_suite(
    request: Request,
    response: Response,
    actor: Principal,
    key: Key,
    suite_id: Slug,
    body: suites.Revise,
) -> Data:
    detail, created = suites.save(db_for(request), actor, key, body, suite_id)
    if not created:
        response.status_code = 200
    return detail


@router.get("/suites", tags=["Evaluations"], response_model=list[suites.Summary])
def saved_suites(
    request: Request,
    actor: Principal,
    limit: PageSize = 25,
    before: int | None = Query(None, ge=1, le=2**63 - 1),
) -> list[Data]:
    human(actor)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return suites.list_revisions(session, actor.tenant, limit, before)


@router.get(
    "/suites/{suite_id}/revisions", tags=["Evaluations"], response_model=list[suites.Summary]
)
def suite_versions(
    request: Request,
    actor: Principal,
    suite_id: Slug,
    limit: PageSize = 25,
    before: int | None = Query(None, ge=1, le=2**63 - 1),
) -> list[Data]:
    human(actor)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return suites.list_revisions(session, actor.tenant, limit, before, suite_id)


@router.get("/suites/{suite_id}", tags=["Evaluations"], response_model=suites.Detail)
def saved_suite(
    request: Request,
    actor: Principal,
    suite_id: Slug,
    revision: int | None = Query(None, ge=1, le=2_147_483_647),
) -> Data:
    human(actor)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        row = suites.lookup(session, actor.tenant, suite_id, revision)
        return suites.describe(row, detail=True)


@router.get(
    "/evaluations",
    tags=["Evaluations"],
    response_model=list[views.EvaluationView],
    response_model_exclude_unset=True,
)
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


@router.post(
    "/evaluations",
    status_code=202,
    tags=["Evaluations"],
    response_model=views.Report,
    response_model_exclude_unset=True,
    responses=views.duplicate(views.Report),
)
def compare(
    request: Request, response: Response, actor: Principal, key: Key, body: evaluations.Experiment
) -> Data:
    job, created = evaluations.queue(db_for(request), config_for(request), actor, key, body)
    if not created:
        response.status_code = 200
    return evaluations.view(job)


@router.get(
    "/evaluations/{evaluation_id}",
    tags=["Evaluations"],
    response_model=views.Report,
    response_model_exclude_unset=True,
)
def get_evaluation(request: Request, actor: Principal, evaluation_id: Slug) -> Data:
    human(actor)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return evaluations.view(evaluations.lookup(session, actor.tenant, evaluation_id))


@router.post(
    "/evaluations/{evaluation_id}/cancel",
    tags=["Evaluations"],
    response_model=views.Report,
    response_model_exclude_unset=True,
)
def cancel_evaluation(request: Request, actor: Principal, evaluation_id: Slug) -> Data:
    with db_for(request).transaction(write=True, tenant=actor.tenant) as session:
        return evaluations.view(evaluations.cancel(session, actor, evaluation_id))


@router.post(
    "/evaluations/{evaluation_id}/gate",
    tags=["Evaluations"],
    response_model=gates.GateResult,
)
def release_check(
    request: Request, actor: Principal, evaluation_id: Slug, body: gates.Criteria
) -> gates.GateResult:
    """Compare completed evidence with release thresholds without making a model call or publishing."""
    human(actor)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return gates.assess(session, actor.tenant, evaluation_id, body)


@router.get("/model-release", tags=["Governance"], response_model=release.ReleaseStatus)
def model_release(request: Request, actor: Principal) -> release.ReleaseStatus:
    """Inspect the effective remote planner admission decision for this workspace."""
    human(actor)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return release.inspect_release(
            session, config_for(request), tenant_for(session, actor.tenant)
        )


@router.post(
    "/evaluations/{evaluation_id}/release-pin", tags=["Evaluations"], response_model=ReleasePin
)
def propose_release(
    request: Request, actor: Principal, evaluation_id: Slug, body: ReleasePolicy
) -> ReleasePin:
    """Export a reviewed evidence proposal. This never changes a deployment or calls a model."""
    human(actor)
    actor.require(Role.ADMIN)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return release.create_pin(session, actor.tenant, evaluation_id, body)
