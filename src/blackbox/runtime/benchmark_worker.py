"""Leased decision evaluation. No business connectors, model retries or implicit promotion."""

import logging
import time
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import Settings
from ..db import Database, tenant_for
from ..domain import Actor, Problem, Role, now_ms, uid
from ..ports import Refused, Transient
from ..schema import ToolBenchmark
from .adapters import ResponsesSelector, local_choice
from .benchmarks import ACTIVE, BenchmarkResults, emit, finish, verify
from .catalog import same_object
from .commands import current
from .decision_scores import Prediction, compare, grade
from .decisions import BenchmarkPreview, PreparedPoint, Side, prepare

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Claim:
    id: str
    tenant: str
    lease: str
    cursor: int

    @property
    def side(self) -> Side:
        return "candidate" if self.cursor % 2 else "baseline"


def locked(session: Session, claim: Claim) -> ToolBenchmark | None:
    return session.scalar(
        select(ToolBenchmark)
        .where(
            ToolBenchmark.tenant == claim.tenant,
            ToolBenchmark.id == claim.id,
            ToolBenchmark.lease == claim.lease,
            ToolBenchmark.status.in_(ACTIVE),
        )
        .with_for_update()
    )


def failed(session: Session, row: ToolBenchmark, reason: str) -> None:
    finish(row, "failed", reason)
    emit(session, row, "failed", reason=reason)


class BenchmarkWorker:
    def __init__(
        self, db: Database, settings: Settings, models: dict[Side, ResponsesSelector] | None = None
    ):
        self.db, self.settings, self.models = db, settings, models or {}

    def claim(self) -> Claim | None:
        now = now_ms()
        with self.db.transaction(write=True) as session:
            row = session.scalar(
                select(ToolBenchmark)
                .where(ToolBenchmark.status.in_(ACTIVE), ToolBenchmark.lease_until <= now)
                .order_by(ToolBenchmark.created_at, ToolBenchmark.id)
                .limit(1)
                .with_for_update(skip_locked=True)
            )
            if not row:
                return None
            try:
                verify(session, row)
            except Problem:
                # Never reseal untrusted content. Readers must still reject this row.
                finish(row, "failed", "benchmark.integrity")
                log.error("tool benchmark integrity check failed")
                return None
            if row.status == "sending":
                # A lost request may have incurred model fees. Never repeat it on lease expiry.
                failed(session, row, "benchmark.dispatch_unknown")
                return None
            if row.lease:
                row.recoveries += 1
                if row.recoveries > self.settings.max_attempts:
                    failed(session, row, "benchmark.recovery_exhausted")
                    return None
            cursor = len(row.results["predictions"])
            ticket = Claim(row.id, row.tenant, uid("lease"), cursor)
            row.lease = ticket.lease
            row.lease_until = now + self.settings.lease_ms
            row.status = "running"
            emit(
                session,
                row,
                "claimed",
                side=ticket.side,
                sample=cursor // 2,
                recoveries=row.recoveries,
            )
            return ticket

    def _prepare(
        self, session: Session, row: ToolBenchmark, suspended: bool
    ) -> tuple[BenchmarkPreview, list[PreparedPoint]]:
        if suspended:
            raise Problem("runtime.suspended", "Workspace execution is paused")
        preview = BenchmarkPreview.model_validate(row.manifest)
        actor = Actor(
            tenant=row.tenant,
            subject=row.submitter,
            credential=row.credential,
            role=Role.ADMIN if preview.spec.mode == "remote" else Role.OPERATOR,
        )
        current(session, actor, actor.role, self.settings)
        expected, points = prepare(session, self.settings, actor, preview.spec)
        if not same_object(expected.model_dump(mode="json"), row.manifest):
            raise Problem("benchmark.stale", "The reviewed model context or route changed")
        return expected, points

    def reserve(self, claim: Claim) -> tuple[BenchmarkPreview, PreparedPoint] | None:
        with self.db.transaction(tenant=claim.tenant, write=True) as session:
            workspace = tenant_for(session, claim.tenant, lock=True)
            row = locked(session, claim)
            if not row or row.status != "running" or row.lease_until <= now_ms():
                return None
            verify(session, row)
            try:
                preview, points = self._prepare(session, row, workspace.policy["suspended"])
                if preview.spec.mode == "remote":
                    if claim.side not in self.models or self.models[claim.side].model != getattr(
                        preview.route, claim.side
                    ):
                        raise Problem(
                            "benchmark.model_unavailable", "Configured planner unavailable"
                        )
                    if row.lease_until <= now_ms():
                        return None
                    row.status = "sending"
                    row.lease_until = now_ms() + max(30000, self.settings.lease_ms)
                    emit(
                        session,
                        row,
                        "sending",
                        side=claim.side,
                        sample=claim.cursor // 2,
                        context_hash=points[claim.cursor // 2].point.context_hash,
                    )
                return preview, points[claim.cursor // 2]
            except Problem as exc:
                failed(session, row, exc.code)
                return None

    def decide(self, claim: Claim, preview: BenchmarkPreview, point: PreparedPoint) -> Prediction:
        started = time.perf_counter_ns()
        selection = None
        error = None
        usage = None
        try:
            if preview.spec.mode == "local":
                model = "local-v1" if claim.side == "baseline" else "local-v2"
                request = point.request.model_copy(update={"model": model})
                selection = local_choice(request, point.options, point.history).tool
            else:
                response, usage = self.models[claim.side].predict(
                    point.request, point.options, point.history, point.binding.tools
                )
                selection = "stop" if response is None else response.tool
        except Refused as exc:
            if str(exc) == "runtime.stock_insufficient" and preview.spec.mode == "local":
                selection = "stop"
            else:
                error = (
                    "runtime.tool_denied"
                    if str(exc) == "runtime.tool_denied"
                    else "runtime.model_invalid"
                )
        except Transient:
            error = "runtime.provider_unavailable"
        except Exception as exc:
            log.warning("model benchmark failed class=%s", type(exc).__name__)
            error = "benchmark.model_error"
        # Report milliseconds to microsecond precision, rounding up so an
        # observation just over the configured boundary cannot slip through.
        elapsed = max(0, (time.perf_counter_ns() - started + 999) // 1000) / 1000
        return grade(
            preview, claim.cursor, choice=selection, elapsed_ms=elapsed, error=error, usage=usage
        )

    def commit(self, claim: Claim, prediction: Prediction) -> None:
        with self.db.transaction(tenant=claim.tenant, write=True) as session:
            workspace = tenant_for(session, claim.tenant, lock=True)
            row = locked(session, claim)
            if not row or row.lease_until <= now_ms():
                return
            verify(session, row)
            if row.status != ("sending" if row.manifest["spec"]["mode"] == "remote" else "running"):
                return
            try:
                preview, _ = self._prepare(session, row, workspace.policy["suspended"])
            except Problem as exc:
                failed(session, row, exc.code)
                return
            results = BenchmarkResults.model_validate(row.results)
            if (
                len(results.predictions) != claim.cursor
                or prediction.side != claim.side
                or prediction.sample != claim.cursor // 2
            ):
                failed(session, row, "benchmark.cursor")
                return
            scores = [*results.predictions, prediction]
            gate = None
            if len(scores) == 2 * len(preview.samples):
                gate = compare(preview, scores)
                finish(row, "completed")
            else:
                row.status = "queued"
                row.lease = None
                row.lease_until = 0
            row.results = BenchmarkResults(predictions=scores, gate=gate).model_dump(mode="json")
            emit(
                session,
                row,
                "completed" if gate else "scored",
                prediction=prediction.model_dump(),
                gate=gate.model_dump() if gate else None,
            )

    def process(self, claim: Claim) -> None:
        piece = self.reserve(claim)
        if piece:
            self.commit(claim, self.decide(claim, *piece))

    def tick(self) -> bool:
        claim = self.claim()
        if not claim:
            return False
        self.process(claim)
        return True
