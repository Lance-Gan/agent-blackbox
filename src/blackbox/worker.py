"""One checkpoint per lease. All provider I/O happens outside database transactions."""

import logging
import time
from contextlib import suppress
from dataclasses import dataclass
from threading import Event as StopEvent

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import budgets
from .audit import record
from .commands import finish, invalidate
from .config import Settings
from .db import Database, run_for, tenant_for
from .domain import (
    RUNNABLE,
    Data,
    Decision,
    Decline,
    Fault,
    Intent,
    Policy,
    Proposal,
    Receipt,
    Role,
    Snapshot,
    Status,
    Step,
    Tool,
    Verdict,
    digest,
    now_ms,
    scrub,
    uid,
)
from .gateway import apply_ledger, authorize, expected_receipt, read_ledger_receipt, read_local
from .identity import active_role
from .local_model import LocalPlanner
from .policy import decide, preflight, simulate
from .ports import BusinessConnector, Planner, Refused, Transient, Uncertain
from .release import inspect_release
from .schema import Approval, Credential, Run, Tenant
from .simulation import policy_for
from .telemetry import heartbeat

log = logging.getLogger(__name__)


class LeaseLost(Exception):
    """Roll back a stale checkpoint. Another lease can safely resume from disk."""


class AuthorityExpired(Exception):
    """Discard the staged business effect and record the denial in a fresh transaction."""


@dataclass
class Observation:
    snapshot: Snapshot | None = None
    proposal: Proposal | None = None
    usage: Data | None = None
    receipt: Receipt | Decline | None = None
    budget: budgets.Check | None = None


def advance(run: Run, step: Step, delay: int) -> None:
    run.step, run.status, run.attempt = step, Status.RUNNING, 0
    run.lease, run.lease_until = None, 0
    run.due_at, run.error = now_ms() + delay, None


class Worker:
    def __init__(
        self,
        db: Database,
        config: Settings,
        *,
        connector: BusinessConnector | None = None,
        planner: Planner | None = None,
    ):
        self.db, self.config = db, config
        self.connector, self.planner = connector, planner

    def _event(self, session: Session, run: Run, kind: str, **data: object) -> None:
        record(
            session,
            run.tenant,
            kind,
            "runtime",
            dict(data),
            run=run,
            webhook=self.config.webhook(run.tenant) if not run.sandbox else None,
        )

    def claim(self) -> Run | None:
        now = now_ms()
        with self.db.transaction(write=True) as session:
            run = session.scalar(
                select(Run)
                .where(
                    Run.status.in_((*RUNNABLE, Status.WAITING)),
                    Run.due_at <= now,
                    Run.lease_until <= now,
                )
                .order_by(Run.due_at, Run.created_at, Run.id)
                .limit(1)
                .with_for_update(skip_locked=True)
            )
            if not run:
                return None
            if run.status == Status.WAITING:
                invalidate(session, run, "expired")
                finish(run, Status.EXPIRED, "approval.expired")
                self._event(session, run, "approval.expired")
                return run
            recovered = run.lease is not None
            run.lease, run.lease_until = uid("lease"), now + self.config.lease_ms
            run.status = Status.RUNNING
            run.attempt += 1
            if recovered:
                self._event(session, run, "lease.recovered", attempt=run.attempt)
            return run

    def _connector(self, run: Run) -> BusinessConnector:
        if (
            not self.connector
            or run.target != self.config.target(run.tenant)
            or run.target in ("ledger", "sandbox")
            or run.sandbox
        ):
            raise Refused("connector.changed")
        return self.connector

    def _check_access(
        self, session: Session, run: Run, workspace: Tenant, *, lock: bool
    ) -> str | None:
        if self.config.mode == "self-hosted" and not run.credential:
            return "credential.inactive"
        if run.credential and not active_role(
            session,
            run.credential,
            tenant=run.tenant,
            subject=run.submitter,
            role=Role.OPERATOR,
            agent=run.intent["agent"],
            lock=lock,
        ):
            return "credential.inactive"
        if not run.sandbox and self.config.target(run.tenant) != run.target:
            return "connector.changed"
        if run.model == "remote":
            if not run.planner_target or run.planner_target != self.config.planner_target(
                run.tenant
            ):
                return "model.changed"
            if self.config.model_release_required:
                release = inspect_release(session, self.config, workspace)
                if not release.allowed:
                    return release.reason or "model.unavailable"
        intent = Intent.model_validate(run.intent)
        rules = Policy.model_validate(workspace.policy)
        if (
            not run.sandbox
            and intent.tool == Tool.REFUND
            and rules.require_refund_reference
            and not run.refund_reference_hash
        ):
            return "reference.required"
        return preflight(intent, rules)

    def _prepare(self, run: Run) -> Observation:
        obs = Observation()
        intent = Intent.model_validate(run.intent)
        external = run.target not in ("ledger", "sandbox")
        # Even if new actions are suspended, we must still be able to verify prior writes.
        if run.step != Step.VERIFY or external:
            with self.db.transaction() as session:
                if (external or run.model == "remote") and not self._owns(
                    run_for(session, run.tenant, run.id), run
                ):
                    raise LeaseLost
                if run.step != Step.VERIFY:
                    workspace = tenant_for(session, run.tenant)
                    if self._check_access(session, run, workspace, lock=False):
                        return obs
                    if not run.sandbox and (
                        run.step == Step.OBSERVE
                        or (run.step == Step.PLAN and run.model == "remote")
                        or (run.step == Step.EXECUTE and external)
                    ):
                        obs.budget = budgets.assess(session, workspace, intent)
                        if obs.budget and obs.budget.rule:
                            return obs
        if (
            run.step == Step.OBSERVE
            and run.sandbox
            and (
                run.fault == Fault.TIMEOUT_ALWAYS
                or (run.fault == Fault.TIMEOUT_ONCE and run.attempt == 1)
            )
        ):
            raise Transient("order.timeout")
        if run.step in (Step.OBSERVE, Step.EXECUTE) and external:
            obs.snapshot = self._connector(run).read(intent.order_id)
        elif run.step == Step.PLAN:
            planner: Planner = LocalPlanner(
                "local-v1" if run.sandbox and run.model == "local-v1" else "local-v2"
            )
            if run.model == "remote":
                if not self.planner or run.sandbox or self.config.integration_tenant != run.tenant:
                    raise Refused("model.unavailable")
                planner = self.planner
            start = time.perf_counter()
            proposal, usage = planner.plan(intent, Snapshot.model_validate(run.snapshot))
            obs.proposal = proposal.model_copy(
                update={"rationale": scrub(proposal.rationale)[:250] or "[redacted]"}
            )
            obs.usage = {**usage, "latency_ms": round((time.perf_counter() - start) * 1000, 3)}
        elif run.step == Step.VERIFY and external:
            obs.receipt = self._connector(run).receipt(run.id)
        return obs

    def _owns(self, run: Run, claim: Run) -> bool:
        return bool(run.lease and run.lease == claim.lease and run.lease_until > now_ms())

    def _stop(self, session: Session, run: Run, error: str, *, retry: bool) -> None:
        if retry and run.attempt < self.config.max_attempts:
            run.status = Status.RETRY
            run.due_at = now_ms() + self.config.backoff_ms * 2 ** (run.attempt - 1)
            run.error = error
            run.retries += 1
            run.lease, run.lease_until = None, 0
            self._event(
                session, run, "step.retry", error=error, due_at=run.due_at, attempt=run.attempt
            )
            return
        if run.dispatched_at or (run.receipt and not run.sandbox):
            finish(run, Status.REVIEW, error)
            self._event(session, run, "verification.uncertain", error=error)
        else:
            invalidate(session, run)
            finish(run, Status.FAILED, error)
            self._event(session, run, "run.failed", error=error)

    def _fail(self, claim: Run, error: str, *, retry: bool) -> None:
        with self.db.transaction(write=True) as session:
            run = run_for(session, claim.tenant, claim.id, lock=True)
            if self._owns(run, claim):
                self._stop(session, run, error, retry=retry)

    def process(self, claim: Run) -> None:
        if not claim.lease:
            return
        try:
            if claim.lease_until <= now_ms():
                return
            if claim.attempt > self.config.max_attempts:
                self._fail(claim, "lease.exhausted", retry=False)
                return
            obs = self._prepare(claim)
            dispatch = False
            with self.db.transaction(write=True) as session:
                run = run_for(session, claim.tenant, claim.id, lock=True)
                if not self._owns(run, claim):
                    return
                workspace = tenant_for(session, run.tenant, lock=True)
                if run.step != Step.VERIFY and (
                    violation := self._check_access(session, run, workspace, lock=True)
                ):
                    invalidate(session, run)
                    finish(run, Status.BLOCKED, violation)
                    self._event(session, run, "policy.blocked", rule=violation)
                    return
                if not self._owns(run, claim):
                    return
                if (
                    run.sandbox
                    and run.fault == Fault.LEASE_LOSS
                    and run.step == Step.PLAN
                    and run.attempt == 1
                ):
                    # Simulate the loss of this lease only. The next worker must reclaim
                    # through the regular expiry path while stale owners stay fenced.
                    run.lease_until = min(run.lease_until, now_ms() + 500)
                    self._event(session, run, "sandbox.lease_lost", expires_at=run.lease_until)
                    return
                if obs.budget and obs.budget.rule:
                    self._budget_block(session, run, obs.budget)
                    return
                dispatch = self._apply(session, run, workspace, obs)
                if claim.step == Step.EXECUTE and run.step == Step.VERIFY and not run.sandbox:
                    self._fence_write(session, run, workspace)
                # The order, reviewer or audit lock may have blocked past the lease.
                # Roll back all writes including the event and local ledger entry.
                if claim.lease_until <= now_ms():
                    raise LeaseLost
            if dispatch:
                self._dispatch(run)
        except LeaseLost:
            return
        except AuthorityExpired as exc:
            self._discard_write(claim, str(exc))
        except Transient as exc:
            self._fail(claim, str(exc), retry=True)
        except Refused as exc:
            self._fail(claim, str(exc), retry=False)
        except Exception as exc:
            # Never persist raw exception bodies or connector secrets.
            log.error("worker failure run=%s class=%s", claim.id, type(exc).__name__)
            self._fail(claim, "runtime.internal", retry=False)

    def _fence_write(self, session: Session, run: Run, workspace: Tenant) -> None:
        """Check time limits after every blocking lock and flush, while rows are still locked."""
        session.flush()
        deadlines: list[tuple[int, str]] = []
        keys: dict[str, str] = {}
        if run.credential:
            keys[run.credential] = "credential.inactive"
        if run.approval_id:
            approval = session.get(Approval, run.approval_id)
            if not approval or approval.tenant != run.tenant or approval.run_id != run.id:
                raise AuthorityExpired("approval.integrity")
            deadlines.append((approval.expires_at, "approval.expired"))
            if approval.reviewer_credential:
                keys[approval.reviewer_credential] = "approval.credential_inactive"
        if keys:
            # _check_access and authorize already locked the checked credentials.
            # Never acquire a new business lock after the audit head.
            rows = session.execute(
                select(Credential.id, Credential.expires_at).where(
                    Credential.tenant == run.tenant, Credential.id.in_(keys)
                )
            ).all()
            if len(rows) != len(keys):
                raise AuthorityExpired("credential.inactive")
            deadlines.extend((expires, keys[key]) for key, expires in rows if expires is not None)
        if run.model == "remote" and self.config.model_release_required:
            release = inspect_release(session, self.config, workspace)
            if not release.allowed or release.expires_at is None:
                raise AuthorityExpired(release.reason or "model.unavailable")
            deadlines.append((release.expires_at, "model.release_expired"))
        if deadlines:
            expires_at, error = min(deadlines)
            if expires_at <= now_ms():
                raise AuthorityExpired(error)

    def _discard_write(self, claim: Run, reason: str) -> None:
        # The business transaction, including any ledger, outbox and dispatch rows,
        # has rolled back. Cancellation or a replacement lease may have won since.
        with self.db.transaction(write=True) as session:
            run = run_for(session, claim.tenant, claim.id, lock=True)
            if not self._owns(run, claim) or run.step != Step.EXECUTE:
                return
            if reason == "approval.expired":
                invalidate(session, run, "expired")
                finish(run, Status.EXPIRED, reason)
                self._event(session, run, "approval.expired")
            else:
                invalidate(session, run)
                finish(run, Status.BLOCKED, reason)
                self._event(session, run, "policy.blocked", rule=reason)

    def _apply(self, session: Session, run: Run, workspace: Tenant, obs: Observation) -> bool:
        delay = self.config.step_delay_ms
        intent = Intent.model_validate(run.intent)
        rules, revision = policy_for(session, run, workspace)
        if run.step == Step.OBSERVE:
            if run.target not in ("ledger", "sandbox") and not obs.snapshot:
                raise Refused("order.missing")
            snap = obs.snapshot or read_local(session, run)
            if snap.order_id != intent.order_id:
                raise Refused("order.mismatch")
            run.snapshot = snap.model_dump()
            advance(run, Step.PLAN, delay)
            self._event(
                session, run, "order.read", input={"order_id": intent.order_id}, output=run.snapshot
            )
        elif run.step == Step.PLAN:
            if not obs.proposal:
                raise Refused("model.invalid")
            run.proposal, run.usage = obs.proposal.model_dump(mode="json"), obs.usage
            advance(run, Step.POLICY, delay)
            self._event(
                session, run, "plan.created", input=run.intent, output=run.proposal, usage=run.usage
            )
        elif run.step == Step.POLICY:
            decision = decide(
                intent,
                Snapshot.model_validate(run.snapshot),
                Proposal.model_validate(run.proposal),
                rules,
                revision,
                run.target,
                run.id,
                refund_reference_hash=run.refund_reference_hash,
                review_required=bool(
                    run.decision and run.decision.get("verdict") == Verdict.APPROVAL
                ),
            )
            run.decision = decision.model_dump(mode="json")
            if decision.verdict == Verdict.DENY:
                finish(run, Status.BLOCKED, decision.rule)
                self._event(session, run, "policy.blocked", output=run.decision, rule=decision.rule)
            else:
                advance(run, Step.SIMULATE, delay)
                self._event(
                    session,
                    run,
                    "policy.checked",
                    output=run.decision,
                    rules=rules.model_dump(mode="json"),
                )
        elif run.step == Step.SIMULATE:
            snap = Snapshot.model_validate(run.snapshot)
            decision = Decision.model_validate(run.decision)
            run.simulation = simulate(intent, snap)
            if intent.tool == Tool.LOOKUP:
                run.output = run.snapshot
                finish(run, Status.SUCCEEDED)
                self._event(session, run, "run.succeeded", output=run.output)
            elif decision.verdict == Verdict.APPROVAL and not run.sandbox:
                if decision.version != workspace.revision:
                    advance(run, Step.POLICY, 0)
                    self._event(session, run, "policy.changed")
                    return False
                now = now_ms()
                approval = Approval(
                    id=uid("apr"),
                    tenant=run.tenant,
                    run_id=run.id,
                    state="pending",
                    fingerprint=decision.fingerprint,
                    created_at=now,
                    expires_at=now + rules.approval_ttl_seconds * 1000,
                    evidence={
                        "intent": run.intent,
                        "snapshot": run.snapshot,
                        "decision": run.decision,
                        "simulation": run.simulation,
                        "policy": workspace.policy,
                        "target": run.target,
                        "proposal": run.proposal,
                        "submitter": run.submitter,
                        **(
                            {"refund_reference_hash": run.refund_reference_hash}
                            if run.refund_reference_hash
                            else {}
                        ),
                    },
                )
                session.add(approval)
                run.approval_id = approval.id
                advance(run, Step.APPROVAL, 0)
                run.status, run.due_at = Status.WAITING, approval.expires_at
                self._event(session, run, "simulation.completed", output=run.simulation)
                self._event(
                    session,
                    run,
                    "approval.requested",
                    approval_id=approval.id,
                    expires_at=approval.expires_at,
                    fingerprint=approval.fingerprint,
                    evidence_hash=digest(approval.evidence),
                )
            else:
                advance(run, Step.EXECUTE, delay)
                self._event(
                    session,
                    run,
                    "simulation.completed",
                    output=run.simulation,
                    would_require_approval=decision.verdict == Verdict.APPROVAL,
                )
        elif run.step == Step.EXECUTE:
            return self._execute(session, run, workspace, obs)
        elif run.step == Step.VERIFY:
            self._verify(session, run, obs)
        else:
            raise Refused("step.invalid")
        return False

    def _budget_block(self, session: Session, run: Run, check: budgets.Check) -> None:
        invalidate(session, run)
        finish(run, Status.BLOCKED, check.rule)
        self._event(session, run, "policy.blocked", rule=check.rule, budget=check.model_dump())

    def _execute(self, session: Session, run: Run, workspace: Tenant, obs: Observation) -> bool:
        if run.dispatched_at or run.receipt:
            raise Refused("gateway.already_dispatched")
        if run.target not in ("ledger", "sandbox") and not obs.snapshot:
            raise Refused("order.missing")
        gate = authorize(
            session,
            run,
            workspace,
            obs.snapshot,
            require_credential=self.config.mode == "self-hosted",
        )
        run.decision = gate.result.model_dump(mode="json")
        evidence = {}
        if gate.action in ("dispatch", "ledger"):
            # Holds and the final check share the tenant lock and business transaction.
            check = budgets.assess(session, workspace, Intent.model_validate(run.intent))
            if check:
                if check.rule:
                    self._budget_block(session, run, check)
                    return False
                evidence["budget"] = check.model_dump()
            run.exposure_until = budgets.RESERVED
        if gate.action == "integrity":
            finish(run, Status.BLOCKED, "approval.integrity")
            self._event(session, run, "policy.blocked", rule=run.error, output=run.decision)
        elif gate.action == "reviewer_inactive":
            finish(run, Status.BLOCKED, "approval.credential_inactive")
            self._event(session, run, "policy.blocked", rule=run.error, output=run.decision)
        elif gate.action == "deny":
            reason = gate.result.rule if gate.result.verdict == Verdict.DENY else "approval.invalid"
            finish(run, Status.BLOCKED, reason)
            if (
                gate.snapshot.order_id == run.intent["order_id"]
                and gate.snapshot.model_dump() != run.snapshot
            ):
                # Keep the observation that explains the refusal, never an unrelated order.
                run.snapshot, run.simulation = gate.snapshot.model_dump(), None
                self._event(
                    session,
                    run,
                    "policy.blocked",
                    rule=reason,
                    output=run.decision,
                    snapshot=run.snapshot,
                )
            else:
                self._event(session, run, "policy.blocked", rule=reason, output=run.decision)
        elif gate.action == "expired":
            finish(run, Status.EXPIRED, "approval.expired")
            self._event(session, run, "approval.expired")
        elif gate.action == "resimulate":
            run.snapshot, run.simulation = gate.snapshot.model_dump(), None
            advance(run, Step.SIMULATE, 0)
            self._event(
                session, run, "evidence.changed", snapshot=run.snapshot, output=run.decision
            )
        elif gate.action == "dispatch":
            # Persist the intent BEFORE a network write. On restart only read the receipt.
            run.dispatched_at = now_ms()
            run.step, run.attempt, run.due_at = Step.VERIFY, 0, now_ms()
            self._event(
                session,
                run,
                "gateway.dispatched",
                operation_id=run.id,
                output=run.decision,
                **evidence,
            )
            return True
        else:
            receipt = (
                expected_receipt(run)
                if gate.action == "shadow"
                else apply_ledger(session, run, gate)
            )
            run.receipt = receipt.model_dump()
            advance(run, Step.VERIFY, self.config.step_delay_ms)
            self._event(
                session,
                run,
                "sandbox.applied" if run.sandbox else "gateway.executed",
                output=run.receipt,
                fingerprint=gate.result.fingerprint,
                **evidence,
            )
        return False

    def _dispatch(self, run: Run) -> None:
        # The durable marker is already committed. If ownership was lost in between,
        # leave the run in VERIFY. Only the receipt reader may resolve the outcome.
        with self.db.transaction() as session:
            stored = run_for(session, run.tenant, run.id)
            if (
                not self._owns(stored, run)
                or stored.step != Step.VERIFY
                or not stored.dispatched_at
            ):
                return
        receipt = None
        # A lost response must never cause a second write.
        with suppress(Uncertain, Refused, Transient):
            receipt = self._connector(run).refund(
                Intent.model_validate(run.intent), Snapshot.model_validate(run.snapshot), run.id
            )
        with self.db.transaction(write=True) as session:
            current = run_for(session, run.tenant, run.id, lock=True)
            if not self._owns(current, run):
                return
            current.receipt = receipt.model_dump() if receipt else None
            advance(current, Step.VERIFY, self.config.step_delay_ms)
            self._event(
                session,
                current,
                "gateway.responded" if receipt else "gateway.response_unknown",
                operation_id=run.id,
                output=current.receipt,
            )

    def _verify(self, session: Session, run: Run, obs: Observation) -> None:
        actual: Receipt | Decline | None
        if run.sandbox:
            actual = Receipt.model_validate(run.receipt)
            if run.fault == Fault.VERIFY_MISMATCH:
                actual = actual.model_copy(update={"amount_cents": 0})
        elif run.target == "ledger":
            actual = read_ledger_receipt(session, run)
        else:
            actual = obs.receipt
        if not actual:
            self._stop(session, run, "receipt.not_found", retry=True)
            return
        if isinstance(actual, Decline):
            self._decline(session, run, actual)
            return
        if actual != expected_receipt(run) or (run.receipt and actual.model_dump() != run.receipt):
            self._stop(session, run, "receipt.mismatch", retry=False)
            return
        run.receipt = actual.model_dump()
        run.output = {"receipt": run.receipt, "verified": True, "sandbox": run.sandbox}
        finish(run, Status.SUCCEEDED)
        if not run.sandbox and run.finished_at is not None:
            # Confirmation starts the window. An unresolved dispatch has no automatic expiry.
            run.exposure_until = run.finished_at + budgets.WINDOW_MS
        self._event(session, run, "run.succeeded", output=run.output)

    def _decline(self, session: Session, run: Run, proof: Decline) -> None:
        # A valid settlement response and a later denial conflict. Keep both claims
        # unresolved instead of allowing either to overwrite the other.
        request = Intent.model_validate(run.intent)
        snapshot = Snapshot.model_validate(run.snapshot)
        if (
            not run.dispatched_at
            or run.receipt is not None
            or run.sandbox
            or run.target == "ledger"
            or proof.operation_id != run.id
            or proof.order_id != request.order_id
            or proof.order_id != snapshot.order_id
            or proof.amount_cents != request.amount_cents
            or proof.currency != snapshot.currency
            or proof.expected_version != snapshot.version
        ):
            self._stop(session, run, "receipt.mismatch", retry=False)
            return
        run.exposure_until = None
        run.output = {"decline": proof.model_dump(mode="json"), "settled": False}
        finish(run, Status.FAILED, "refund.declined")
        self._event(session, run, "run.failed", error=run.error, output=run.output)

    def tick(self) -> bool:
        claim = self.claim()
        if not claim:
            return False
        self.process(claim)
        return True

    def serve(self, stop: StopEvent) -> None:
        worker_id = uid("worker")
        last_seen = 0
        while not stop.is_set():
            try:
                if now_ms() - last_seen >= 5000:
                    heartbeat(self.db, worker_id)
                    if self.config.heartbeat_file:
                        self.config.heartbeat_file.touch()
                    last_seen = now_ms()
                if self.tick():
                    continue
            except Exception as exc:
                log.error("worker unavailable class=%s", type(exc).__name__)
            stop.wait(self.config.tick_ms / 1000)
