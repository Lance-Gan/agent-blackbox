"""Replay exactly the observed read set. No connector, model client or business table reads."""

from typing import Literal

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..audit import event_body
from ..domain import Contract, Data, Hash, Problem, Slug, digest
from ..ports import Transient
from ..schema import AgentSession, Event
from ..simulation import BranchInfo, SessionScenario, branch_for, info, track
from .catalog import same_object, validate_values
from .contracts import Binding, Completed, Pending, SessionRequest, Values


class Fact(Contract):
    arguments: Values
    output: Values


class Replay(Contract):
    version: Literal[1] = 1
    source: Slug
    branch: Hash
    scenario: SessionScenario
    facts: dict[str, Fact]


def facts_until(
    session: Session, source: AgentSession, scenario: SessionScenario, binding: Binding
) -> dict[str, Fact]:
    """The user selects a verified event, not business facts or synthetic tool responses."""
    point = scenario.event
    invalid = Problem("simulation.invalid_event", "Select a verified event from this session", 422)
    if point.sequence not in source.event_ids:
        raise invalid
    ids = source.event_ids[: source.event_ids.index(point.sequence) + 1]
    events = list(
        session.scalars(
            select(Event)
            .where(Event.tenant == source.tenant, Event.sequence.in_(ids))
            .order_by(Event.sequence)
        )
    )
    if len(ids) != len(events) or events[-1].hash != point.hash:
        raise invalid
    original = events[0]
    if (
        original.kind != "runtime.started"
        or not same_object(original.data.get("request"), source.request)
        or original.data.get("fingerprint") != source.fingerprint
        or original.actor != source.submitter
    ):
        raise invalid
    specs = {tool.name: tool for tool in binding.tools}
    facts: dict[str, Fact] = {}
    for index, event in enumerate(events):
        if (
            event.sequence != ids[index]
            or event.run_id
            or event.data.get("session_id") != source.id
            or event.hash != digest(event_body(event))
            or event.data.get("prior") != digest(ids[:index])
        ):
            raise invalid
        if event.kind not in {
            "runtime.observed",
            "runtime.succeeded",
            "runtime.blocked",
        } or not event.data.get("observation"):
            continue
        if event.actor != "runtime":
            raise invalid
        try:
            call = Completed.model_validate(event.data["observation"])
        except ValueError as exc:
            raise invalid from exc
        spec = specs.get(call.tool)
        if not spec or call.tool in facts:
            raise invalid
        if spec.effect != "read":
            continue
        validate_values(spec.inputs, call.arguments)
        validate_values(spec.outputs, call.output)
        facts[call.tool] = Fact(arguments=call.arguments, output=call.output)
    if not facts:
        raise Problem("simulation.no_observation", "At least one read must be recorded first", 422)
    if scenario.available is not None and "inventory.check" not in facts:
        raise Problem(
            "simulation.no_stock", "A stock observation is required for this override", 422
        )
    if scenario.fault == "verify_mismatch" and specs[source.request["target"]].effect != "write":
        raise Problem("simulation.no_receipt", "Receipt faults require a write target", 422)
    return facts


def request_for(source: AgentSession, scenario: SessionScenario) -> SessionRequest:
    # Explicit selection of a local algorithm is mandatory, even for SDK / remote sources.
    return SessionRequest.model_validate(
        {
            **source.request,
            "model": scenario.model,
            "max_steps": scenario.max_steps or source.binding["limits"]["steps"],
            "max_units": scenario.max_units or source.binding["limits"]["units"],
        }
    )


def capture(
    session: Session,
    row: AgentSession,
    source: AgentSession,
    binding: Binding,
    scenario: SessionScenario,
) -> BranchInfo:
    if scenario.revision != binding.profile.revision:
        raise Problem("simulation.stale", "The agent grant changed. Refresh the preview.")
    if not same_object([s.model_dump() for s in binding.tools], source.binding["tools"]):
        raise Problem("simulation.schema_changed", "Tool manifests changed after the recorded run")
    if (scenario.max_steps and scenario.max_steps != binding.limits.steps) or (
        scenario.max_units and scenario.max_units != binding.limits.units
    ):
        raise Problem("simulation.limit", "Requested budget exceeds the current grant", 422)
    facts = facts_until(session, source, scenario, binding)
    data = {k: v.model_dump() for k, v in facts.items()}
    branch = track(
        session,
        tenant=row.tenant,
        child=row.id,
        source=source.id,
        kind="session",
        scenario=scenario,
        input_hash=digest(
            [
                source.agent,
                source.request["target"],
                source.request["objective"],
                source.request["inputs"],
                source.request["observations"],
                data,
            ]
        ),
        settings={
            "limits": binding.limits.model_dump(),
            "baseline_limits": source.binding["limits"],
            "tools": list(facts),
            "stock": facts["inventory.check"].output["available"]
            if "inventory.check" in facts
            else None,
            "grant_hash": digest(binding.profile.model_dump()),
            "source_fingerprint": source.fingerprint,
        },
        created_at=row.created_at,
    )
    row.replay = Replay(
        source=source.id,
        branch=branch.fingerprint,
        scenario=scenario.model_copy(update={"label": branch.label}),
        facts=facts,
    ).model_dump()
    return branch


def checked(session: Session, row: AgentSession) -> Replay:
    invalid = Problem("simulation.integrity", "Replay manifest does not match the pinned session")
    if (
        not row.source
        or row.request["model"] not in ("local-v1", "local-v2")
        or row.review
        or row.reviewer_credential
    ):
        raise invalid
    try:
        replay = Replay.model_validate(row.replay)
    except ValueError as exc:
        raise invalid from exc
    branch = branch_for(session, row.tenant, row.id)
    if (
        not branch
        or branch.kind != "session"
        or info(branch).fingerprint != replay.branch
        or branch.source != row.source
        or replay.source != row.source
        or replay.scenario.model != row.request["model"]
        or not same_object(
            {k: branch.configuration.get(k) for k in replay.scenario.model_dump(exclude={"event"})},
            replay.scenario.model_dump(exclude={"event"}),
        )
        or replay.scenario.event.sequence != branch.event_sequence
        or replay.scenario.event.hash != branch.event_hash
    ):
        raise invalid
    return replay


def read(replay: Replay, pending: Pending, *, first: bool, attempt: int) -> Values:
    if first and (
        replay.scenario.fault == "timeout_always"
        or (replay.scenario.fault == "timeout_once" and attempt == 1)
    ):
        raise Transient("simulation.timeout")
    fact = replay.facts.get(pending.tool)
    if not fact or not same_object(fact.arguments, pending.arguments):
        raise Problem("simulation.unobserved", "No matching observation at the selected event")
    if pending.tool == "inventory.check" and replay.scenario.available is not None:
        return {**fact.output, "available": replay.scenario.available}
    return fact.output


def receipt(session: Session, row: AgentSession, expected: Values, replay: Replay) -> Values:
    # Read the sandbox receipt from the append-only stream, never the reservations table.
    proof = session.scalar(
        select(Event)
        .where(
            Event.tenant == row.tenant,
            Event.sequence.in_(row.event_ids),
            Event.kind == "runtime.simulated",
        )
        .order_by(Event.sequence.desc())
        .limit(1)
    )
    if (
        not proof
        or proof.hash != digest(event_body(proof))
        or proof.data.get("session_id") != row.id
    ):
        raise Problem("simulation.integrity", "Simulation receipt missing")
    actual: Data = proof.data["receipt"]
    if replay.scenario.fault == "verify_mismatch":
        actual = {**actual, "version": int(actual["version"]) + 1}
    if not same_object(expected, actual):
        raise Problem("simulation.receipt_mismatch", "Simulated receipt did not match the proposal")
    return expected
