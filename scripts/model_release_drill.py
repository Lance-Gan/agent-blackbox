"""Prove admission across a cold deployment using a private HTTPS fixture and separate processes."""

import json
import os
import socket
import subprocess
import sys
import tempfile
import time
from contextlib import ExitStack, contextmanager
from pathlib import Path

import httpx
from connector_drill import ROOT, Blackbox, Role, identities, process, serve, wait_for


def exercise():
    with ExitStack() as stack:
        folder = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="blackbox-release-")))
        merchant, endpoint = stack.enter_context(serve(folder))
        db_url = "sqlite:///" + str(folder / "runtime.db")
        operator, reviewer, admin = identities(db_url, (Role.OPERATOR, Role.REVIEWER, Role.ADMIN))
        base = {
            **{k: v for k, v in os.environ.items() if not k.startswith("BB_")},
            "PYTHONPATH": str(ROOT / "src"),
            "BB_ENV_FILE": "",
            "BB_DATABASE_URL": db_url,
            "BB_MODE": "self-hosted",
            "BB_TICK_MS": "25",
            "BB_BACKOFF_MS": "80",
            "BB_INTEGRATION_TENANT": "merchant",
            "BB_CONNECTOR": "http",
            "BB_CONNECTOR_URL": endpoint,
            "BB_CONNECTOR_TOKEN": merchant.api_key,
            "BB_MODEL_URL": endpoint + "/responses",
            "BB_MODEL_KEY": merchant.model_key,
            "BB_MODEL_RELEASE_REQUIRED": "true",
            "BB_OUTBOUND_CA_FILE": str(folder / "ca.pem"),
        }

        @contextmanager
        def deployment(**config):
            with socket.socket() as bound:
                bound.bind(("127.0.0.1", 0))
                port = bound.getsockname()[1]
            url = f"http://127.0.0.1:{port}"
            env = {**base, "BB_PUBLIC_URL": url, **config}
            with process(folder, env, "api", "--port", str(port)), process(folder, env, "worker"):
                with httpx.Client(base_url=url, trust_env=False) as http:
                    wait_for(http, "/readyz", "status", "ready", timeout=15)

                def cli(*args, code=0):
                    result = subprocess.run(
                        [sys.executable, "-m", "blackbox_sdk", "--compact", *args],
                        env={
                            "PATH": os.environ["PATH"],
                            "PYTHONPATH": str(ROOT / "sdk/python/src"),
                            "BB_TOKEN": admin,
                            "BB_URL": url,
                        },
                        cwd=folder,
                        capture_output=True,
                        text=True,
                        timeout=20,
                    )
                    assert result.returncode == code, result.stderr
                    return json.loads(result.stdout)

                yield (
                    Blackbox(url, token=operator),
                    Blackbox(url, token=reviewer),
                    Blackbox(url, token=admin),
                    cli,
                )

        with deployment(
            BB_MODEL_NAME="prior-router",
            BB_CANDIDATE_MODEL="fixture-router",
            BB_CANDIDATE_INPUT_PRICE_PER_MILLION="1",
            BB_CANDIDATE_OUTPUT_PRICE_PER_MILLION="2",
        ) as (agent, _, owner, cli):
            assert cli("model-release", code=3)["state"] == "pending"
            assert (
                agent.refund("ORD-TEST", 500000, model="remote", key="before")["error"]
                == "model.release_missing"
            )
            assert not merchant.calls
            comparison = owner.evaluate(
                key="qualification", baseline="local-v2", candidate="candidate"
            )
            timeout = time.monotonic() + 25
            while comparison["status"] in ("queued", "running") and time.monotonic() < timeout:
                time.sleep(0.1)
                comparison = owner.evaluation(comparison["id"])
            assert comparison["status"] == "completed"
            result = owner.gate(
                comparison["id"], {"min_model_calls": 10, "min_cases": 16, "max_cost_usd": 0.01}
            )
            calls = merchant.calls["responses"]
            assert result["passed"] and calls >= 10 and set(merchant.calls) == {"responses"}
            pin = cli("release-pin", comparison["id"], "--max-cost-usd", "0.01")
            assert pin == owner.release_pin(comparison["id"], {"max_cost_usd": 0.01})
            assert (
                result["event_hash"] == pin["event_hash"] and not owner.model_release()["allowed"]
            )
        promoted = {
            "BB_MODEL_RELEASE": json.dumps(pin, separators=(",", ":")),
            "BB_MODEL_NAME": "fixture-router",
            "BB_INPUT_PRICE_PER_MILLION": "1",
            "BB_OUTPUT_PRICE_PER_MILLION": "2",
        }

        with deployment(**promoted) as (agent, review, owner, cli):
            assert cli("model-release")["state"] == "approved"
            result = agent.refund("ORD-TEST", 500000, model="remote", key="after")
            pending = agent.wait(result["id"], interval=0.05, timeout=15)
            assert (
                pending["status"] == "awaiting_approval" and merchant.calls["payments.refund"] == 0
            )
            evidence = review.evidence(pending["approval_id"])
            review.decide(evidence["id"], "approve", fingerprint=evidence["fingerprint"])
            done = agent.wait(result["id"], interval=0.05, timeout=15)
            assert done["output"]["verified"] and done["receipt"]["amount_cents"] == 500000
            assert (
                merchant.calls["responses"] == calls + 1 and merchant.calls["payments.refund"] == 1
            )
            before = merchant.calls.copy()
            version = owner.policy()
            owner.update_policy(
                {**version["policy"], "auto_limit_cents": 90000}, revision=version["revision"]
            )
            assert cli("model-release", code=3)["reason"] == "model.release_policy"
            blocked = agent.refund("ORD-TEST", 200000, model="remote", key="drift")
            assert blocked["status"] == "blocked" and blocked["error"] == "model.release_policy"
            assert owner.verify_audit()["valid"] and before == merchant.calls
        print(
            json.dumps(
                {
                    "result": "PASS",
                    "transport": "https-model-release",
                    "cases": 16,
                    "fixture_model_calls": calls,
                    "before_pin_egress": 0,
                    "payments": 1,
                    "after_drift_egress": 0,
                    "audit_verified": True,
                }
            ),
            flush=True,
        )


if __name__ == "__main__":
    exercise()
