import json
import stat
import subprocess
import sys
from pathlib import Path

import pytest
from blackbox_sdk import AuditIntegrityError, export_audit, verify_export, verify_signed_export
from blackbox_sdk.audit import FORMAT, GENESIS, MAX_RECORD
from blackbox_sdk.cli import main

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


SIGNER = "review@audit.example"


def sign_head(tmp_path, *, namespace=FORMAT):
    signature = subprocess.run(
        ["ssh-keygen", "-Y", "sign", "-n", namespace, "-f", str(tmp_path / "ephemeral")],
        input=(tmp_path / "head.json").read_bytes(),
        capture_output=True,
        timeout=10,
        check=True,
    )
    (tmp_path / "head.sig").write_bytes(signature.stdout)


@pytest.fixture
def attested(tmp_path, monkeypatch):
    monkeypatch.delenv("SSH_AUTH_SOCK", raising=False)
    subprocess.run(
        [
            "ssh-keygen",
            "-q",
            "-t",
            "ed25519",
            "-N",
            "",
            "-C",
            "test",
            "-f",
            str(tmp_path / "ephemeral"),
        ],
        check=True,
        timeout=10,
    )
    pub = (tmp_path / "ephemeral.pub").read_text()
    trust = tmp_path / "allowed signers"
    trust.write_text(f'{SIGNER} namespaces="{FORMAT}" {pub}')
    archive = tmp_path / "events.ndjson"
    export_audit(Events(), archive, checkpoint=tmp_path / "head.json")
    sign_head(tmp_path)
    return archive, {
        "tenant": "space",
        "signer": SIGNER,
        "signature": tmp_path / "head.sig",
        "allowed_signers": trust,
        "min_sequence": 4,
    }


def test_signed_head_offline_with_a_scoped_openssh_signer(attested, tmp_path):
    archive, policy = attested
    result = verify_signed_export(archive, **policy)
    assert result["signature_verified"] and result["namespace"] == FORMAT
    assert result["checked"] == result["independently_pinned_through"] == 4
    assert result["hash"] == json.loads((tmp_path / "head.json").read_bytes())["hash"]
    assert result["signer"] == SIGNER


@pytest.mark.parametrize(
    "change,code",
    [
        ("workspace", "unexpected_tenant"),
        ("rollback", "checkpoint_too_old"),
        ("identity", "signature_not_trusted"),
        ("namespace", "signature_not_trusted"),
        ("revoked", "signature_not_trusted"),
        ("untrusted", "signature_not_trusted"),
        ("invalid", "signature_not_trusted"),
        ("large", "invalid_signature_size"),
        ("empty", "invalid_signature_size"),
        ("event", "event_hash_mismatch"),
        ("tail", "head_mismatch"),
        ("truncated", "truncated_export"),
    ],
)
def test_signature_alone_is_not_enough(attested, tmp_path, change, code):
    archive, policy = attested
    if change == "workspace":
        policy["tenant"] = "other"
    elif change == "rollback":
        policy["min_sequence"] = 5
    elif change == "identity":
        policy["signer"] = "other@example.org"
    elif change == "namespace":
        sign_head(tmp_path, namespace="file")
    elif change == "revoked":
        policy["revocations"] = tmp_path / "ephemeral.pub"
    elif change == "untrusted":
        policy["allowed_signers"].write_text("")
    elif change == "invalid":
        policy["signature"].write_bytes(b"invalid")
    elif change == "large":
        policy["signature"].write_bytes(b"a" * 65537)
    elif change == "empty":
        policy["signature"].write_bytes(b"")
    elif change == "event":
        archive.write_bytes(archive.read_bytes().replace("演示".encode(), b"changed"))
    elif change == "tail":
        archive.write_bytes(archive.read_bytes() + b"\n")
    elif change == "truncated":
        archive.write_bytes(b"".join(archive.read_bytes().splitlines(keepends=True)[:-1]))
    with pytest.raises(AuditIntegrityError, match=code):
        verify_signed_export(archive, **policy)


def test_even_a_consistent_rewritten_archive_cannot_borrow_the_old_signature(attested, tmp_path):
    _, policy = attested
    replacement = Events(0)
    replacement.append("changed")
    for _ in range(3):
        replacement.append()
    other, updated = tmp_path / "other", tmp_path / "updated"
    export_audit(replacement, other, checkpoint=updated)
    assert verify_export(other, checkpoint=updated)["valid"]
    with pytest.raises(AuditIntegrityError, match="signature_not_trusted"):
        verify_signed_export(other, **policy)
    appended = tmp_path / "appended"
    export_audit(Events(5), appended)
    assert verify_export(appended, checkpoint=tmp_path / "head.json")["valid"]
    with pytest.raises(AuditIntegrityError, match="signature_not_trusted"):
        verify_signed_export(appended, **policy)


def test_missing_verifier_or_bad_trust_policy_cannot_disable_signed_mode(
    attested, monkeypatch, tmp_path
):
    archive, policy = attested
    with pytest.raises(ValueError, match="literal"):
        verify_signed_export(archive, **{**policy, "signer": "*"})
    for value in (-1, False, 2**63):
        with pytest.raises(ValueError, match="minimum"):
            verify_signed_export(archive, **{**policy, "min_sequence": value})
    with pytest.raises(FileNotFoundError):
        verify_signed_export(archive, revocations=tmp_path / "missing", **policy)
    with pytest.raises(ValueError, match="regular"):
        verify_signed_export(archive, **{**policy, "allowed_signers": tmp_path})
    monkeypatch.setenv("PATH", "")
    with pytest.raises(ValueError, match="requires OpenSSH"):
        verify_signed_export(archive, **policy)


def test_signed_verifier_uses_one_open_archive_even_if_path_changes(
    attested, tmp_path, monkeypatch
):
    archive, policy = attested
    real = subprocess.run
    replacement = tmp_path / "replacement"
    export_audit(Events(6), replacement)

    def replace_archive(*args, **kwargs):
        result = real(*args, **kwargs)
        replacement.replace(archive)
        return result

    monkeypatch.setattr(subprocess, "run", replace_archive)
    checked = verify_signed_export(archive, **policy)
    assert checked["checked"] == 4
    assert verify_export(archive)["checked"] == 6


def test_signed_verification_is_offline_and_never_falls_back(attested, monkeypatch, capsys):
    archive, policy = attested
    args = ["blackbox", "audit-check-signed", str(archive)]
    for option, value in policy.items():
        args.extend(["--" + option.replace("_", "-"), str(value)])
    monkeypatch.setattr(sys, "argv", args)
    monkeypatch.setenv("BB_URL", "invalid URL for the offline verifier")
    monkeypatch.delenv("BB_TOKEN", raising=False)
    assert main() == 0
    assert json.loads(capsys.readouterr().out)["signature_verified"]
    Path(policy["signature"]).write_bytes(b"not trusted")
    assert main() == 3
    assert json.loads(capsys.readouterr().out)["code"] == "signature_not_trusted"
