"""Immutable simulation lineage and sandbox-only, version-pinned policy choices."""

from typing import Literal, Self, cast

from pydantic import Field, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from .audit import event_body
from .domain import (
    AgentGrant,
    Contract,
    Data,
    Fault,
    Hash,
    Intent,
    Money,
    Policy,
    Problem,
    Slug,
    SnapshotEvent,
    digest,
    scrub,
)
from .ports import Refused
from .schema import Event, Run, SimulationBranch, Tenant

Model = Literal["local-v1", "local-v2"]
Family = Literal["order", "session"]
SessionFault = Literal["none", "timeout_once", "timeout_always", "lease_loss", "verify_mismatch"]


class Thresholds(Contract):
    """Workspace ceilings for one hypothetical refund. Other workspace rules are inherited."""

    auto_limit_cents: Money
    hard_limit_cents: Money

    @model_validator(mode="after")
    def ordered(self) -> Self:
        if self.auto_limit_cents > self.hard_limit_cents:
            raise ValueError("Auto limit exceeds hard limit")
        return self


class Scenario(Contract):
    label: str = Field(min_length=1, max_length=64)
    event: SnapshotEvent
    model: Model = "local-v2"
    revision: int = Field(ge=0, lt=2**31, strict=True)

    def safe_label(self) -> str:
        return scrub(self.label)[:64] or "Simulation"


class OrderScenario(Scenario):
    fault: Fault = Fault.NONE
    thresholds: Thresholds | None = None
    agent_grant: AgentGrant | None = None


class SessionParameters(Contract):
    fault: SessionFault = "none"
    max_steps: int | None = Field(default=None, ge=1, le=16, strict=True)
    max_units: int | None = Field(default=None, ge=1, le=1000, strict=True)
    available: int | None = Field(default=None, ge=0, le=1_000_000, strict=True)


class SessionScenario(Scenario, SessionParameters):
    pass


class BranchInfo(Contract):
    id: Slug
    kind: Family
    root: Slug
    source: Slug
    depth: int
    event: SnapshotEvent
    label: str
    model: Model
    fault: str
    revision: int
    fingerprint: Hash
    input_hash: Hash
    created_at: int


def identity(row: SimulationBranch) -> Data:
    return {
        "tenant": row.tenant,
        "id": row.id,
        "kind": row.kind,
        "source": row.source,
        "root": row.root,
        "depth": row.depth,
        "sequence": row.event_sequence,
        "event": row.event_hash,
        "configuration": row.configuration,
        "created_at": row.created_at,
    }


def info(row: SimulationBranch) -> BranchInfo:
    if digest(identity(row)) != row.fingerprint:
        raise Problem("simulation.integrity", "Branch manifest no longer matches its fingerprint")
    config = row.configuration
    return BranchInfo(
        id=row.id,
        kind=cast(Family, row.kind),
        root=row.root,
        source=row.source,
        depth=row.depth,
        event=SnapshotEvent(sequence=row.event_sequence, hash=row.event_hash),
        fingerprint=row.fingerprint,
        created_at=row.created_at,
        label=config["label"],
        model=config["model"],
        fault=config["fault"],
        revision=config["revision"],
        input_hash=config["input_hash"],
    )


def branch_for(session: Session, tenant: str, child: str) -> SimulationBranch | None:
    return session.scalar(
        select(SimulationBranch).where(
            SimulationBranch.tenant == tenant, SimulationBranch.id == child
        )
    )


def track(
    session: Session,
    *,
    tenant: str,
    child: str,
    kind: Family,
    source: str,
    scenario: OrderScenario | SessionScenario,
    input_hash: str,
    settings: Data,
    created_at: int,
) -> BranchInfo:
    parent = branch_for(session, tenant, source)
    root = source
    depth = 1
    if parent:
        previous = info(parent)
        if previous.kind != kind or previous.depth >= 32:
            raise Problem("simulation.depth", "Invalid parent or maximum branch depth reached", 422)
        root, depth = previous.root, previous.depth + 1
    config = {
        **scenario.model_dump(mode="json", exclude={"event"}),
        "label": scenario.safe_label(),
        "input_hash": input_hash,
        "settings": settings,
    }
    row = SimulationBranch(
        tenant=tenant,
        id=child,
        source=source,
        root=root,
        depth=depth,
        kind=kind,
        run_id=child if kind == "order" else None,
        session_id=child if kind == "session" else None,
        event_sequence=scenario.event.sequence,
        event_hash=scenario.event.hash,
        configuration=config,
        created_at=created_at,
    )
    row.fingerprint = digest(identity(row))
    session.add(row)
    return info(row)


def order_rules(workspace: Tenant, intent: Intent, scenario: OrderScenario) -> Policy:
    if scenario.revision != workspace.revision:
        raise Problem("simulation.stale", "The workspace policy changed. Refresh the preview.")
    if workspace.policy["suspended"]:
        raise Problem("runtime.suspended", "Workspace execution is paused")
    data = Policy.model_validate(workspace.policy).model_dump()
    if scenario.thresholds:
        data.update(scenario.thresholds.model_dump())
    if scenario.agent_grant:
        if intent.agent not in data["allowed_agents"]:
            raise Problem("agent.not_allowed", "Agent is not authorized", 403)
        data["agent_grants"][intent.agent] = scenario.agent_grant.model_dump()
    return Policy.model_validate(data)


def policy_for(session: Session, run: Run, workspace: Tenant) -> tuple[Policy, int]:
    """Never let a live run consume experimental policy data. Legacy sandboxes keep current rules."""
    if not run.sandbox or not run.source_run:
        return Policy.model_validate(workspace.policy), workspace.revision
    if run.target != "sandbox":
        raise Refused("simulation.integrity")
    branch = branch_for(session, run.tenant, run.id)
    queued = session.scalar(
        select(Event)
        .where(Event.tenant == run.tenant, Event.run_id == run.id, Event.kind == "run.queued")
        .order_by(Event.sequence)
        .limit(1)
    )
    if not queued or queued.hash != digest(event_body(queued)):
        raise Refused("simulation.integrity")
    if not branch and "branch" not in queued.data and run.model == "local-v2":
        return Policy.model_validate(workspace.policy), workspace.revision
    try:
        if (
            not branch
            or branch.kind != "order"
            or branch.source != run.source_run
            or info(branch).model_dump() != queued.data.get("branch")
            or run.intent != queued.data.get("input")
            or run.model != branch.configuration["model"]
            or run.fault != branch.configuration["fault"]
        ):
            raise Refused("simulation.integrity")
        settings = branch.configuration["settings"]
        if not run.snapshot or digest([run.intent, run.snapshot]) != settings["execution_hash"]:
            raise Refused("simulation.integrity")
        return Policy.model_validate(settings["policy"]), branch.configuration["revision"]
    except (KeyError, ValueError, Problem, TypeError) as exc:
        raise Refused("simulation.integrity") from exc
