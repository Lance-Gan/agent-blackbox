"""The control plane mutates durable state exclusively through these commands."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from .audit import record
from .config import Settings
from .db import Database, check_capacity, run_for, tenant_for
from .domain import (
    FINAL,
    Actor,
    DecisionInput,
    Fault,
    IdempotencyKey,
    Intent,
    Policy,
    Problem,
    Role,
    Slug,
    SnapshotEvent,
    Status,
    Step,
    Tool,
    digest,
    now_ms,
    reference_hash,
    scrub,
    uid,
)
from .evidence import captured_snapshot, matches, reviewer_binding
from .impact import validate_replacement
from .readside import visible_run
from .release import inspect_release
from .schema import Approval, Order, Run, Tenant
from .simulation import OrderScenario, order_rules, track


def approval_for(
    session: Session, tenant: str, approval_id: str, *, lock: bool = False
) -> Approval:
    query = select(Approval).where(Approval.id == approval_id, Approval.tenant == tenant)
    approval = session.scalar(query.with_for_update() if lock else query)
    if not approval:
        raise Problem("approval_not_found", "Approval not found", 404)
    return approval


def finish(run: Run, status: Status, error: str | None = None) -> None:
    run.status = status
    run.error = error
    run.finished_at = now_ms() if status in FINAL else None
    run.lease = None
    run.lease_until = 0
    if status == Status.SUCCEEDED:
        run.step = Step.DONE


def invalidate(session: Session, run: Run, state: str = "invalidated") -> None:
    if run.approval_id:
        approval = approval_for(session, run.tenant, run.approval_id, lock=True)
        if approval.state in ("pending", "approved"):
            approval.state = state
        run.approval_id = None


class Commands:
    def __init__(self, db: Database, config: Settings):
        self.db, self.config = db, config

    def submit(
        self,
        actor: Actor,
        intent: Intent,
        key: IdempotencyKey,
        *,
        sandbox: bool = False,
        source_run: str | None = None,
        snapshot_event: SnapshotEvent | None = None,
        fault: Fault = Fault.NONE,
        model: str = "local-v2",
        fresh_demo_order: bool = False,
        refund_reference: Slug | None = None,
        scenario: OrderScenario | None = None,
    ) -> tuple[Run, bool]:
        actor.require(Role.OPERATOR)
        if actor.agent and actor.agent != intent.agent:
            raise Problem("agent_scope", "Credential is bound to a different agent", 403)
        if scenario:
            if not sandbox or not source_run or actor.agent:
                raise Problem(
                    "simulation.scope",
                    "A human operator and historical sandbox source are required",
                    403,
                )
            snapshot_event, model, fault = scenario.event, scenario.model, scenario.fault
        if snapshot_event and not source_run:
            raise Problem("source_required", "Snapshot selection requires a source run", 422)
        if (source_run or fault != Fault.NONE) and not sandbox:
            raise Problem("sandbox_required", "Replay and faults require sandbox", 422)
        if fresh_demo_order and (self.config.mode != "demo" or actor.tenant != "demo" or sandbox):
            raise Problem("demo_only", "Sample orders are restricted to demo mode", 403)
        binding = self.config.planner_target(actor.tenant) if model == "remote" else None
        if (
            model != "local-v2"
            and not (scenario and model == "local-v1")
            and not (model == "remote" and binding and not sandbox)
        ):
            raise Problem("unknown_model", "Planner is unavailable for this workspace", 422)
        if refund_reference is not None and (
            sandbox or intent.tool != Tool.REFUND or fresh_demo_order
        ):
            raise Problem(
                "refund_reference_invalid", "Only live refund requests accept a reference", 422
            )
        binding_hash = (
            reference_hash(actor.tenant, refund_reference) if refund_reference is not None else None
        )
        reservation = {"refund_reference_hash": binding_hash} if binding_hash else {}
        point = {"snapshot_event": snapshot_event.model_dump()} if snapshot_event else {}
        request_hash = digest(
            {
                "intent": intent.model_dump(),
                "sandbox": sandbox,
                "source": source_run,
                **({"scenario": scenario.model_dump(mode="json")} if scenario else {}),
                **point,
                **reservation,
                "fault": fault,
                "model": model,
                "sample": fresh_demo_order,
            }
        )
        with self.db.transaction(write=True, tenant=actor.tenant) as session:
            # Serialize submissions per tenant so concurrent retries see the same outcome.
            workspace = tenant_for(session, actor.tenant, lock=True)
            prior = session.scalar(
                select(Run).where(
                    Run.tenant == actor.tenant,
                    Run.submitter == actor.subject,
                    Run.request_key == key,
                )
            )
            if prior:
                if prior.request_hash != request_hash:
                    raise Problem(
                        "key_conflict", "Idempotency key already used for another request"
                    )
                return prior, False
            # The tenant lock serializes the reservation with all other submissions.
            # A separate unique index protects the invariant beyond this process.
            if not sandbox and intent.tool == Tool.REFUND:
                if fresh_demo_order and workspace.policy.get("require_refund_reference"):
                    binding_hash = reference_hash(
                        actor.tenant, digest(["demo-sample-v1", actor.subject, key])
                    )
                if workspace.policy.get("require_refund_reference") and not binding_hash:
                    raise Problem(
                        "refund_reference_required", "An upstream refund reference is required", 422
                    )
                if binding_hash and session.scalar(
                    select(Run.id).where(
                        Run.tenant == actor.tenant, Run.refund_reference_hash == binding_hash
                    )
                ):
                    # Never disclose the other submitter, request, or execution result.
                    raise Problem("refund_reference_taken", "Refund reference is already reserved")
            check_capacity(session, actor.tenant, self.config.max_active_runs)
            target = "sandbox" if sandbox else self.config.target(actor.tenant)
            snapshot = None
            if source_run:
                source = visible_run(session, actor, source_run)
                if source.intent != intent.model_dump():
                    raise Problem("replay_input_changed", "Replay must use the original intent")
                snapshot = captured_snapshot(session, source, snapshot_event).model_dump()
            input_hash = digest([intent.model_dump(), snapshot]) if scenario else None
            if scenario and snapshot and scenario.fault == Fault.ORDER_FROZEN:
                snapshot = {**snapshot, "state": "frozen"}
            if fresh_demo_order:
                oid = "ORD-" + uid("sample")[-8:].upper()
                session.add(Order(tenant=actor.tenant, id=oid, paid_cents=850_000))
                intent = intent.model_copy(update={"order_id": oid})
            intent = intent.model_copy(
                update={"reason": scrub(intent.reason)[:300] or "[redacted]"}
            )
            now = now_ms()
            run = Run(
                id=uid("run"),
                tenant=actor.tenant,
                submitter=actor.subject,
                credential=actor.credential,
                request_key=key,
                request_hash=request_hash,
                refund_reference_hash=binding_hash,
                intent=intent.model_dump(mode="json"),
                target=target,
                sandbox=sandbox,
                source_run=source_run,
                snapshot=snapshot,
                model=model,
                planner_target=binding,
                fault=fault,
                status=Status.QUEUED,
                step=Step.OBSERVE,
                due_at=now + self.config.step_delay_ms,
                created_at=now,
                updated_at=now,
            )
            release = (
                inspect_release(session, self.config, workspace)
                if model == "remote" and self.config.model_release_required
                else None
            )
            refused = release is not None and not release.allowed
            session.add(run)
            session.flush()
            branch = None
            if scenario and source_run and input_hash:
                rules = order_rules(workspace, intent, scenario)
                branch = track(
                    session,
                    tenant=run.tenant,
                    child=run.id,
                    kind="order",
                    source=source_run,
                    scenario=scenario,
                    input_hash=input_hash,
                    created_at=run.created_at,
                    settings={
                        "baseline_policy": workspace.policy,
                        "policy": rules.model_dump(mode="json"),
                        "execution_hash": digest([run.intent, run.snapshot]),
                    },
                )
            record(
                session,
                run.tenant,
                "run.queued",
                actor.subject,
                {
                    "input": run.intent,
                    **({"branch": branch.model_dump()} if branch else {}),
                    "source": source_run,
                    **point,
                    **({"refund_reference_hash": binding_hash} if binding_hash else {}),
                    "sandbox": sandbox,
                    "target": target,
                    "model": model,
                    "planner_target": binding,
                    **(
                        {
                            "release": {
                                "state": release.state,
                                "evaluation_id": release.pin.evaluation_id if release.pin else None,
                                "event_hash": release.pin.event_hash if release.pin else None,
                            }
                        }
                        if release
                        else {}
                    ),
                    "fault": fault,
                },
                run=run,
                webhook=self.config.webhook(run.tenant) if not sandbox and not refused else None,
            )
            if release is not None and refused:
                finish(run, Status.BLOCKED, release.reason or "model.unavailable")
                record(
                    session, run.tenant, "policy.blocked", "runtime", {"rule": run.error}, run=run
                )
            return run, True

    def review(self, actor: Actor, approval_id: str, choice: DecisionInput) -> Run:
        actor.require(Role.REVIEWER)
        with self.db.transaction(write=True, tenant=actor.tenant) as session:
            # Lock the run before the approval, just like the worker and cancel path.
            run_id = session.scalar(
                select(Approval.run_id).where(
                    Approval.tenant == actor.tenant, Approval.id == approval_id
                )
            )
            if not run_id:
                raise Problem("approval_not_found", "Approval not found", 404)
            run = run_for(session, actor.tenant, run_id, lock=True)
            approval = approval_for(session, actor.tenant, approval_id, lock=True)
            if (
                approval.state != "pending"
                or run.status != Status.WAITING
                or run.approval_id != approval_id
            ):
                raise Problem("already_decided", "Approval is no longer pending")
            if actor.subject == run.submitter:
                raise Problem("separation_of_duties", "A different reviewer is required", 403)
            if choice.fingerprint != approval.fingerprint:
                raise Problem("stale_approval", "Reload the evidence and review again")
            now = now_ms()
            if now >= approval.expires_at:
                raise Problem("approval_expired", "Approval has expired")
            approved = choice.decision == "approve"
            if approved and not matches(session, run, approval, approved=False):
                raise Problem(
                    "approval_integrity", "Approval no longer matches its recorded evidence"
                )
            approval.state = "approved" if approved else "rejected"
            approval.reviewer = actor.subject
            approval.reviewer_credential = actor.credential
            approval.comment = scrub(choice.comment)[:300]
            approval.decided_at = now
            if approved:
                run.step = Step.EXECUTE
                run.status = Status.QUEUED
                run.due_at = now
            else:
                finish(run, Status.REJECTED, "approval.rejected")
            record(
                session,
                actor.tenant,
                "approval." + approval.state,
                actor.subject,
                {
                    "approval_id": approval_id,
                    "fingerprint": choice.fingerprint,
                    "comment": approval.comment,
                    "reviewer_binding": reviewer_binding(approval),
                },
                run=run,
                webhook=self.config.webhook(run.tenant) if not run.sandbox else None,
            )
            return run

    def cancel(self, actor: Actor, run_id: str) -> Run:
        actor.require(Role.OPERATOR)
        with self.db.transaction(write=True, tenant=actor.tenant) as session:
            run = run_for(session, actor.tenant, run_id, lock=True)
            if actor.agent and (
                run.submitter != actor.subject or run.intent["agent"] != actor.agent
            ):
                raise Problem("run_not_found", "Run not found", 404)
            if (
                run.status in FINAL
                or run.status == Status.REVIEW
                or run.dispatched_at
                or run.receipt
            ):
                raise Problem(
                    "not_cancellable", "Run has ended or already crossed the write boundary"
                )
            invalidate(session, run, "cancelled")
            finish(run, Status.CANCELLED)
            record(
                session,
                actor.tenant,
                "run.cancelled",
                actor.subject,
                {},
                run=run,
                webhook=self.config.webhook(run.tenant) if not run.sandbox else None,
            )
            return run

    def reconcile(self, actor: Actor, run_id: str) -> Run:
        actor.require(Role.REVIEWER)
        with self.db.transaction(write=True, tenant=actor.tenant) as session:
            run = run_for(session, actor.tenant, run_id, lock=True)
            if run.status != Status.REVIEW:
                raise Problem("not_uncertain", "Only unresolved writes may be reconciled")
            run.status, run.step = Status.QUEUED, Step.VERIFY
            run.attempt, run.due_at = 0, now_ms()
            record(
                session,
                actor.tenant,
                "reconciliation.requested",
                actor.subject,
                {},
                run=run,
                webhook=self.config.webhook(run.tenant) if not run.sandbox else None,
            )
            return run

    def update_policy(
        self, actor: Actor, policy: Policy, revision: int, *, expected_hash: str | None = None
    ) -> Tenant:
        actor.require(Role.ADMIN)
        with self.db.transaction(write=True, tenant=actor.tenant) as session:
            tenant = tenant_for(session, actor.tenant, lock=True)
            before = tenant.policy
            validate_replacement(before, tenant.revision, policy, revision, expected_hash)
            tenant.policy = policy.model_dump(mode="json")
            tenant.revision += 1
            record(
                session,
                actor.tenant,
                "policy.updated",
                actor.subject,
                {
                    "revision": tenant.revision,
                    "before": before,
                    "after": tenant.policy,
                    "before_hash": digest(Policy.model_validate(before).model_dump(mode="json")),
                    "after_hash": digest(tenant.policy),
                },
            )
            return tenant
