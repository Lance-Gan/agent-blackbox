"""Application commands serialize per tenant and revalidate the current principal."""

from sqlalchemy import Select, select
from sqlalchemy.orm import Session

from ..config import Settings
from ..db import Database, check_capacity, tenant_for
from ..domain import Actor, DecisionInput, Problem, Role, digest, now_ms, scrub, uid
from ..identity import DEMO_AGENT, active_role, human
from ..schema import AgentSession, Event, Tenant
from ..simulation import SessionScenario
from . import sandbox
from .catalog import bind, profiles
from .contracts import Proposal, SessionRequest, SessionView
from .state import ACTIVE, State, describe, emit, finish, integrity, schedule


def visible(actor: Actor) -> Select[tuple[AgentSession]]:
    query = select(AgentSession).where(AgentSession.tenant == actor.tenant)
    if actor.agent:
        query = query.where(
            AgentSession.agent == actor.agent,
            AgentSession.submitter == actor.subject,
            AgentSession.source.is_(None),
        )
    return query


def session_for(
    session: Session, actor: Actor, session_id: str, *, lock: bool = False
) -> AgentSession:
    query = visible(actor).where(AgentSession.id == session_id)
    row = session.scalar(query.with_for_update() if lock else query)
    if not row:
        raise Problem("runtime.session_missing", "Session not found", 404)
    return row


def present(row: AgentSession, actor: Actor) -> SessionView:
    data = describe(row)
    if actor.agent and data.review:
        return data.model_copy(
            update={"review": data.review.model_copy(update={"reviewer": None, "comment": None})}
        )
    return data


def current(session: Session, actor: Actor, role: Role, settings: Settings) -> None:
    actor.require(role)
    if settings.mode == "demo" and actor.tenant == "demo" and actor.credential is None:
        return
    if not actor.credential or not active_role(
        session,
        actor.credential,
        tenant=actor.tenant,
        subject=actor.subject,
        role=role,
        agent=actor.agent,
        lock=True,
    ):
        raise Problem("runtime.actor_revoked", "Actor authorization expired", 403)


class Runtime:
    def __init__(self, db: Database, settings: Settings):
        self.db = db
        self.settings = settings

    def operator(self, actor: Actor) -> Actor:
        if self.settings.mode == "demo" and actor.tenant == "demo" and actor.credential is None:
            return DEMO_AGENT
        return actor

    def submit(self, actor: Actor, request: SessionRequest, key: str) -> tuple[SessionView, bool]:
        return self._start(actor, key, request=request)

    def fork(
        self, actor: Actor, source_id: str, scenario: SessionScenario, key: str
    ) -> tuple[SessionView, bool]:
        human(actor)
        actor.require(Role.OPERATOR)
        return self._start(actor, key, source_id=source_id, scenario=scenario)

    def _start(
        self,
        actor: Actor,
        key: str,
        *,
        request: SessionRequest | None = None,
        source_id: str | None = None,
        scenario: SessionScenario | None = None,
    ) -> tuple[SessionView, bool]:
        actor = self.operator(actor)
        actor.require(Role.OPERATOR)
        with self.db.transaction(write=True, tenant=actor.tenant) as session:
            workspace = tenant_for(session, actor.tenant, lock=True)
            current(session, actor, Role.OPERATOR, self.settings)
            return self.enqueue_locked(
                session,
                workspace,
                actor,
                key,
                request=request,
                source_id=source_id,
                scenario=scenario,
            )

    def enqueue_locked(
        self,
        session: Session,
        workspace: Tenant,
        actor: Actor,
        key: str,
        *,
        request: SessionRequest | None = None,
        source_id: str | None = None,
        scenario: SessionScenario | None = None,
    ) -> tuple[SessionView, bool]:
        """Called within a tenant transaction after current operator validation."""
        if actor.tenant != workspace.id:
            raise Problem("runtime.agent_denied", "Workspace mismatch", 403)
        source = None
        if scenario and source_id:
            source = session_for(session, actor, source_id)
            integrity(session, source)
            request = sandbox.request_for(source, scenario)
            request_hash = digest(["scenario-v1", source_id, scenario.model_dump()])
        elif request:
            request_hash = digest(request.model_dump())
            request = request.model_copy(update={"objective": scrub(request.objective)})
        else:
            raise Problem("simulation.invalid_request", "Missing scenario input", 422)
        if actor.agent and actor.agent != request.agent:
            raise Problem("agent_scope", "Credential is bound to another agent", 403)
        prior = session.scalar(
            select(AgentSession).where(
                AgentSession.tenant == actor.tenant,
                AgentSession.submitter == actor.subject,
                AgentSession.request_key == key,
            )
        )
        if prior:
            if (
                prior.request_hash != request_hash
                or prior.agent != request.agent
                or prior.source != source_id
            ):
                raise Problem("key_conflict", "Key already used for another session")
            return present(prior, actor), False
        if workspace.policy["suspended"]:
            raise Problem("runtime.suspended", "Execution is paused")
        profile = profiles(session, self.settings, actor.tenant).get(request.agent)
        if not profile:
            raise Problem("runtime.agent_denied", "No runtime grant for this agent", 403)
        binding = bind(self.settings, actor.tenant, profile, request)
        check_capacity(session, actor.tenant, self.settings.max_active_runs)
        at = now_ms()
        deadline = at + binding.limits.seconds * 1000
        interactive = request.model == "sdk"
        row = AgentSession(
            id=uid("ses"),
            tenant=actor.tenant,
            submitter=actor.subject,
            credential=actor.credential,
            agent=request.agent,
            source=source_id,
            request_hash=request_hash,
            request_key=key,
            request=request.model_dump(),
            binding=binding.model_dump(),
            fingerprint=digest([request.model_dump(), binding.model_dump()]),
            created_at=at,
            updated_at=at,
            due_at=deadline if interactive else at,
            deadline=deadline,
            step="plan",
            status="awaiting_input" if interactive else "queued",
        )
        branch = (
            sandbox.capture(session, row, source, binding, scenario)
            if source and scenario
            else None
        )
        session.add(row)
        # Insert with the complete immutable manifest before its FK-dependent branch.
        session.flush([row])
        emit(
            session,
            row,
            "started",
            actor.subject,
            request=row.request,
            fingerprint=row.fingerprint,
            limits=binding.limits.model_dump(),
            **({"branch": branch.model_dump()} if branch else {}),
        )
        return present(row, actor), True

    def propose(self, actor: Actor, session_id: str, proposal: Proposal) -> SessionView:
        actor = self.operator(actor)
        actor.require(Role.OPERATOR)
        with self.db.transaction(write=True, tenant=actor.tenant) as session:
            workspace = tenant_for(session, actor.tenant, lock=True)
            row = session_for(session, actor, session_id, lock=True)
            current(session, actor, Role.OPERATOR, self.settings)
            if (
                row.submitter != actor.subject
                or row.credential != actor.credential
                or row.request["model"] != "sdk"
            ):
                raise Problem("runtime.not_controller", "Not the submitting controller", 403)
            integrity(session, row)
            state = State.load(row)
            signed = digest(proposal.model_dump())
            if row.status != "awaiting_input" or state.turn() != proposal.turn:
                # An SDK may have lost the reply after a successful turn. Only identical
                # retries get the latest state, and never schedule the same tool twice.
                events = session.scalars(
                    select(Event).where(
                        Event.tenant == row.tenant,
                        Event.sequence.in_(row.event_ids),
                        Event.kind == "runtime.proposed",
                    )
                )
                if any(
                    e.data.get("client_hash") == signed
                    and e.data.get("client_turn") == proposal.turn
                    for e in events
                ):
                    return present(row, actor)
                raise Problem("runtime.stale_turn", "Planner turn no longer active")
            state.check_access(session, self.settings, workspace, lock=True)
            try:
                state.propose(
                    session,
                    proposal,
                    0,
                    arguments=proposal.arguments,
                    actor=actor.subject,
                    client_turn=proposal.turn,
                    client_hash=signed,
                )
            except Problem as exc:
                finish(row, "blocked", exc.code)
                emit(session, row, "blocked", actor.subject, reason=exc.code, proposal_hash=signed)
            return present(row, actor)

    def review(self, actor: Actor, session_id: str, decision: DecisionInput) -> SessionView:
        human(actor)
        actor.require(Role.REVIEWER)
        with self.db.transaction(write=True, tenant=actor.tenant) as session:
            workspace = tenant_for(session, actor.tenant, lock=True)
            row = session_for(session, actor, session_id, lock=True)
            current(session, actor, Role.REVIEWER, self.settings)
            if row.submitter == actor.subject:
                raise Problem("separation_of_duties", "Independent reviewer required", 403)
            integrity(session, row)
            state = State.load(row)
            review = row.review
            if (
                row.status != "awaiting_approval"
                or not review
                or review["state"] != "pending"
                or review["fingerprint"] != decision.fingerprint
            ):
                raise Problem("runtime.approval_changed", "Review evidence has changed")
            if now_ms() >= min(row.deadline, review["expires_at"]):
                raise Problem("runtime.approval_expired", "Review deadline passed")
            approved = decision.decision == "approve"
            if approved:
                state.check_access(session, self.settings, workspace, lock=True)
                if review["fingerprint"] != state.review_hash(workspace, review["expires_at"]):
                    raise Problem(
                        "runtime.approval_changed", "Workspace policy or execution evidence changed"
                    )
            row.review = {
                **review,
                "state": "approved" if approved else "rejected",
                "comment": scrub(decision.comment),
                "reviewer": actor.subject,
                "decided_at": now_ms(),
            }
            row.reviewer_credential = actor.credential
            if approved:
                schedule(row, "apply")
            else:
                finish(row, "rejected", "runtime.rejected")
            emit(
                session,
                row,
                "approved" if approved else "rejected",
                actor.subject,
                review=row.review,
            )
            return describe(row)

    def cancel(self, actor: Actor, session_id: str) -> SessionView:
        actor = self.operator(actor)
        actor.require(Role.OPERATOR)
        with self.db.transaction(write=True, tenant=actor.tenant) as session:
            tenant_for(session, actor.tenant, lock=True)
            row = session_for(session, actor, session_id, lock=True)
            current(session, actor, Role.OPERATOR, self.settings)
            if row.status not in ACTIVE or row.step == "verify":
                raise Problem(
                    "runtime.not_cancellable", "Session is final or a write already committed"
                )
            integrity(session, row)
            finish(row, "cancelled", "runtime.cancelled")
            emit(session, row, "cancelled", actor.subject)
            return present(row, actor)
