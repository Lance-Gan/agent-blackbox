"""State transitions and evidence shared by human commands, planner and worker."""

from dataclasses import dataclass

from sqlalchemy.orm import Session

from ..audit import event_body, record
from ..config import Settings
from ..domain import Data, Problem, Role, digest, now_ms
from ..identity import active_role
from ..schema import AgentSession, Event, Tenant
from . import sandbox
from .catalog import candidates, live_binding, profiles, same_object
from .contracts import (
    Binding,
    Candidate,
    Choice,
    Completed,
    Manifest,
    Pending,
    Review,
    SessionRequest,
    SessionSummary,
    SessionView,
    clean_message,
)

ACTIVE = ("queued", "running", "retrying", "awaiting_input", "awaiting_approval")


def protected(row: AgentSession) -> str:
    return digest(
        {
            k: getattr(row, k)
            for k in (
                "id",
                "tenant",
                "agent",
                "submitter",
                "credential",
                "request",
                "binding",
                "fingerprint",
                "deadline",
                "source",
                "replay",
                "history",
                "spent",
                "pending",
                "review",
                "reviewer_credential",
                "result",
                "status",
                "step",
                "model_calls",
            )
        }
    )


def emit(
    session: Session, row: AgentSession, kind: str, actor: str = "runtime", **data: object
) -> None:
    event = record(
        session,
        row.tenant,
        "runtime." + kind,
        actor,
        {
            **data,
            "session_id": row.id,
            "status": row.status,
            "step": row.step,
            "agent": row.agent,
            "sandbox": bool(row.source),
            "checkpoint": protected(row),
            "prior": digest(row.event_ids),
        },
    )
    row.event_ids = [*row.event_ids, event.sequence]
    row.updated_at = event.at


def integrity(session: Session, row: AgentSession) -> None:
    event = session.get(Event, (row.tenant, row.event_ids[-1])) if row.event_ids else None
    if (
        not event
        or event.hash != digest(event_body(event))
        or event.data.get("checkpoint") != protected(row)
        or event.data.get("prior") != digest(row.event_ids[:-1])
    ):
        raise Problem(
            "runtime.checkpoint_changed", "Session checkpoint does not match its audit event"
        )


def summary(row: AgentSession) -> SessionSummary:
    return SessionSummary.model_validate(
        {
            **{
                k: getattr(row, k)
                for k in (
                    "id",
                    "agent",
                    "submitter",
                    "status",
                    "step",
                    "created_at",
                    "updated_at",
                    "deadline",
                    "finished_at",
                    "error",
                    "spent",
                    "retries",
                    "source",
                )
            },
            "sandbox": row.source is not None,
            "model": row.request["model"],
            "objective": row.request["objective"],
            "target": row.request["target"],
            "count": len(row.history),
        }
    )


def describe(row: AgentSession) -> SessionView:
    state = State.load(row)
    return SessionView(
        **summary(row).model_dump(),
        request=state.request,
        binding=state.binding,
        fingerprint=row.fingerprint,
        history=state.history,
        pending=state.pending,
        review=Review.model_validate(row.review) if row.review else None,
        turn=state.turn() if row.status == "awaiting_input" else None,
        candidates=state.options() if row.status == "awaiting_input" else [],
        result=row.result,
        events=row.event_ids,
        recoveries=row.recoveries,
        model_calls=row.model_calls,
    )


def schedule(row: AgentSession, step: str, delay: int = 0, *, status: str = "running") -> None:
    row.step = step
    row.status = status
    row.due_at = now_ms() + delay
    row.lease, row.lease_until = None, 0
    row.attempt = 0
    row.error = None


def finish(row: AgentSession, status: str, reason: str | None = None) -> None:
    row.status = status
    row.error = reason
    row.finished_at = now_ms()
    row.lease, row.lease_until = None, 0
    if status == "succeeded":
        row.step = "done"
    elif row.review and row.review["state"] in ("pending", "approved") and row.step != "verify":
        row.review = {
            **row.review,
            "state": status if status in ("cancelled", "expired") else "invalidated",
        }


def check_limits(binding: Binding, history: list[Completed], spent: int) -> None:
    if len(history) >= binding.limits.steps:
        raise Problem("runtime.step_limit", "Session step budget exhausted")
    if spent >= binding.limits.units:
        raise Problem("runtime.unit_limit", "Session cost budget exhausted")


def authorize_proposal(
    request: SessionRequest,
    binding: Binding,
    history: list[Completed],
    spent: int,
    name: str,
    arguments: Data | None = None,
) -> tuple[Manifest, Candidate]:
    """Pure, shared policy precondition. This never grants access to a live adapter."""
    check_limits(binding, history, spent)
    option = next((c for c in candidates(request, binding, history) if c.tool == name), None)
    if option is None:
        raise Problem("runtime.tool_denied", "Proposal has no active capability", 403)
    if arguments is not None and not same_object(arguments, option.arguments):
        raise Problem(
            "runtime.arguments_changed", "Proposed arguments do not match authorized facts"
        )
    if spent + option.units > binding.limits.units:
        raise Problem("runtime.unit_limit", "Insufficient units for the operation")
    tool = next(spec for spec in binding.tools if spec.name == name)
    if option.effect == "write":
        grant = binding.profile.grant
        if tool.driver == "https-action" and request.target == name and name in grant.action_pins:
            return tool, option
        if (
            name != "inventory.reserve"
            or request.target != name
            or int(option.arguments["quantity"]) > grant.max_reservation
        ):
            raise Problem("runtime.quantity_limit", "Reservation exceeds the agent grant", 403)
        if int(option.arguments["quantity"]) > int(option.arguments["available"]):
            raise Problem("runtime.stock_insufficient", "Insufficient stock")
    return tool, option


@dataclass(frozen=True)
class State:
    row: AgentSession
    request: SessionRequest
    binding: Binding
    history: list[Completed]
    pending: Pending | None

    @classmethod
    def load(cls, row: AgentSession) -> "State":
        return cls(
            row,
            SessionRequest.model_validate(row.request),
            Binding.model_validate(row.binding),
            [Completed.model_validate(item) for item in row.history],
            Pending.model_validate(row.pending) if row.pending else None,
        )

    def options(self) -> list[Candidate]:
        return candidates(self.request, self.binding, self.history)

    def turn(self) -> str:
        return digest([self.row.id, self.row.fingerprint, self.row.history, self.row.event_ids[-1]])

    def review_hash(self, workspace: Tenant, expires: int) -> str:
        return digest(
            [
                "reservation-v1"
                if self.request.target == "inventory.reserve"
                else "record-change-v1",
                self.row.tenant,
                self.row.id,
                self.row.fingerprint,
                self.row.submitter,
                self.row.history,
                self.row.pending,
                workspace.revision,
                workspace.policy,
                expires,
            ]
        )

    def check_access(
        self,
        session: Session,
        settings: Settings,
        workspace: Tenant,
        *,
        approved: bool = False,
        lock: bool = False,
    ) -> None:
        row = self.row
        if row.source is not None or row.replay is not None:
            sandbox.checked(session, row)
            if approved or row.step == "apply":
                raise Problem("runtime.sandbox_only", "Live execution is not available in replay")
        if row.tenant != workspace.id or workspace.policy["suspended"]:
            raise Problem("runtime.suspended", "Workspace execution is paused")
        current = profiles(session, settings, row.tenant).get(row.agent)
        if not current or current != self.binding.profile or not current.grant.enabled:
            raise Problem("runtime.grant_changed", "The agent grant changed")
        envelope = live_binding(session, settings, row.tenant, current, self.request)
        if not same_object(envelope.model_dump(), row.binding) or row.fingerprint != digest(
            [row.request, row.binding]
        ):
            raise Problem("runtime.route_changed", "The pinned runtime or tool schema changed")
        demo = settings.mode == "demo" and row.tenant == "demo"
        if not (demo and row.credential is None) and (
            not row.credential
            or not active_role(
                session,
                row.credential,
                tenant=row.tenant,
                subject=row.submitter,
                role=Role.OPERATOR,
                agent=row.agent,
                lock=lock,
            )
        ):
            raise Problem(
                "runtime.actor_revoked", "Submitter authorization is no longer valid", 403
            )
        if approved:
            review = row.review
            if (
                not review
                or review["state"] != "approved"
                or not review.get("reviewer")
                or review["reviewer"] == row.submitter
                or review["fingerprint"] != self.review_hash(workspace, review["expires_at"])
            ):
                raise Problem("runtime.approval_changed", "Approval is missing or has changed")
            key = row.reviewer_credential
            if not (demo and key is None) and (
                not key
                or not active_role(
                    session,
                    key,
                    tenant=row.tenant,
                    subject=review["reviewer"],
                    role=Role.REVIEWER,
                    lock=lock,
                )
            ):
                raise Problem(
                    "runtime.reviewer_revoked", "Reviewer authorization is no longer valid", 403
                )
            if review["expires_at"] <= now_ms():
                raise Problem("runtime.approval_expired", "Approval expired")
        if row.deadline <= now_ms():
            raise Problem("runtime.deadline", "Session deadline exceeded")

    def limit(self) -> None:
        check_limits(self.binding, self.history, self.row.spent)

    def authorize(self, name: str, arguments: Data | None = None) -> tuple[Manifest, Candidate]:
        return authorize_proposal(
            self.request, self.binding, self.history, self.row.spent, name, arguments
        )

    def operation(self) -> tuple[Manifest, Pending]:
        if not self.pending:
            raise Problem("runtime.missing_proposal", "Missing proposal")
        spec, candidate = self.authorize(self.pending.tool, self.pending.arguments)
        if candidate.units != self.pending.units:
            raise Problem("runtime.arguments_changed", "Cost of the proposed tool changed")
        return spec, self.pending

    def propose(
        self,
        session: Session,
        choice: Choice,
        delay: int,
        *,
        arguments: Data | None = None,
        usage: Data | None = None,
        actor: str = "runtime",
        client_turn: str | None = None,
        client_hash: str | None = None,
    ) -> None:
        _, candidate = self.authorize(choice.tool, arguments)
        self.row.pending = Pending(
            tool=choice.tool,
            rationale=clean_message(choice.rationale, 240),
            arguments=candidate.arguments,
            units=candidate.units,
            created_at=now_ms(),
            usage=usage,
        ).model_dump()
        schedule(self.row, "invoke", delay)
        emit(
            session,
            self.row,
            "proposed",
            actor,
            proposal=self.row.pending,
            client_turn=client_turn,
            client_hash=client_hash,
        )
