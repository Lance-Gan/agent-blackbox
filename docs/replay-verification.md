# Verify a Time Machine interval

[Console quick start](../README.md) · [中文说明](audit.md#核验回放区间) · [Python SDK](../sdk/python/README.md) · [Format and checks](../sdk/python/src/blackbox_sdk/replay.py)

An operator sees a worker disappear. The next event for that task is several audit numbers later. Was a step lost, or did other tasks run in between? The interval verifier scans the workspace history and compares every event for the selected task, including both endpoints.

## Try it offline

Install the Python client from this checkout using Python 3.10 or later. Run these commands from the repository root. The three examples need no server, model credentials or Docker.

```sh
python -m pip install ./sdk/python

blackbox replay-check docs/demo/english/range.json docs/demo/english/history.ndjson \
  --checkpoint docs/demo/english/head.json

blackbox replay-check examples/replay/lease.json docs/demo/runtime/history.ndjson \
  --checkpoint docs/demo/runtime/head.json

blackbox replay-check examples/replay/review.json docs/demo/events.ndjson \
  --checkpoint docs/demo/head.json
```

| Sample | Verified workspace events | Within selection | What the clock recorded |
| --- | ---: | ---: | --- |
| [English walkthrough](demo/english/README.md) | 118 | 2 | Events #55 and #62 mark the loss and takeover of the candidate worker’s lease, 562 ms apart. |
| [Lease loss and takeover](../examples/replay/lease.json) | 168 | 2 | Events #46 and #51 belong to one session. The intervening events belong to other work. One takeover followed the loss by 857 ms. |
| [Review and write](../examples/replay/review.json) | 43 | 3 | Events #32–34 span 10,793 ms. Of that time, 10,711 ms was spent waiting for review. |

Each row uses a separate archive. Event numbers refer only to that row’s recording. Timings and IDs change on a fresh run. The bundled head and archive are co-located, so a successful check demonstrates internal consistency. For an independent review, keep a trusted head or signer policy outside the system producing the evidence.

## Select the evidence

1. In the [recovery drill](http://127.0.0.1:8787/#simulation/drill), choose **Start capture**, **Run 3 comparisons**, then **Inspect recovery interval**. On any recorded order or session, open **Time Machine** and choose **Compare events**.
2. Set **Start event** (A) and **End event** (B). The state at each endpoint uses only the history up to that event. Inspect **State changes**, **Events** and **Evidence**. A jump to or before A stops the comparison. Click **Longest gap** to isolate one pair.
3. Copy the **Range link** to reopen that task with both event numbers and SHA-256 hashes. A recipient still needs workspace access. Missing or conflicting identifiers stop resolution. Opening the link never approves or reissues an operation.
4. Choose **Export event index**. Under **How to verify this range offline**, copy the suggested command. The file name and endpoint hashes are already filled in. Keep a separate record of the intended task ID and both hashes if another person will deliver the files.

[![Time Machine comparing the beginning and end of one tool session](images/en/comparison.png)](images/en/comparison.png)

Elapsed time includes waiting, queueing and worker scheduling. A long interval alone cannot establish tool latency. When event timestamps move backwards, rely on sequence order. Duration, review wait and longest gap are then unavailable for the affected interval.

## Verify a new investigation

Use an authorized account to export the full workspace history after event B. The following command targets the local demo. In a self-hosted deployment, omit `--demo` and configure `BB_URL` and `BB_TOKEN` for a reader permitted to export workspace history. Work in a protected directory and use fresh output paths.

```sh
umask 077
blackbox --demo audit-export history.ndjson --checkpoint head.json
```

Keep the archive private. It can include sensitive content from other tasks. Obtain the checkpoint for **exactly this archive head** through an independent channel. Rename the downloaded index to `range.json` or use the file name in the copied command. Once exported, verification runs entirely offline.

```sh
blackbox replay-check range.json history.ndjson --checkpoint head.json
```

For a handover, set `SOURCE_ID`, `START_HASH` and `END_HASH` using the original review request. Supply both endpoint hashes together. A different valid interval in the same archive could otherwise satisfy an unpinned request.

```sh
blackbox replay-check range.json history.ndjson --checkpoint head.json \
  --id "$SOURCE_ID" --start-hash "$START_HASH" --end-hash "$END_HASH"
```

If your organization signs the exact audit head, use the [OpenSSH signing procedure](audit.md) and supply your independently maintained trust policy. Set the tenant, signer and minimum sequence from your review policy. Use `--revocations` with a local revocation file when applicable.

```sh
blackbox replay-check-signed range.json history.ndjson \
  --signature head.json.sig --allowed-signers allowed_signers \
  --tenant "$TENANT" --signer "$SIGNER" --min-sequence "$MIN_SEQUENCE" \
  --id "$SOURCE_ID" --start-hash "$START_HASH" --end-hash "$END_HASH"
```

A successful check returns `valid: true` and exit status 0. An integrity mismatch returns status 3. Treat any other failure as an incomplete check. A valid event history can include a refused, failed or unresolved operation. Check receipt and business status separately.

## Python integration

```python
from blackbox_sdk import verify_replay

proof = verify_replay(
    "examples/replay/lease.json",
    "docs/demo/runtime/history.ndjson",
    checkpoint="docs/demo/runtime/head.json",
)
assert proof["valid"] and proof["recoveries"] == 1
print(proof["events_in_range"], proof["elapsed_ms"])
```

`verify_signed_replay` accepts the same two paths and the signature policy as keyword arguments. Both functions accept `source_id`, `start_hash` and `end_hash`. Handle `AuditIntegrityError` as a verification failure.

## Scope of the index

`blackbox.replay-range.v1` is UTF-8 JSON up to 2 MiB with 2–4,096 ordered events. It records the source kind and ID, elapsed milliseconds, and each event's sequence, hash, kind and time. It omits actors, request text, tool arguments, raw observations and receipts. Treat even this smaller file as internal metadata.

The verifier recomputes the workspace hash chain through the exact head, checks the source and the selected task's event sequence, and recomputes the timing summary. It checks the session's prior-event commitment even when A is in the middle of the trace. It never calls a model, replays a write or executes uploaded code. A compromised source can create an entirely new history if it also controls the trust anchor. Keep the two under separate control.
