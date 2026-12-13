"""Lease fenced plan → tool → observation loop. No network I/O holds a row lock."""

import logging
from dataclasses import dataclass

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..config import Settings
from ..db import Database, tenant_for
from ..domain import Data, Problem, now_ms, uid
from ..ports import Refused, Transient
from ..schema import AgentSession, Tenant
from . import actions, gateway, sandbox
from .adapters import Planner, Reader, local_choice
from .catalog import validate_values
from .contracts import Choice, Completed, Review, Values
from .state import ACTIVE, State, emit, finish, integrity, schedule

log = logging.getLogger(__name__)


class LeaseLost(Exception):
    pass


@dataclass(frozen=True)
class Prepared:
    choice: Choice | None = None
    usage: Data | None = None
    output: Values | None = None


class Executor:
    def __init__(
        self,
        db: Database,
        config: Settings,
        *,
        planner: Planner | None = None,
        reader: Reader | None = None,
        writer: actions.Actions | None = None,
    ):
        self.db = db
        self.config = config
        self.planner = planner
        self.reader = reader
        self.writer = writer

    def claim(self) -> AgentSession | None:
        now = now_ms()
        with self.db.transaction(write=True) as session:
            row = session.scalar(
                select(AgentSession)
                .where(
                    AgentSession.status.in_(ACTIVE),
                    or_(
                        AgentSession.due_at <= now,
                        (AgentSession.step != "verify") & (AgentSession.deadline <= now),
                    ),
                    AgentSession.lease_until <= now,
                )
                .order_by(AgentSession.due_at, AgentSession.created_at, AgentSession.id)
                .limit(1)
                .with_for_update(skip_locked=True)
            )
            if not row:
                return None
            try:
                integrity(session, row)
            except Problem as exc:
                finish(row, "blocked", exc.code)
                emit(session, row, "blocked", reason=exc.code)
                return row
            if row.step != "verify" and (
                row.deadline <= now or row.status in ("awaiting_input", "awaiting_approval")
            ):
                reason = (
                    "runtime.approval_expired"
                    if row.status == "awaiting_approval"
                    else "runtime.deadline"
                )
                finish(row, "expired", reason)
                emit(session, row, "expired", reason=reason)
                return row
            resumed = row.lease is not None
            row.attempt += 1
            row.lease = uid("lease")
            row.lease_until = now + self.config.lease_ms
            if resumed:
                row.recoveries += 1
                emit(session, row, "recovered", attempt=row.attempt)
            if row.attempt > self.config.max_attempts:
                status = (
                    "needs_reconciliation"
                    if row.step == "verify" and actions.external(row)
                    else "failed"
                )
                finish(row, status, "runtime.attempt_limit")
                emit(session, row, status, reason=row.error)
            elif row.step == "plan" and row.request["model"] == "remote":
                # Reserve a provider round before network I/O, including abandoned calls.
                if row.model_calls >= row.binding["limits"]["steps"]:
                    finish(row, "blocked", "runtime.model_limit")
                    emit(session, row, "blocked", reason=row.error)
                else:
                    row.model_calls += 1
                    emit(session, row, "model_requested", round=row.model_calls)
            return row

    @staticmethod
    def locked(session: Session, claim: AgentSession) -> AgentSession:
        row = session.scalar(
            select(AgentSession)
            .where(AgentSession.tenant == claim.tenant, AgentSession.id == claim.id)
            .with_for_update()
        )
        if not row or not claim.lease or row.lease != claim.lease or row.lease_until <= now_ms():
            raise LeaseLost
        return row

    def _prepare(self, claim: AgentSession) -> Prepared:
        if claim.step == "verify" and actions.external(claim):
            # Refresh the evidence, even when original submitter/reviewer credentials have expired.
            with self.db.transaction(tenant=claim.tenant) as session:
                integrity(session, claim)
                change = actions.prepare(State.load(claim), self.config)
                actions.recorded(session, claim, change)
            if claim.lease_until <= now_ms():
                raise LeaseLost
            return Prepared(output=self._writer().receipt(change))
        if claim.step not in ("plan", "invoke"):
            return Prepared()
        state = State.load(claim)
        with self.db.transaction(tenant=claim.tenant) as session:
            integrity(session, claim)
            state.check_access(session, self.config, tenant_for(session, claim.tenant))
            state.limit()
        if claim.lease_until <= now_ms():
            raise LeaseLost
        if claim.step == "plan":
            options = state.options()
            if not options:
                raise Problem("runtime.no_candidate", "No available tool")
            if state.request.model == "remote":
                if not self.planner:
                    raise Problem("runtime.model_disabled", "Remote planner unavailable")
                choice, usage = self.planner.choose(
                    state.request, options, state.history, state.binding.tools
                )
                return Prepared(choice=choice, usage=usage)
            if state.request.model == "sdk":
                raise Problem("runtime.stale_turn", "SDK session expects a proposal")
            return Prepared(choice=local_choice(state.request, options, state.history))
        spec, proposal = state.operation()
        if claim.source is not None or claim.replay is not None:
            # Never reach a deployment adapter, even for historical remote tools.
            return Prepared()
        if spec.driver == "https-action" and spec.effect == "write":
            return Prepared()
        if spec.driver != "native":
            if not self.reader or spec.effect != "read":
                raise Problem("runtime.tool_denied", "Read-only adapter required")
            output = self.reader.read(claim.id, spec, proposal.arguments)
            validate_values(spec.outputs, output)
            return Prepared(output=output)
        return Prepared()

    def _observe(self, session: Session, state: State, output: Values) -> None:
        row = state.row
        spec, pending = state.operation()
        validate_values(spec.outputs, output)
        completed = Completed(**pending.model_dump(), output=output, finished_at=now_ms())
        row.history = [*row.history, completed.model_dump()]
        row.pending = None
        row.spent += spec.units
        if spec.name == state.request.target:
            row.result = output
            finish(row, "succeeded")
            emit(session, row, "succeeded", observation=completed.model_dump(), spent=row.spent)
            return
        if (
            len(row.history) >= state.binding.limits.steps
            or row.spent >= state.binding.limits.units
        ):
            reason = (
                "runtime.step_limit"
                if len(row.history) >= state.binding.limits.steps
                else "runtime.unit_limit"
            )
            finish(row, "blocked", reason)
            emit(
                session,
                row,
                "blocked",
                reason=reason,
                observation=completed.model_dump(),
                spent=row.spent,
            )
            return
        if state.request.model == "sdk":
            schedule(row, "plan", status="awaiting_input")
            row.due_at = row.deadline
        else:
            schedule(row, "plan", self.config.step_delay_ms)
        emit(session, row, "observed", observation=completed.model_dump(), spent=row.spent)

    def _apply(self, session: Session, workspace: Tenant, state: State, prepared: Prepared) -> None:
        row = state.row
        replay = (
            sandbox.checked(session, row)
            if row.source is not None or row.replay is not None
            else None
        )
        if row.step == "verify":
            # Committed operations must be reconciled even after the deadline or token expiry.
            spec, pending = state.operation()
            if actions.external(row):
                actions.recorded(session, row, actions.prepare(state, self.config))
                if prepared.output is None:
                    raise Problem("runtime.receipt_invalid", "No confirmed receipt")
                self._observe(session, state, prepared.output)
                return
            if replay:
                expected = gateway.project(row.id, spec, pending)
                self._observe(session, state, sandbox.receipt(session, row, expected, replay))
                return
            self._observe(session, state, gateway.receipt(session, row, pending))
            return
        writing = row.step == "apply"
        state.check_access(session, self.config, workspace, approved=writing, lock=True)
        if row.step == "plan" and prepared.choice:
            if (
                replay
                and replay.scenario.fault == "lease_loss"
                and row.attempt == 1
                and not row.history
            ):
                row.lease_until = min(row.lease_until, now_ms() + 500)
                emit(session, row, "lease_lost", expires_at=row.lease_until)
                return
            state.propose(session, prepared.choice, self.config.step_delay_ms, usage=prepared.usage)
            return
        spec, pending = state.operation()
        if row.step == "invoke":
            if spec.effect == "read":
                output = prepared.output
                if replay:
                    output = sandbox.read(
                        replay, pending, first=not row.history, attempt=row.attempt
                    )
                elif spec.driver == "native":
                    output = gateway.read_native(
                        session, row.tenant, pending.tool, pending.arguments
                    )
                if output is None:
                    raise Problem("runtime.response_mismatch", "Tool returned no observation")
                self._observe(session, state, output)
                return
            if replay:
                result = gateway.project(row.id, spec, pending)
                schedule(row, "verify", self.config.step_delay_ms)
                emit(
                    session,
                    row,
                    "simulated",
                    would_require_approval=True,
                    receipt=result,
                    proposal=row.pending,
                )
                return
            expires = min(row.deadline, now_ms() + workspace.policy["approval_ttl_seconds"] * 1000)
            row.review = Review(
                fingerprint=state.review_hash(workspace, expires),
                expires_at=expires,
                state="pending",
            ).model_dump()
            schedule(row, "approval", status="awaiting_approval")
            row.due_at = expires
            emit(
                session,
                row,
                "approval_requested",
                review=row.review,
                proposal=row.pending,
                projected=gateway.project(row.id, spec, pending),
            )
            return
        if writing and spec.effect == "write" and spec.driver == "native":
            gateway.reserve(session, row, pending)
            schedule(row, "verify", self.config.step_delay_ms)
            emit(session, row, "committed", tool=spec.name, operation_id=row.id)
            # Waiting on the stock or audit head lock can consume the original authorization.
            # Revalidate *inside* the transaction, rolling back both stock and receipt on failure.
            state.check_access(session, self.config, workspace, approved=True, lock=True)
            return
        raise Problem("runtime.invalid_step", "Unsupported execution transition")

    def _writer(self) -> actions.Actions:
        if not self.writer or self.writer.endpoint != (
            self.config.runtime_actions_url or ""
        ).rstrip("/"):
            raise Problem("runtime.dispatch_disabled", "Action adapter is unavailable")
        return self.writer

    def _dispatch(self, claim: AgentSession) -> None:
        """Only the process that committed the fence may send. Recovery always reads."""
        with self.db.transaction(tenant=claim.tenant, write=True) as session:
            workspace = tenant_for(session, claim.tenant, lock=True)
            row = self.locked(session, claim)
            if row.step != "apply":
                raise LeaseLost
            integrity(session, row)
            state = State.load(row)
            state.check_access(session, self.config, workspace, approved=True, lock=True)
            change = actions.prepare(state, self.config)
            writer = self._writer()
            actions.reserve(session, row, change)
            session.flush()
            state.check_access(session, self.config, workspace, approved=True, lock=True)
            if claim.lease_until <= now_ms():
                raise LeaseLost
        # A stalled commit or a revoked grant must not permit stale execution.
        with self.db.transaction(tenant=claim.tenant, write=True) as session:
            workspace = tenant_for(session, claim.tenant, lock=True)
            row = self.locked(session, claim)
            integrity(session, row)
            actions.recorded(session, row, change)
            State.load(row).check_access(session, self.config, workspace, approved=True, lock=True)
        if claim.lease_until <= now_ms():
            raise LeaseLost
        if change.payload["expires_at"] <= now_ms():
            raise Problem("runtime.approval_expired", "Approval expired before dispatch")
        try:
            writer.send(change)
            outcome = "dispatch_acknowledged"
        except (Refused, Transient):
            outcome = "dispatch_uncertain"
        with self.db.transaction(tenant=claim.tenant, write=True) as session:
            tenant_for(session, claim.tenant, lock=True)
            row = self.locked(session, claim)
            integrity(session, row)
            actions.recorded(session, row, change)
            schedule(row, "verify", self.config.step_delay_ms)
            emit(
                session,
                row,
                outcome,
                operation_id=row.id,
                request_hash=change.payload["request_hash"],
            )
            if claim.lease_until <= now_ms():
                raise LeaseLost

    def process(self, claim: AgentSession) -> None:
        if not claim.lease or claim.lease_until <= now_ms():
            return
        try:
            if claim.step == "apply" and actions.external(claim):
                self._dispatch(claim)
                return
            prepared = self._prepare(claim)
            with self.db.transaction(tenant=claim.tenant, write=True) as session:
                workspace = tenant_for(session, claim.tenant, lock=True)
                row = self.locked(session, claim)
                integrity(session, row)
                self._apply(session, workspace, State.load(row), prepared)
                session.flush()
                if claim.lease_until <= now_ms():
                    raise LeaseLost
        except LeaseLost:
            return
        except Problem as exc:
            self._stop(claim, exc.code)
        except Transient:
            code = (
                "runtime.receipt_pending"
                if claim.step == "verify" and actions.external(claim)
                else "runtime.provider_unavailable"
            )
            self._stop(claim, code, retry=True)
        except Refused as exc:
            safe = {
                "runtime.model_invalid",
                "runtime.model_stopped",
                "runtime.stock_insufficient",
                "runtime.tool_denied",
                "runtime.response_mismatch",
                "runtime.context_limit",
                "runtime.no_candidate",
            }
            self._stop(claim, str(exc) if str(exc) in safe else "runtime.provider_refused")
        except Exception as exc:
            log.error("Agent step failed class=%s", type(exc).__name__)
            self._stop(claim, "runtime.internal_error")

    def _stop(self, claim: AgentSession, reason: str, *, retry: bool = False) -> None:
        with self.db.transaction(tenant=claim.tenant, write=True) as session:
            try:
                row = self.locked(session, claim)
            except LeaseLost:
                return
            uncertain = row.step == "verify" and actions.external(row)
            if (
                retry
                and (row.step in ("plan", "invoke") or uncertain)
                and row.attempt < self.config.max_attempts
            ):
                row.status = "retrying"
                row.retries += 1
                row.error = reason
                row.lease, row.lease_until = None, 0
                row.due_at = now_ms() + self.config.backoff_ms * 2 ** (row.attempt - 1)
                emit(session, row, "retrying", reason=reason, attempt=row.attempt)
                return
            status = (
                "failed"
                if retry
                or row.step == "verify"
                or reason
                in {
                    "runtime.internal_error",
                    "runtime.provider_refused",
                    "runtime.model_invalid",
                    "runtime.response_mismatch",
                }
                else "blocked"
            )
            if reason in ("runtime.approval_expired", "runtime.deadline"):
                status = "expired"
            if uncertain and reason != "runtime.action_declined":
                status = "needs_reconciliation"
            finish(row, status, reason)
            emit(session, row, status, reason=reason)

    def tick(self) -> bool:
        claimed = self.claim()
        if claimed is None:
            return False
        self.process(claimed)
        return True
