"""Deployment pins for remote tool selection. Inspection never runs a model or business tool."""

from typing import Literal

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import Settings
from ..domain import Actor, Contract, Problem, Role, Slug, digest, now_ms
from ..identity import human
from ..schema import AgentSession, Event, ToolBenchmark
from .adapters import INSTRUCTIONS
from .benchmarks import BenchmarkReport, lookup, report
from .catalog import bind, profiles, remote_model, same_object
from .contracts import Binding, RuntimeReleasePin, RuntimeReleasePolicy, SessionRequest, ToolName
from .decision_scores import compare, grade
from .decisions import FORMAT, prepare


class ReleaseEntry(Contract):
    agent: Slug
    target: ToolName
    observations: list[ToolName]
    benchmark_id: Slug
    allowed: bool
    reason: str | None = None
    expires_at: int | None = None


class Releases(Contract):
    state: Literal["unconfigured", "open", "pending", "approved", "partial", "blocked"]
    model: str | None
    required: bool
    entries: list[ReleaseEntry]


def denied(reason: str) -> Problem:
    return Problem(
        "runtime.release_" + reason, "Runtime model release check failed: " + reason, 403
    )


def _proof(
    session: Session, tenant: str, row: ToolBenchmark, policy: RuntimeReleasePolicy
) -> tuple[BenchmarkReport, int]:
    """Recheck the final checkpoint and grade, even if a job summary says passed."""
    evidence = report(session, row)
    if evidence.mode != "remote" or evidence.status != "completed" or not evidence.report_hash:
        raise denied("evidence")
    event = session.get(Event, (tenant, evidence.event.sequence))
    if (
        row.tenant != tenant
        or not event
        or event.kind != "runtime.benchmark_completed"
        or event.actor != "runtime"
        or event.hash != evidence.event.hash
        or not same_object(event.data.get("gate"), row.results["gate"])
    ):
        raise denied("integrity")
    end = event.at + policy.max_age_seconds * 1000
    if not event.at <= now_ms() < end:
        raise denied("expired")
    preview, gate = evidence.preview, evidence.gate
    if (
        not gate
        or not gate.passed
        or gate.candidate.pass_bps != 10000
        or gate.candidate.total_tokens is None
        or gate.candidate.estimated_cost_usd is None
        or len({s.context_hash for s in preview.samples}) < policy.min_cases
    ):
        raise denied("criteria")
    if (
        len(preview.samples) != len(preview.spec.cases)
        or len(preview.requests) != len(preview.samples)
        or len(evidence.predictions) != len(preview.samples) * 2
    ):
        raise denied("integrity")
    for index, score in enumerate(evidence.predictions):
        expected = grade(
            preview,
            index,
            choice=score.choice,
            elapsed_ms=score.elapsed_ms,
            error=score.error,
            usage={
                "input_tokens": score.input_tokens,
                "output_tokens": score.output_tokens,
                "estimated_cost_usd": score.estimated_cost_usd,
            },
        )
        if score != expected:
            raise denied("integrity")
    if compare(preview, evidence.predictions) != gate:
        raise denied("integrity")
    return evidence, end


def _scope(
    settings: Settings,
    tenant: str,
    evidence: BenchmarkReport,
    request: SessionRequest,
    binding: Binding,
    policy: RuntimeReleasePolicy,
) -> RuntimeReleasePin:
    """Pin all declared tools and relevant routes, not one customer's business input."""
    preview = evidence.preview
    route = preview.route
    if not route.rates or route.fingerprint != digest(
        [FORMAT, tenant, settings.model_url, route.baseline, route.candidate, route.rates]
    ):
        raise denied("route")
    if any(
        sample.sandbox
        or sample.agent != request.agent
        or sample.target != request.target
        or sample.grant_revision != binding.profile.revision
        for sample in preview.samples
    ):
        raise denied("scope")
    # Every authorized step must have been an expected, successfully predicted
    # choice. A successful first turn alone cannot qualify the final write.
    if {c.expected for c in preview.spec.cases} - {"stop"} != {t.name for t in binding.tools}:
        raise denied("coverage")
    routes = {
        "https": settings.runtime_tools_url,
        "https-action": settings.runtime_actions_url,
        "mcp": settings.runtime_mcp_url,
    }
    scope_hash = digest(
        [
            "runtime-scope-v1",
            tenant,
            FORMAT,
            INSTRUCTIONS,
            route.fingerprint,
            binding.algorithm,
            binding.profile.model_dump(),
            request.target,
            request.observations,
            [[tool.model_dump(), routes.get(tool.driver)] for tool in binding.tools],
            policy.model_dump(),
            evidence.event.hash,
        ]
    )
    if evidence.report_hash is None:
        raise denied("evidence")
    return RuntimeReleasePin(
        **policy.model_dump(),
        benchmark_id=evidence.id,
        agent=request.agent,
        target=request.target,
        observations=request.observations,
        event_hash=evidence.event.hash,
        dataset_hash=preview.dataset_hash,
        report_hash=evidence.report_hash,
        scope_hash=scope_hash,
    )


def create_pin(
    session: Session, settings: Settings, actor: Actor, job: str, policy: RuntimeReleasePolicy
) -> RuntimeReleasePin:
    """Prepare an inert proposal while both reviewed routes are still configured."""
    human(actor)
    actor.require(Role.ADMIN)
    row = lookup(session, actor, job)
    try:
        evidence, _ = _proof(session, actor.tenant, row, policy)
        preview, points = prepare(session, settings, actor, evidence.preview.spec)
        # The second administrator may differ from the submitter of this job.
        if not same_object(
            preview.model_dump(exclude={"preview_hash"}),
            evidence.preview.model_dump(exclude={"preview_hash"}),
        ):
            raise denied("integrity")
        pins = [
            _scope(settings, actor.tenant, evidence, p.request, p.binding, policy) for p in points
        ]
        if not pins or any(p != pins[0] for p in pins):
            raise denied("scope")
        return pins[0]
    except (TypeError, AttributeError, ValueError, IndexError, KeyError) as exc:
        raise denied("integrity") from exc


def _check(
    session: Session,
    settings: Settings,
    tenant: str,
    pin: RuntimeReleasePin,
    live: tuple[SessionRequest, Binding] | None = None,
) -> int:
    row = session.scalar(
        select(ToolBenchmark).where(
            ToolBenchmark.tenant == tenant, ToolBenchmark.id == pin.benchmark_id
        )
    )
    if not row:
        raise denied("evidence")
    policy = RuntimeReleasePolicy(min_cases=pin.min_cases, max_age_seconds=pin.max_age_seconds)
    evidence, end = _proof(session, tenant, row, policy)
    if (
        evidence.event.hash != pin.event_hash
        or evidence.report_hash != pin.report_hash
        or evidence.preview.dataset_hash != pin.dataset_hash
    ):
        raise denied("integrity")
    route = evidence.preview.route
    if (
        not route.rates
        or route.candidate != remote_model(settings, tenant)
        or route.rates["candidate"]
        != (settings.input_price_per_million, settings.output_price_per_million)
    ):
        raise denied("route")
    # Both the inspector and the worker check all original, tenant-scoped
    # envelopes. Read only the immutable columns and never replay a source tool.
    samples = evidence.preview.samples
    ids = {point.source for point in samples}
    sources = {
        source.id: source
        for source in session.execute(
            select(
                AgentSession.id,
                AgentSession.request,
                AgentSession.binding,
                AgentSession.fingerprint,
                AgentSession.source,
            ).where(AgentSession.tenant == tenant, AgentSession.id.in_(ids))
        )
    }
    for point in samples:
        saved = sources.get(point.source)
        if (
            saved is None
            or saved.source is not None
            or saved.fingerprint != point.source_fingerprint
            or digest([saved.request, saved.binding]) != point.source_fingerprint
        ):
            raise denied("integrity")
        if saved.request["observations"] != pin.observations:
            raise denied("scope")
    if live is None:
        request = SessionRequest.model_validate(sources[samples[0].source].request).model_copy(
            update={"model": "remote"}
        )
        profile = profiles(session, settings, tenant).get(request.agent)
        if not profile:
            raise denied("scope")
        binding = bind(settings, tenant, profile, request)
    else:
        request, binding = live
    for original in sources.values():
        previous = Binding.model_validate(original.binding)
        if (
            binding.profile != previous.profile
            or binding.tools != previous.tools
            or binding.algorithm != previous.algorithm
        ):
            raise denied("scope")
    if _scope(settings, tenant, evidence, request, binding, policy) != pin:
        raise denied("scope")
    return end


def checked(
    session: Session,
    settings: Settings,
    tenant: str,
    pin: RuntimeReleasePin,
    live: tuple[SessionRequest, Binding] | None = None,
) -> int:
    try:
        return _check(session, settings, tenant, pin, live)
    except Problem as exc:
        if exc.code.startswith("runtime.release_"):
            raise
        raise denied("integrity" if exc.code == "benchmark.integrity" else "scope") from exc
    except (TypeError, AttributeError, ValueError, IndexError, KeyError) as exc:
        raise denied("integrity") from exc


def inspect(session: Session, settings: Settings, actor: Actor) -> Releases:
    human(actor)
    model = remote_model(settings, actor.tenant)
    required = bool(model and settings.runtime_release_required)
    entries = []
    if required:
        for pin in settings.runtime_releases:
            end, reason = None, None
            try:
                end = checked(session, settings, actor.tenant, pin)
            except Problem as exc:
                reason = exc.code
            entries.append(
                ReleaseEntry(
                    agent=pin.agent,
                    target=pin.target,
                    observations=pin.observations,
                    benchmark_id=pin.benchmark_id,
                    allowed=reason is None,
                    expires_at=end,
                    reason=reason,
                )
            )
    passed = sum(entry.allowed for entry in entries)
    state: Literal["unconfigured", "open", "pending", "approved", "partial", "blocked"]
    if not model:
        state = "unconfigured"
    elif not required:
        state = "open"
    elif not entries:
        state = "pending"
    elif passed == len(entries):
        state = "approved"
    else:
        state = "partial" if passed else "blocked"
    return Releases(state=state, model=model, required=required, entries=entries)
