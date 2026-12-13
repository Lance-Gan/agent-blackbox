"""The English demo is a portable, consistent fixture. Its co-located head cannot prove origin."""

import hashlib
import json
import runpy
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts/walkthrough.py"
SAMPLE = ROOT / "docs/demo/english"


def test_walkthrough_verified_without_server_or_project_environment(tmp_path):
    command = subprocess.run(
        [sys.executable, "-I", str(SCRIPT)],
        cwd=tmp_path,
        check=True,
        capture_output=True,
        timeout=30,
    )
    report = json.loads(command.stdout)
    assert report["valid"]
    assert report["archive"]["checked"] == report["archive"]["independently_pinned_through"] == 118
    assert report["recovery_ms"] == 562
    assert report["refund_cents"] == 500_000
    assert report["stock_unchanged"] and report["sandbox_branches"] == 6
    assert (report["predictions"], report["disagreements"]) == (8, 1)


@pytest.mark.parametrize(
    "change,reason",
    [
        ("inventory", "Inventory changed"),
        ("captions", "caption interval"),
        ("video", "Digest mismatch"),
    ],
)
def test_walkthrough_rejects_mismatched_evidence(change, reason, tmp_path, monkeypatch):
    monkeypatch.setattr(sys, "path", sys.path.copy())
    verify = runpy.run_path(str(SCRIPT))["verify"]
    directory = tmp_path / "sample"
    shutil.copytree(SAMPLE, directory)
    name = {
        "inventory": "inventory.json",
        "captions": "walkthrough.en.srt",
        "video": "walkthrough.mp4",
    }[change]
    file = directory / name
    original = hashlib.sha256(file.read_bytes()).hexdigest()
    if change == "inventory":
        snapshot = json.loads(file.read_bytes())
        snapshot["after"][0]["available"] -= 1
        file.write_text(json.dumps(snapshot), encoding="utf-8")
    elif change == "captions":
        text = file.read_text(encoding="utf-8")
        file.write_text(text.replace("00:00:02,620", "00:00:02,600", 1), encoding="utf-8")
    else:
        file.write_bytes(b"not the recorded demo")
    if change != "video":
        # A matching file digest alone must not be enough to pass the business checks.
        sums = directory / "SHA256SUMS"
        digest = hashlib.sha256(file.read_bytes()).hexdigest()
        sums.write_text(
            sums.read_text(encoding="ascii").replace(original, digest), encoding="ascii"
        )
    with pytest.raises(ValueError, match=reason):
        verify(directory)
