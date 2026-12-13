"""Exercise the documented offline command, including its negative controls."""

import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SAMPLE = ROOT / "docs/demo/runtime"
DATA = {
    "passed.json",
    "blocked.json",
    "decisions.json",
    "head.json",
    "history.ndjson",
    "inventory.json",
}


def review(tmp_path, *args):
    return subprocess.run(
        [sys.executable, "-I", str(ROOT / "scripts/runtime_sample.py"), *args],
        capture_output=True,
        text=True,
        cwd=tmp_path,
        timeout=30,
    )


def test_published_runtime_video_and_independent_offline_review(tmp_path):
    rows = (SAMPLE / "SHA256SUMS").read_text(encoding="ascii").splitlines()
    files = {name: digest for digest, name in (line.split() for line in rows)}
    assert len(files) == len(rows)
    assert set(files) == DATA | {"blackbox-runtime.mp4", "blackbox-runtime.zh-CN.srt"}
    for name, digest in files.items():
        assert hashlib.sha256((SAMPLE / name).read_bytes()).hexdigest() == digest
    checked = review(tmp_path)
    assert checked.returncode == 0, checked.stderr
    result = json.loads(checked.stdout)
    assert result["valid"] and result["archive"]["checked"] == 168
    assert (
        result["archive"]["hash"]
        == "015521b2e44eda36532772cd7a53d98270021e0ee3dbb59580154a99090282ad"
    )
    assert result["candidate_units"] == 23 and result["failed_control"] == ["total_units"]
    assert result["branches"] == 12 and result["fixed_menu_predictions"] == 8
    assert result["snapshot_quantity"] == 120
    assert not list(tmp_path.iterdir())


def test_chapters_match_recorded_decisions_and_recovery():
    events = [json.loads(line) for line in (SAMPLE / "history.ndjson").read_bytes().splitlines()]
    trial = json.loads((SAMPLE / "passed.json").read_bytes())
    benchmark = json.loads((SAMPLE / "decisions.json").read_bytes())
    assert events[33]["kind"] == "runtime.blocked"
    assert events[33]["hash"] == trial["spec"]["cases"][0]["event"]["hash"]
    worker = trial["results"][2]["candidate"]["id"]
    for index, kind in [(46, "lease_lost"), (51, "recovered"), (92, "succeeded")]:
        assert events[index]["kind"] == "runtime." + kind
        assert events[index]["data"]["session_id"] == worker
    for side, seq, tool in [
        ("baseline", 59, "delivery.quote"),
        ("candidate", 60, "inventory.check"),
    ]:
        assert events[seq]["data"]["session_id"] == trial["results"][1][side]["id"]
        assert events[seq]["data"]["proposal"]["tool"] == tool
    assert benchmark["preview"]["spec"]["cases"][1]["event"]["sequence"] == 56
    assert benchmark["event"] == {"sequence": 109, "hash": events[109]["hash"]}
    assert events[109]["hash"] == "2e46fceec4010ccab1b013ce0d3975c3da90c830f89f1e6e0a030b8358fcea7a"
    assert all(it["kind"].startswith("runtime.") for it in events[110:])


@pytest.mark.parametrize(
    "change", ["reuse", "score", "truncated", "inventory", "version", "boolean", "duplicate"]
)
def test_offline_review_rejects_changed_or_mixed_evidence(tmp_path, change):
    for name in DATA:
        shutil.copyfile(SAMPLE / name, tmp_path / name)
    if change == "reuse":
        shutil.copyfile(SAMPLE / "passed.json", tmp_path / "blocked.json")
    elif change == "score":
        path = tmp_path / "decisions.json"
        data = json.loads(path.read_bytes())
        data["gate"]["baseline"]["passed"] = 4
        path.write_text(json.dumps(data))
    elif change == "truncated":
        path = tmp_path / "history.ndjson"
        path.write_bytes(b"\n".join(path.read_bytes().splitlines()[:-1]) + b"\n")
    else:
        path = tmp_path / "inventory.json"
        data = json.loads(path.read_bytes())
        if change == "inventory":
            data["after"][1]["available"] -= 1
        elif change == "version":
            for values in data.values():
                values[0]["version"] += 1
        elif change == "boolean":
            data["before"][0]["version"] = True
        body = json.dumps(data)
        if change == "duplicate":
            body = '{"before": [], ' + body[1:]
        path.write_text(body)
    checked = review(tmp_path, tmp_path)
    assert checked.returncode == 1 and not checked.stdout
    assert checked.stderr.startswith("Sample not verified:"), checked.stderr
