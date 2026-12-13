"""Draft local labels from at most sixteen recorded proposals. Review labels before evaluation."""

import argparse
import json

from blackbox_sdk import Blackbox

parser = argparse.ArgumentParser()
parser.add_argument("session_id")
parser.add_argument("--url", default="http://127.0.0.1:8787")
args = parser.parse_args()
source = Blackbox(args.url, demo=True).session_decisions(args.session_id)
if not source["points"]:
    raise SystemExit("Choose a session with at least one submitted tool proposal")
cases = [
    {"source": source["id"], "event": point["event"], "expected": point["original"]}
    for point in source["points"][:16]
]
print(
    json.dumps(
        {"name": "Next tool selection", "mode": "local", "cases": cases},
        ensure_ascii=False,
        indent=2,
    )
)
