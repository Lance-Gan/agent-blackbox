"""Simulation Lab: point-in-time previews, executable branches and bounded result comparison."""

from typing import Annotated, Literal, cast

from fastapi import APIRouter, Query, Request, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from . import contracts as views
from .db import tenant_for
from .domain import (
    Contract,
    Data,
    Fault,
    Intent,
    Policy,
    Problem,
    Role,
    Slug,
    Snapshot,
    Status,
    Tool,
    Verdict,
    digest,
)
from .evidence import captured_snapshot
from .identity import human
from .local_model import LocalPlanner
from .policy import decide, preflight, simulate
from .readside import visible_run
from .routes import Key, Principal, commands, db_for, router
from .runtime.api import runtime
from .runtime.contracts import SessionStatus
from .runtime.state import integrity
from .schema import AgentSession, Event, Run, SimulationBranch
from .simulation import (
    BranchInfo,
    Family,
    OrderScenario,
    SessionScenario,
    Thresholds,
    branch_for,
    info,
    order_rules,
)

simulation_router = APIRouter(
    prefix="/v1/simulations",
    tags=["Simulation Lab"],
    dependencies=router.dependencies,
    responses=views.ERRORS,
)


class OrderPreview(Contract):
    revision: int
    policy_hash: str
    limits: Thresholds
    proposal: Tool
    verdict: Verdict
    rule: str
    impact: Data | None


class Preview(Contract):
    baseline: OrderPreview
    candidate: OrderPreview
    snapshot: Snapshot
    input_hash: str
    writes: Literal[0] = 0


def preview(
    intent: Intent, snap: Snapshot, rules: Policy, live: Policy, model: str, version: int
) -> OrderPreview:
    proposal, _ = LocalPlanner(model).plan(intent, snap)
    decision = decide(intent, snap, proposal, rules, version, "sandbox", "preview")
    guard = preflight(intent, live)
    verdict = Verdict.DENY if guard else decision.verdict
    auto, hard = rules.limits_for(intent.agent)
    return OrderPreview(
        revision=version,
        policy_hash=digest(rules.model_dump()),
        limits=Thresholds(auto_limit_cents=auto, hard_limit_cents=hard),
        proposal=proposal.tool,
        verdict=verdict,
        rule=guard or decision.rule,
        impact=simulate(intent, snap)
        if verdict != Verdict.DENY and intent.tool == Tool.REFUND
        else None,
    )


@simulation_router.post("/orders/{source}/preview")
def preview_order(request: Request, actor: Principal, source: Slug, body: OrderScenario) -> Preview:
    """Compare today's local-v2 policy baseline with hypothetical rules on the same input. No scheduling."""
    human(actor)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        run = visible_run(session, actor, source)
        workspace = tenant_for(session, actor.tenant)
        intent = Intent.model_validate(run.intent)
        snap = captured_snapshot(session, run, body.event)
        candidate = order_rules(workspace, intent, body)
        live = Policy.model_validate(workspace.policy)
        changed = (
            snap.model_copy(update={"state": "frozen"})
            if body.fault == Fault.ORDER_FROZEN
            else snap
        )
        return Preview(
            baseline=preview(intent, snap, live, live, "local-v2", workspace.revision),
            candidate=preview(intent, changed, candidate, live, body.model, workspace.revision),
            snapshot=snap,
            input_hash=digest([intent.model_dump(), snap.model_dump()]),
        )


class BranchView(BranchInfo):
    agent: str
    subject: str
    target: str
    resource: str
    status: Status | SessionStatus
    reason: str | None
    verdict: Verdict | None
    proposal: str | None
    verified: bool
    finished_at: int | None
    retries: int
    recoveries: int
    calls: list[str]
    units: int | None
    limits: Data
    result: Data | None


class BranchDetail(BranchView):
    configuration: Data
    has_snapshot: bool


def project(
    row: SimulationBranch, run: Run | None, agent: AgentSession | None, recoveries: int
) -> BranchView:
    branch = info(row)
    settings = row.configuration["settings"]
    if agent is not None and agent.source == branch.source and row.kind == "session":
        result = agent.result
        return BranchView(
            **branch.model_dump(),
            agent=agent.agent,
            subject=agent.submitter,
            target=agent.request["target"],
            resource=str(agent.request["inputs"].get("sku") or agent.request["target"]),
            status=cast(SessionStatus, agent.status),
            reason=agent.error,
            proposal=(agent.pending or {}).get("tool")
            or (agent.history[-1]["tool"] if agent.history else None),
            verdict=Verdict.DENY
            if agent.status == "blocked"
            else Verdict.APPROVAL
            if agent.request["target"] == "inventory.reserve" and agent.step in {"verify", "done"}
            else Verdict.ALLOW
            if agent.status == "succeeded"
            else None,
            verified=agent.status == "succeeded" and result is not None,
            finished_at=agent.finished_at,
            retries=agent.retries,
            recoveries=agent.recoveries,
            calls=[c["tool"] for c in agent.history],
            units=agent.spent,
            limits=settings["limits"],
            result=result,
        )
    if (
        run
        and run.sandbox
        and run.target == "sandbox"
        and run.source_run == branch.source
        and branch.kind == "order"
    ):
        decision = run.decision or {}
        rules = Policy.model_validate(settings["policy"])
        auto, hard = rules.limits_for(run.intent["agent"])
        verified = (
            run.status == Status.SUCCEEDED
            and run.output is not None
            and (run.intent["tool"] == Tool.LOOKUP or run.output.get("verified") is True)
        )
        return BranchView(
            **branch.model_dump(),
            agent=run.intent["agent"],
            subject=run.submitter,
            target=run.intent["tool"],
            resource=run.intent["order_id"],
            status=Status(run.status),
            reason=run.error or decision.get("rule"),
            verdict=Verdict.DENY if run.status == Status.BLOCKED else decision.get("verdict"),
            proposal=(run.proposal or {}).get("tool"),
            verified=verified,
            finished_at=run.finished_at,
            retries=run.retries,
            recoveries=recoveries,
            calls=[],
            units=None,
            limits={"auto_limit_cents": auto, "hard_limit_cents": hard},
            result=run.simulation if run.intent["tool"] == Tool.REFUND else run.output,
        )
    raise Problem("simulation.integrity", "Execution does not match the recorded branch")


def branch_detail(session: Session, tenant: str, child: str) -> BranchDetail:
    row = branch_for(session, tenant, child)
    if not row:
        raise Problem("simulation.missing", "No such simulation in this workspace", 404)
    order = agent = None
    recoveries = 0
    has_snapshot = False
    if row.run_id:
        # A branch inherits run.snapshot at enqueue time. It can only be re-forked
        # once that value is part of its own committed history.
        has_snapshot = bool(
            session.scalar(
                select(
                    select(Event.sequence)
                    .where(
                        Event.tenant == tenant,
                        Event.run_id == row.run_id,
                        Event.kind == "order.read",
                    )
                    .exists()
                )
            )
        )
        order = session.scalar(select(Run).where(Run.tenant == tenant, Run.id == row.run_id))
        recoveries = (
            session.scalar(
                select(func.count())
                .select_from(Event)
                .where(
                    Event.tenant == tenant,
                    Event.run_id == row.run_id,
                    Event.kind == "lease.recovered",
                )
            )
            or 0
        )
    elif row.session_id:
        agent = session.scalar(
            select(AgentSession).where(
                AgentSession.tenant == tenant, AgentSession.id == row.session_id
            )
        )
        if agent:
            integrity(session, agent)
            reads = {spec["name"] for spec in agent.binding["tools"] if spec["effect"] == "read"}
            has_snapshot = any(call["tool"] in reads for call in agent.history)
    return BranchDetail(
        has_snapshot=has_snapshot,
        **project(row, order, agent, recoveries).model_dump(),
        configuration=row.configuration,
    )


@simulation_router.get("")
def branches(
    request: Request,
    actor: Principal,
    kind: Family | None = None,
    root: Slug | None = None,
    source: Slug | None = None,
    limit: Annotated[int, Query(ge=1, le=60)] = 20,
    offset: Annotated[int, Query(ge=0, le=1_000_000)] = 0,
) -> list[BranchView]:
    human(actor)
    b = SimulationBranch
    recovery = (
        select(func.count())
        .select_from(Event)
        .where(
            Event.tenant == actor.tenant, Event.run_id == b.run_id, Event.kind == "lease.recovered"
        )
        .correlate(b)
        .scalar_subquery()
    )
    query = (
        select(b, Run, AgentSession, recovery)
        .select_from(b)
        .outerjoin(Run, (Run.tenant == b.tenant) & (Run.id == b.run_id))
        .outerjoin(
            AgentSession, (AgentSession.tenant == b.tenant) & (AgentSession.id == b.session_id)
        )
        .where(b.tenant == actor.tenant)
    )
    if kind:
        query = query.where(b.kind == kind)
    if source:
        query = query.where(b.source == source)
    if root:
        query = query.where(b.root == root)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return [
            project(*result)
            for result in session.execute(
                query.order_by(b.created_at.desc(), b.id.desc()).limit(limit).offset(offset)
            ).tuples()
        ]


@simulation_router.get("/{child}")
def get_branch(request: Request, actor: Principal, child: Slug) -> BranchDetail:
    human(actor)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        return branch_detail(session, actor.tenant, child)


@simulation_router.post(
    "/orders/{source}", status_code=201, responses=views.duplicate(BranchDetail)
)
def fork_order(
    request: Request,
    response: Response,
    actor: Principal,
    source: Slug,
    key: Key,
    body: OrderScenario,
) -> BranchDetail:
    human(actor)
    actor.require(Role.OPERATOR)
    with db_for(request).transaction(tenant=actor.tenant) as session:
        run = visible_run(session, actor, source)
        intent = Intent.model_validate(run.intent)
        if body.fault == Fault.VERIFY_MISMATCH and intent.tool != Tool.REFUND:
            raise Problem("simulation.no_receipt", "Receipt faults require a refund", 422)
    child, created = commands(request).submit(
        actor, intent, key, sandbox=True, source_run=run.id, scenario=body
    )
    if not created:
        response.status_code = 200
    return get_branch(request, actor, child.id)


@simulation_router.post(
    "/sessions/{source}", status_code=201, responses=views.duplicate(BranchDetail)
)
def fork_session(
    request: Request,
    response: Response,
    actor: Principal,
    source: Slug,
    key: Key,
    body: SessionScenario,
) -> BranchDetail:
    child, created = runtime(request).fork(actor, source, body, key)
    if not created:
        response.status_code = 200
    return get_branch(request, actor, child.id)
