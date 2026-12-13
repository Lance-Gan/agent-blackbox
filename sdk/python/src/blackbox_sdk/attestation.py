"""Authenticate an exact archive head using an independently provisioned OpenSSH policy."""

from __future__ import annotations

import re
import shutil
import subprocess
from collections.abc import Callable
from pathlib import Path

from .audit import (
    FORMAT,
    AuditIntegrityError,
    _anchor,
    _canonical,
    _read_record,
    _verify_events,
)
from .client import Data


def _file(value: Path | str) -> Path:
    path = Path(value).resolve(strict=True)
    if not path.is_file():
        raise ValueError("Expected a regular verification file")
    return path


def verify_signed_export(
    path: Path | str,
    *,
    tenant: str,
    signer: str,
    allowed_signers: Path | str,
    signature: Path | str,
    min_sequence: int = 0,
    revocations: Path | str | None = None,
    _visit: Callable[[Data], None] | None = None,
) -> Data:
    """Verify the detached signature, expected scope and every byte of the event chain.

    Supply the signer, tenant, public trust store and minimum head from outside the
    archive. Only the signed checkpoint is passed to the OpenSSH subprocess.
    """
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.+@-]{0,253}", signer):
        raise ValueError("Use one literal signer identity")
    if type(min_sequence) is not int or not 0 <= min_sequence < 2**63:
        raise ValueError("Invalid minimum sequence")
    tool = shutil.which("ssh-keygen")
    if not tool:
        raise ValueError("Signed audit verification requires OpenSSH ssh-keygen with -Y verify")
    detached = _file(signature)
    if not 0 < detached.stat().st_size <= 65536:
        raise AuditIntegrityError("invalid_signature_size")
    command = [
        tool,
        "-Y",
        "verify",
        "-f",
        str(_file(allowed_signers)),
        "-I",
        signer,
        "-n",
        FORMAT,
        "-s",
        str(detached),
    ]
    if revocations is not None:
        command.extend(["-r", str(_file(revocations))])
    with _file(path).open("rb") as stream:
        # The export is canonical NDJSON. Its first complete line is exactly the
        # checkpoint emitted by audit-export, including the final newline.
        header = _anchor(_read_record(stream, 0))
        try:
            completed = subprocess.run(
                command,
                input=_canonical(header) + b"\n",
                timeout=10,
                capture_output=True,
                check=False,
            )
        except subprocess.TimeoutExpired as exc:
            raise AuditIntegrityError("signature_check_timeout") from exc
        if completed.returncode != 0:
            raise AuditIntegrityError("signature_not_trusted")
        if header["tenant"] != tenant:
            raise AuditIntegrityError("unexpected_tenant")
        if header["sequence"] < min_sequence:
            raise AuditIntegrityError("checkpoint_too_old")
        result = _verify_events(stream, header, header, _visit)
    return {
        **result,
        "signature_verified": True,
        "signer": signer,
        "namespace": FORMAT,
        "min_sequence": min_sequence,
    }
