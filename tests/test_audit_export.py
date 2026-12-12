import json
import stat

import pytest
from blackbox_sdk import AuditIntegrityError, export_audit, verify_export
from blackbox_sdk.audit import FORMAT, GENESIS, MAX_RECORD

from blackbox.domain import canonical, digest


class Events:
    def __init__(self, count=4):
        self.rows = []
        self.pages = []
        for _ in range(count):
            self.append()

    def append(self, actor="演示"):
        row = {
            "tenant": "space",
            "kind": "read",
            "sequence": len(self.rows) + 1,
            "actor": actor,
            "run_id": None,
            "at": 500,
            "data": {"text": "回执\n已确认", "time": 1.25, "amount_cents": 12300},
            "previous_hash": self.rows[-1]["hash"] if self.rows else GENESIS,
        }
        self.rows.append({**row, "hash": digest(row)})

    def me(self):
        return {"tenant": "space"}

    def verify_audit(self):
        return {
            "valid": True,
            "checked": len(self.rows),
            "hash": self.rows[-1]["hash"] if self.rows else GENESIS,
        }

    def events(self, *, after, limit):
        self.pages.append((after, limit))
        self.append()
        return self.rows[after : after + limit]


def test_finite_pagination_and_prior_independent_checkpoint(tmp_path):
    stream = Events(405)
    first, later, checkpoint = (tmp_path / name for name in ("first", "later", "anchor"))
    result = export_audit(stream, first, checkpoint=checkpoint)
    assert stream.pages == [(0, 200), (200, 200), (400, 5)]
    assert result["checked"] == 405
    assert len(stream.rows) == 408
    assert stat.S_IMODE(first.stat().st_mode) == 0o600
    assert stat.S_IMODE(checkpoint.stat().st_mode) == 0o600
    assert json.loads(checkpoint.read_bytes())["format"] == FORMAT
    assert verify_export(first)["independently_pinned_through"] is None
    assert verify_export(first, checkpoint=checkpoint)["hash"] == result["hash"]
    later_anchor = tmp_path / "new-anchor"
    export_audit(stream, later, checkpoint=later_anchor)
    proof = verify_export(later, checkpoint=checkpoint)
    assert proof["checked"] == 408 and proof["independently_pinned_through"] == 405
    with pytest.raises(AuditIntegrityError, match="checkpoint_outside_export"):
        verify_export(first, checkpoint=later_anchor)
    with pytest.raises(FileExistsError):
        export_audit(stream, first)
    with pytest.raises(FileExistsError):
        export_audit(stream, tmp_path / "second", checkpoint=checkpoint)
    assert not (tmp_path / "second").exists()
    assert verify_export(first, checkpoint=checkpoint)["checked"] == 405


def test_rewritten_chain_detected_by_independent_checkpoint(tmp_path):
    path, checkpoint = tmp_path / "workspace", tmp_path / "saved"
    export_audit(Events(), path, checkpoint=checkpoint)
    changed = Events(0)
    changed.append("different")
    for _ in range(3):
        changed.append()
    other = tmp_path / "changed"
    export_audit(changed, other)
    assert verify_export(other)["valid"]
    with pytest.raises(AuditIntegrityError, match="checkpoint_mismatch"):
        verify_export(other, checkpoint=checkpoint)


@pytest.mark.parametrize(
    "change",
    [
        "actor",
        "tenant",
        "reorder",
        "truncate",
        "delete",
        "append",
        "duplicate_key",
        "noncanonical",
        "header",
        "invalid",
        "extra",
        "oversized",
    ],
)
def test_reject_malformed_or_inconsistent_exports(tmp_path, change):
    path = tmp_path / "export"
    export_audit(Events(), path)
    lines = path.read_bytes().splitlines(keepends=True)
    if change == "actor":
        lines[2] = lines[2].replace("演示".encode(), b"other")
    if change == "tenant":
        lines[1] = lines[1].replace(b"space", b"other")
    if change == "reorder":
        lines[1], lines[2] = lines[2], lines[1]
    if change == "truncate":
        lines.pop()
    if change == "delete":
        lines.pop(2)
    if change == "append":
        lines.append(lines[1])
    if change == "duplicate_key":
        lines[1] = b'{"actor":"x",' + lines[1][1:]
    if change == "noncanonical":
        lines[1] = b" " + lines[1]
    if change == "header":
        lines[0] = (canonical({**json.loads(lines[0]), "hash": "7" * 64}) + "\n").encode()
    if change == "invalid":
        lines[2] = b"not json\n"
    if change == "extra":
        lines[2] = (canonical({**json.loads(lines[2]), "extra": True}) + "\n").encode()
    if change == "oversized":
        lines[2] = b"x" * (MAX_RECORD + 1) + b"\n"
    path.write_bytes(b"".join(lines))
    with pytest.raises(AuditIntegrityError):
        verify_export(path)


def test_failed_stream_never_publishes_partial_output(tmp_path):
    path = tmp_path / "workspace"
    stream = Events()
    stream.rows[3]["actor"] = "different"
    with pytest.raises(AuditIntegrityError) as exc:
        export_audit(stream, path, page_size=1)
    assert exc.value.sequence == 4
    assert not list(tmp_path.iterdir())
    with pytest.raises(ValueError, match="page_size"):
        export_audit(Events(), path, page_size=201)
    export_audit(Events(0), path)
    assert verify_export(path)["checked"] == 0
