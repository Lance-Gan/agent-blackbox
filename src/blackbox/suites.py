"""Tenant-local regression cases and append-only revisions pinned to audit evidence."""

from typing import Annotated, Self

from pydantic import Field, model_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session, defer

from .audit import event_body, record
from .db import Database, tenant_for
from .domain import (
    Actor,
    Contract,
    Data,
    Hash,
    Intent,
    Problem,
    Role,
    Slug,
    Snapshot,
    Verdict,
    digest,
    scrub,
    uid,
)
from .identity import human
from .readside import visible_run
from .schema import Event, SuiteRevision

Title = Annotated[str, Field(min_length=1, max_length=80)]
Revision = Annotated[int, Field(ge=1, le=2_147_483_647, strict=True)]


class Case(Contract):
    title: Title
    intent: Intent
    snapshot: Snapshot
    expected: Verdict

    @model_validator(mode="after")
    def consistent(self) -> Self:
        if self.intent.order_id != self.snapshot.order_id:
            raise ValueError("Expected a snapshot of the same order")
        return self


class FromRun(Contract):
    run_id: Slug
    title: Title
    expected: Verdict
    reason: str = Field(min_length=1, max_length=300)
    agent: Slug = "refund-assistant"


class SuiteRef(Contract):
    id: Slug
    revision: Revision
    content_hash: Hash


class NewSuite(Contract):
    name: Title
    cases: list[Case] = Field(min_length=1, max_length=32)


class Revise(Contract):
    parent: Revision
    cases: list[Case] = Field(min_length=1, max_length=32)


class Summary(Contract):
    ref: SuiteRef
    name: Title
    saved_by: str
    count: int
    created_at: int
    sequence: int


class Detail(Summary):
    cases: list[Case]


def clean(cases: list[Case]) -> list[Data]:
    result = []
    for case in cases:
        data = case.model_dump(mode="json")
        data["title"] = scrub(case.title)[:80] or "[redacted]"
        data["intent"]["reason"] = scrub(case.intent.reason)[:300] or "[redacted]"
        result.append(data)
    return result


def from_run(db: Database, actor: Actor, body: FromRun) -> Data:
    """Only retain financial test inputs, never copy an operator's original free text."""
    human(actor)
    actor.require(Role.OPERATOR)
    with db.transaction(tenant=actor.tenant) as session:
        run = visible_run(session, actor, body.run_id)
        if not run.snapshot:
            raise Problem("no_snapshot", "No captured order is available")
        source = Snapshot.model_validate(run.snapshot)
        intent = Intent.model_validate(run.intent)
        if intent.order_id != source.order_id:
            raise Problem("snapshot_mismatch", "Order snapshot is inconsistent")
        alias = "CASE-" + uid("case")[-12:].upper()
        draft = Case(
            title=body.title,
            expected=body.expected,
            intent=Intent(
                agent=body.agent,
                order_id=alias,
                amount_cents=intent.amount_cents,
                tool=intent.tool,
                reason=body.reason,
            ),
            snapshot=Snapshot(
                order_id=alias,
                version=1,
                state=source.state,
                paid_cents=source.paid_cents,
                refunded_cents=source.refunded_cents,
            ),
        )
        return clean([draft])[0]


def describe(row: SuiteRevision, *, detail: bool = False) -> Data:
    metadata: Data = {
        "ref": {"id": row.suite_id, "revision": row.revision, "content_hash": row.content_hash},
        "name": row.name,
        "count": row.case_count,
        "created_at": row.created_at,
        "saved_by": row.saved_by,
        "sequence": row.sequence,
    }
    if detail:
        metadata["cases"] = row.cases
    return metadata


def _verify(session: Session, row: SuiteRevision) -> SuiteRevision:
    event = session.get(Event, (row.tenant, row.sequence))
    if (
        not event
        or event.kind != "suite.saved"
        or event.actor != row.saved_by
        or event.at != row.created_at
        or event.run_id is not None
        or digest(event_body(event)) != event.hash
        or event.data
        != {
            "suite_id": row.suite_id,
            "revision": row.revision,
            "content_hash": row.content_hash,
            "name_hash": digest(row.name),
            "count": row.case_count,
        }
        or not isinstance(row.cases, list)
        or len(row.cases) != row.case_count
        or digest(row.cases) != row.content_hash
    ):
        raise Problem("suite_integrity", "Stored cases do not match the audit event")
    return row


def lookup(
    session: Session, tenant: str, suite_id: str, revision: int | None = None
) -> SuiteRevision:
    query = select(SuiteRevision).where(
        SuiteRevision.tenant == tenant, SuiteRevision.suite_id == suite_id
    )
    if revision is not None:
        query = query.where(SuiteRevision.revision == revision)
    row = session.scalar(query.order_by(SuiteRevision.revision.desc()).limit(1))
    if not row:
        raise Problem("suite_not_found", "Suite revision not found", 404)
    return _verify(session, row)


def resolve(session: Session, tenant: str, ref: SuiteRef) -> list[Data]:
    row = lookup(session, tenant, ref.id, ref.revision)
    if row.content_hash != ref.content_hash:
        raise Problem("suite_changed", "The reference does not match the stored suite")
    return row.cases


def list_revisions(
    session: Session, tenant: str, limit: int, before: int | None, suite_id: str | None = None
) -> list[Data]:
    """Use audit sequence for ordering. A previous version must not reappear as a head."""
    table = SuiteRevision
    query = select(table).options(defer(table.cases)).where(table.tenant == tenant)
    if suite_id:
        query = query.where(table.suite_id == suite_id)
    else:
        heads = (
            select(func.max(table.sequence)).where(table.tenant == tenant).group_by(table.suite_id)
        )
        query = query.where(table.sequence.in_(heads))
    if before is not None:
        query = query.where(table.sequence < before)
    return [
        describe(row) for row in session.scalars(query.order_by(table.sequence.desc()).limit(limit))
    ]


def save(
    db: Database,
    actor: Actor,
    key: str,
    body: NewSuite | Revise,
    suite_id: str | None = None,
) -> tuple[Data, bool]:
    human(actor)
    actor.require(Role.OPERATOR)
    key_hash = digest({"suite_id": suite_id, "body": body.model_dump(mode="json")})
    cases = clean(body.cases)
    content_hash = digest(cases)
    with db.transaction(write=True, tenant=actor.tenant) as session:
        tenant_for(session, actor.tenant, lock=True)
        prior = session.scalar(
            select(SuiteRevision).where(
                SuiteRevision.tenant == actor.tenant,
                SuiteRevision.saved_by == actor.subject,
                SuiteRevision.request_key == key,
            )
        )
        if prior:
            if prior.request_hash != key_hash:
                raise Problem("key_conflict", "Idempotency key already used for another request")
            return describe(_verify(session, prior), detail=True), False
        if isinstance(body, Revise):
            if not suite_id:
                raise ValueError("A revision requires a suite ID")
            previous = lookup(session, actor.tenant, suite_id)
            if previous.revision != body.parent:
                raise Problem("revision_conflict", "Reload the latest suite revision")
            if previous.content_hash == content_hash:
                raise Problem("suite_unchanged", "Cases have not changed")
            name, revision = previous.name, previous.revision + 1
        else:
            suite_id = uid("suite")
            name, revision = scrub(body.name)[:80] or "[redacted]", 1
        event = record(
            session,
            actor.tenant,
            "suite.saved",
            actor.subject,
            {
                "suite_id": suite_id,
                "revision": revision,
                "content_hash": content_hash,
                "name_hash": digest(name),
                "count": len(cases),
            },
        )
        row = SuiteRevision(
            tenant=actor.tenant,
            suite_id=suite_id,
            revision=revision,
            sequence=event.sequence,
            name=name,
            saved_by=actor.subject,
            request_key=key,
            request_hash=key_hash,
            cases=cases,
            content_hash=content_hash,
            case_count=len(cases),
            created_at=event.at,
        )
        session.add(row)
        return describe(row, detail=True), True
