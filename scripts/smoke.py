"""Live HTTP smoke test. Uses a temporary local demo unless --url points to a demo deployment."""

import argparse
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

import httpx


@contextmanager
def demo_server():
    with socket.socket() as bound:
        bound.bind(("127.0.0.1", 0))
        port = bound.getsockname()[1]
    with tempfile.TemporaryDirectory() as folder:
        env = {
            **{name: value for name, value in os.environ.items() if not name.startswith("BB_")},
            "BB_ENV_FILE": "",
            "BB_DATABASE_URL": "sqlite:///" + str(Path(folder) / "smoke.db"),
            "BB_MODE": "demo",
            "BB_STEP_DELAY_MS": "35",
            "BB_TICK_MS": "20",
            "BB_BACKOFF_MS": "20",
        }
        process = subprocess.Popen(
            [sys.executable, "-m", "blackbox", "demo", "--port", str(port)], env=env
        )
        try:
            yield f"http://127.0.0.1:{port}"
        finally:
            process.terminate()
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def wait_for(client, path, key, expected, timeout=40):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            response = client.get(path)
            if response.status_code == 200 and response.json()[key] == expected:
                return response.json()
        except httpx.TransportError:
            pass
        time.sleep(0.10)
    raise RuntimeError(f"Timed out waiting for {path} to reach {expected}")


def exercise(url):
    with httpx.Client(
        base_url=url, timeout=15, trust_env=False, headers={"X-Blackbox-Client": "console"}
    ) as client:
        wait_for(client, "/readyz", "status", "ready")
        assert client.get("/auth/config").json()["demo"] is True, "Demo mode required"
        cursor = client.get("/v1/overview").raise_for_status().json()["cursor"]
        key = {"Idempotency-Key": uuid.uuid4().hex}
        run = client.post("/v1/demo/start", headers=key).raise_for_status().json()
        assert client.post("/v1/demo/start", headers=key).json()["id"] == run["id"]
        with client.stream(
            "GET", "/v1/events/stream", headers={"Last-Event-ID": str(cursor)}
        ) as stream:
            stream.raise_for_status()
            for line in stream.iter_lines():
                if line.startswith("data: "):
                    event = json.loads(line[6:])
                    if event["run_id"] == run["id"]:
                        assert event["kind"] == "run.queued"
                        break
            else:
                raise AssertionError("No server-sent events returned")
        with client.stream("GET", "/v1/events/stream?mode=cursor&after=0") as stream:
            stream.raise_for_status()
            frames = stream.iter_lines()
            assert next(frames) == "retry: 2000" and next(frames) == ""
            seq = next(frames)
            assert seq.startswith("id: ") and int(seq[4:]) > cursor
            assert next(frames) == "event: cursor"
            assert next(frames) == "data: {}" and next(frames) == ""
        path = "/v1/runs/" + run["id"]
        waiting = wait_for(client, path, "status", "awaiting_approval")
        assert waiting["simulation"]["writes"] == 0
        approval = "/v1/approvals/" + waiting["approval_id"]
        evidence = client.get(approval).raise_for_status().json()
        assert evidence["evidence"]["intent"]["amount_cents"] == 500000
        review = {
            "decision": "approve",
            "fingerprint": evidence["fingerprint"],
            "comment": "HTTP smoke",
        }
        client.post(approval + "/decision", json=review).raise_for_status()
        assert client.post(approval + "/decision", json=review).status_code == 409
        verified = wait_for(client, path, "status", "succeeded")
        assert verified["receipt"]["amount_cents"] == 500000 and verified["output"]["verified"]
        replay = (
            client.post(
                path + "/replay",
                json={"fault": "timeout_once"},
                headers={"Idempotency-Key": uuid.uuid4().hex},
            )
            .raise_for_status()
            .json()
        )
        shadow = wait_for(client, "/v1/runs/" + replay["id"], "status", "succeeded")
        assert shadow["sandbox"] and shadow["retries"] == 1
        assert client.get("/v1/audit/verify").raise_for_status().json()["valid"]
        print(
            "PASS · SSE resume, approval, duplicate decision, settlement, sandbox retry, audit integrity"
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--url", help="A running local demo URL (creates a demo refund and a replay)"
    )
    args = parser.parse_args()
    if args.url:
        exercise(args.url)
    else:
        with demo_server() as endpoint:
            exercise(endpoint)
