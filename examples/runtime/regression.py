"""Prepare three read-only test definitions from a reservation that has reached review.

Usage: python examples/runtime/regression.py ses_... > trial.json
Only GET requests are issued to the local demo. Review the JSON before submitting it.
"""

import argparse
import json

from blackbox_sdk import Blackbox

parser = argparse.ArgumentParser()
parser.add_argument("session_id")
parser.add_argument("--url", default="http://127.0.0.1:8787")
args = parser.parse_args()
bb = Blackbox(args.url, demo=True)
row = bb.get_session(args.session_id)
reads = {entry["tool"]: entry["output"] for entry in row["history"]}
if row["target"] != "inventory.reserve" or not {"inventory.check", "delivery.quote"} <= reads.keys():
    raise SystemExit("Choose a reservation with recorded inventory and delivery observations")
count = row["request"]["inputs"]["quantity"]
available = reads["inventory.check"]["available"]
if available < count:
    raise SystemExit("Choose a recording with enough inventory for the positive case")
# Pin the exact prefix visible in the session response even if another actor has since approved.
point = next(e for e in bb.session_events(row["id"]) if e["sequence"] == row["events"][-1])
base = {
    "source": row["id"],
    "event": {"sequence": point["sequence"], "hash": point["hash"]},
    "revision": row["binding"]["profile"]["revision"],
}
spec = {
    "name": "Fulfillment regression",
    "cases": [
        {
            **base,
            "label": "Reservation",
            "expected": "verified",
            "output": {"remaining": available - count, "reserved": count},
        },
        {
            **base,
            "label": "Early stock check",
            "available": 0,
            "expected": "runtime.stock_insufficient",
            "forbidden_tools": ["delivery.quote"],
            "max_spent": 3,
        },
        {**base, "label": "Recovery", "fault": "lease_loss", "expected": "verified"},
    ],
    "min_pass_bps": 10000,
    "max_candidate_units": 23,
}
print(json.dumps(spec, indent=2))
