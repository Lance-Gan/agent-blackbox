"""Build a portable, network-free viewer for the three published demo recordings."""

import argparse
import base64
import hashlib
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import walkthrough
from runtime_sample import ROOT, verify

SOURCE = ROOT / "web/review"
DEMO = ROOT / "docs/demo"
RUNTIME = DEMO / "runtime"
FILES = {
    "runtime": {
        "blackbox-runtime.mp4",
        "blackbox-runtime.zh-CN.srt",
        "history.ndjson",
        "head.json",
        "decisions.json",
        "passed.json",
        "blocked.json",
        "inventory.json",
    },
    "refund": {"blackbox.mp4", "blackbox.zh-CN.srt", "events.ndjson", "head.json", "ledger.json"},
}


def encode(content: bytes) -> str:
    return base64.b64encode(content).decode("ascii")


def embedded(folder, names):
    manifest = (folder / "SHA256SUMS").read_text(encoding="ascii").splitlines()
    checks = {name: value for value, name in (row.split() for row in manifest)}
    if names != set(checks) or len(names) != len(manifest):
        raise ValueError("Unexpected recording files")
    data = {}
    for name, expected in checks.items():
        raw = (folder / name).read_bytes()
        if hashlib.sha256(raw).hexdigest() != expected:
            raise ValueError(f"Digest mismatch for {name}")
        data[name] = {"hash": expected, "value": encode(raw)}
    return data


def build():
    from blackbox_sdk import verify_export

    # Only the fixed demo assets are inputs. No runtime config, credentials,
    # workspace data, environment interpolation, or requests to a live service.
    walkthrough.verify()
    sample = verify(RUNTIME)
    refund = verify_export(DEMO / "events.ndjson", checkpoint=DEMO / "head.json")
    if sample["archive"]["checked"] != 168 or refund["checked"] != 43:
        raise ValueError("Review the chapter mapping for the new recordings")
    assets = {
        "walkthrough": embedded(walkthrough.SAMPLE, walkthrough.FILES),
        "runtime": embedded(RUNTIME, FILES["runtime"]),
        "refund": embedded(DEMO, FILES["refund"]),
    }
    version = json.loads((ROOT / "web/package.json").read_bytes())["version"]
    page = (SOURCE / "review.html").read_text(encoding="utf-8")
    css = (SOURCE / "review.css").read_text(encoding="utf-8").encode()
    pins = {
        key: {name: item["hash"] for name, item in files.items()} for key, files in assets.items()
    }
    script = (SOURCE / "review.js").read_text(encoding="utf-8")
    if script.count("__BB_PINS__") != 1:
        raise ValueError("Missing digest pins in script")
    script = script.replace("__BB_PINS__", json.dumps(pins, separators=(",", ":"))).encode()
    logo = (ROOT / "web/src/mark.svg").read_text(encoding="utf-8").encode()
    for key, value in {
        "LOGO": encode(logo),
        "VERSION": version,
        "CSS_HASH": encode(hashlib.sha256(css).digest()),
        "CSS": css.decode(),
        "JS_HASH": encode(hashlib.sha256(script).digest()),
        "JS": script.decode(),
        # Plain filenames are allowlisted above and values use the base64 alphabet.
        "DATA": json.dumps(assets, separators=(",", ":")),
    }.items():
        token = f"__BB_{key}__"
        if token not in page:
            raise ValueError(f"Template missing {token}")
        page = page.replace(token, value)
    return page.encode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "dist/review.html")
    args = parser.parse_args()
    content = build()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    try:
        with args.output.open("xb") as output:
            output.write(content)
    except FileExistsError:
        parser.error("Destination exists. Use --output with a new filename.")
    print(args.output, len(content), "bytes", hashlib.sha256(content).hexdigest())


if __name__ == "__main__":
    main()
