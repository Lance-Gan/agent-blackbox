"""Run the installed SDK's offline verifier against actual transactional events."""

from blackbox_sdk import verify_experiment
from blackbox_sdk.audit import FORMAT
from sqlalchemy import select

from blackbox.audit import serialize_event
from blackbox.domain import canonical
from blackbox.schema import Event


def archive_for(h, report, directory):
    source, archive, head = (
        directory / name for name in ("report.json", "events.ndjson", "head.json")
    )
    with h.db.transaction() as s:
        events = [
            serialize_event(e)
            for e in s.scalars(
                select(Event).where(Event.tenant == "alpha").order_by(Event.sequence)
            )
        ]
    last = events[-1]
    anchor = {
        "format": FORMAT,
        "tenant": "alpha",
        "hash": last["hash"],
        "sequence": last["sequence"],
    }
    archive.write_text("".join(canonical(r) + "\n" for r in [anchor, *events]))
    head.write_text(canonical(anchor) + "\n")
    source.write_text(canonical(report))
    return source, archive, head


def check_evidence(h, report, directory):
    source, archive, head = archive_for(h, report, directory)
    proof = verify_experiment(
        source,
        archive,
        checkpoint=head,
        experiment_id=report["id"],
        dataset_hash=report["dataset_hash"],
    )
    assert proof["valid"] and proof["passed"] is report["gate"]["passed"]
    assert proof["report_hash"] == report["report_hash"]
    assert proof["gate"] == report["gate"] and proof["tenant"] == "alpha"
    assert proof["children"] == 2 * proof["cases"] == report["completed"]
