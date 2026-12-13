"""Hold two SSE streams open across API shutdown and resume on a replacement process."""

import json
import os
import socket
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

import httpx
from smoke import wait_for

STREAM = "/v1/events/stream"


@contextmanager
def serve(env):
    with socket.socket() as bound:
        bound.bind(("127.0.0.1", 0))
        port = bound.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    with (
        subprocess.Popen(
            [sys.executable, "-m", "blackbox", "api", "--port", str(port)],
            env={**env, "BB_PUBLIC_URL": url},
        ) as process,
        httpx.Client(
            base_url=url,
            timeout=12,
            trust_env=False,
            headers={"X-Blackbox-Client": "console"},
        ) as api,
    ):
        try:
            wait_for(api, "/readyz", "status", "ready")
            assert process.poll() is None
            assert api.get("/auth/config").raise_for_status().json()["demo"] is True
            yield process, api
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    process.kill()


def submit(api, key):
    return (
        api.post("/v1/demo/start", headers={"Idempotency-Key": key}).raise_for_status().json()["id"]
    )


def lines(response):
    frames = response.raise_for_status().iter_lines()
    assert next(frames) == "retry: 2000" and next(frames) == ""
    return frames


def exercise(directory):
    # Only the API processes touch this temporary database. No worker is running,
    # so the only events during the reconnect gap are the controlled submissions.
    env = {
        **{key: value for key, value in os.environ.items() if not key.startswith("BB_")},
        "BB_DATABASE_URL": "sqlite:///" + str(directory / "events.db"),
        "BB_ENV_FILE": "",
        "BB_MODE": "demo",
    }
    subprocess.run([sys.executable, "-m", "blackbox", "init"], env=env, check=True, timeout=45)
    with serve(env) as (process, api):
        run = submit(api, "drain-start")
        cursor = api.get("/v1/overview").raise_for_status().json()["cursor"]
        with (
            api.stream("GET", STREAM, params={"after": cursor}) as audit,
            api.stream("GET", STREAM, params={"after": cursor, "mode": "cursor"}) as updates,
        ):
            readers = [lines(stream) for stream in (audit, updates)]
            start = time.monotonic()
            process.terminate()
            try:
                # Wait before closing either client. A stuck stream must not be
                # hidden by the test itself releasing its socket.
                process.wait(timeout=8)
            except subprocess.TimeoutExpired as exc:
                raise AssertionError("Live SSE streams prevented API shutdown") from exc
            elapsed = round(time.monotonic() - start, 3)
            assert all(list(reader) == [] for reader in readers), "Expected a normal stream EOF"
    with serve(env) as (_, api):
        assert submit(api, "drain-start") == run
        expected = [submit(api, key) for key in ("drain-second", "drain-third")]
        with api.stream("GET", STREAM, headers={"Last-Event-ID": str(cursor)}) as audit:
            rows = lines(audit)
            for index, run_id in enumerate(expected, start=1):
                assert next(rows) == f"id: {cursor + index}"
                assert next(rows) == "event: audit"
                event = json.loads(next(rows).removeprefix("data: "))
                assert (event["sequence"], event["run_id"]) == (cursor + index, run_id)
                assert next(rows) == ""
        with api.stream("GET", STREAM, params={"after": cursor, "mode": "cursor"}) as updates:
            rows = lines(updates)
            assert next(rows) == f"id: {cursor + len(expected)}"
            assert next(rows) == "event: cursor" and next(rows) == "data: {}"
        proof = api.get("/v1/audit/verify").raise_for_status().json()
        assert proof["valid"] and proof["checked"] == cursor + len(expected)
    print(
        f"PASS · SSE drained in {elapsed}s, two resumed audit events, one coalesced cursor, no duplicate"
    )


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        exercise(Path(folder))
