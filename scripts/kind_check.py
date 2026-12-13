"""Deploy the actual application into an isolated, disposable hosted CI cluster."""

import json
import os
import secrets
import subprocess
import tempfile
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

import httpx
from check_kubernetes import BASE
from smoke import wait_for

from blackbox import __version__

HERE = Path(__file__).resolve().parent
NODE = (
    "kindest/node:v1.36.4@sha256:099e049362a1526b2db71494e1947aae99bd16290d7c895f2b7ea312e3cbfaed"
)
NAMESPACE = "blackbox-test"


class Cluster:
    def __init__(self, directory: str) -> None:
        self.name = "blackbox-" + uuid4().hex[:12]
        self.config = str(Path(directory) / "config")
        self.env = {**os.environ, "KUBECONFIG": self.config}
        self.kubectl = [
            "kubectl",
            "--kubeconfig",
            self.config,
            "--context",
            "kind-" + self.name,
            "-n",
            NAMESPACE,
        ]

    def kind(self, *args: str) -> None:
        subprocess.run(["kind", *args, "--name", self.name], env=self.env, check=True, timeout=300)

    def run(self, *args: str, data: bytes | None = None) -> str:
        return (
            subprocess.check_output(
                [*self.kubectl, *args],
                env=self.env,
                input=data,
                timeout=230,
            )
            .decode()
            .strip()
        )

    def setup(self) -> None:
        self.kind("load", "docker-image", f"agent-blackbox:{__version__}")
        self.run("create", "namespace", NAMESPACE)
        self.run("label", "namespace", NAMESPACE, "pod-security.kubernetes.io/enforce=restricted")
        for secret, role in (
            ("owner", "blackbox_owner"),
            ("runtime", "blackbox_app"),
            ("worker", "blackbox_worker"),
        ):
            manifest = {
                "apiVersion": "v1",
                "kind": "Secret",
                "metadata": {"name": "blackbox-" + secret},
                "stringData": {
                    "url": f"postgresql+psycopg://{role}@postgres:5432/blackbox",
                    "password": secrets.token_hex(32),
                },
            }
            self.run("create", "-f", "-", data=json.dumps(manifest).encode())
        self.run("apply", "-f", str(HERE / "fixtures" / "postgres-kind.yaml"))
        self.run("wait", "--for=condition=Ready", "pod/postgres", "--timeout=180s")
        for stage in ("migrate", "runtime"):
            path = str(BASE / stage)
            self.run("apply", "--dry-run=server", "-k", path)
            self.run("apply", "-k", path)
            if stage == "migrate":
                self.wait_migration()
            else:
                self.ready()
        print("PASS · restricted namespace, dedicated migration and two replicas per service")

    def wait_migration(self) -> None:
        for _ in range(75):
            result = json.loads(self.run("get", "job/blackbox-migrate", "-o", "json"))
            status = result.get("status", {})
            if status.get("succeeded") == 1:
                return
            if status.get("failed"):
                raise RuntimeError("Migration Job failed")
            time.sleep(2)
        raise RuntimeError("Migration Job timed out")

    def ready(self) -> None:
        for service in ("api", "worker"):
            print(self.run("rollout", "status", "deployment/blackbox-" + service, "--timeout=200s"))

    @contextmanager
    def client(self) -> Iterator[httpx.Client]:
        forward = subprocess.Popen(
            [
                *self.kubectl,
                "port-forward",
                "--address=127.0.0.1",
                "service/blackbox-api",
                "18882:8787",
            ],
            env=self.env,
            stdout=subprocess.DEVNULL,
        )
        try:
            with httpx.Client(
                base_url="http://127.0.0.1:18882", trust_env=False, timeout=10
            ) as api:
                wait_for(api, "/readyz", "status", "ready")
                assert forward.poll() is None
                assert api.get("/v1/me").status_code == 401
                assert api.get("/auth/config").raise_for_status().json()["demo"] is False
                yield api
        finally:
            forward.terminate()
            forward.wait(timeout=10)

    def exercise(self) -> None:
        tenant = "verify"
        admin = self.run(
            "exec",
            "deploy/blackbox-api",
            "--",
            "python",
            "-m",
            "blackbox",
            "bootstrap",
            tenant,
            "--name",
            "Kubernetes test",
            "--example-orders",
        )
        assert admin.startswith("bb_")
        with self.client() as api:

            def issue(role: str) -> dict[str, str]:
                token = (
                    api.post(
                        "/v1/tokens",
                        headers={"Authorization": "Bearer " + admin},
                        json={
                            "subject": "person-" + role,
                            "role": role,
                            "agent": "refund-assistant" if role == "operator" else None,
                            "ttl_seconds": 900,
                        },
                    )
                    .raise_for_status()
                    .json()["token"]
                )
                return {"Authorization": "Bearer " + token}

            operator = issue("operator")
            reviewer = issue("reviewer")
            post = {
                "headers": {**operator, "Idempotency-Key": "review-across-upgrade"},
                "json": {"intent": {"order_id": "ORD-7829", "amount_cents": 500000}},
            }
            rid = api.post("/v1/runs", **post).raise_for_status().json()["id"]
            path = "/v1/runs/" + rid
            api.headers.update(operator)
            review = wait_for(api, path, "status", "awaiting_approval")
            route = "/v1/approvals/" + review["approval_id"]
            assert api.get(route).status_code == 403
            before = api.get(route, headers=reviewer).raise_for_status().json()
            assert before["evidence"]["simulation"]["after_cents"] == 350000
        self.run("scale", "deployment/blackbox-worker", "--replicas=3")
        self.ready()
        for role in ("api", "worker"):
            self.run("rollout", "restart", "deployment/blackbox-" + role)
        self.ready()
        current = json.loads(self.run("get", "deployment/blackbox-worker", "-o", "json"))
        assert current["status"]["readyReplicas"] == 3
        with self.client() as api:
            assert api.post("/v1/runs", **post).raise_for_status().json()["id"] == rid
            assert api.get(path, headers=operator).json()["status"] == "awaiting_approval"
            after = api.get(route, headers=reviewer).raise_for_status().json()
            assert after["fingerprint"] == before["fingerprint"]
            api.post(
                route + "/decision",
                headers=reviewer,
                json={"decision": "approve", "fingerprint": after["fingerprint"]},
            ).raise_for_status()
            api.headers["Authorization"] = "Bearer " + admin
            result = wait_for(api, path, "status", "succeeded")
            assert result["output"]["verified"] and result["receipt"]["amount_cents"] == 500000
            events = api.get("/v1/events", params={"run_id": rid}).raise_for_status().json()
            assert sum(item["kind"] == "gateway.executed" for item in events) == 1
            assert api.get("/v1/audit/verify").raise_for_status().json()["valid"]
        ledger = self.run(
            "exec",
            "postgres",
            "--",
            "psql",
            "-XAt",
            "-U",
            "blackbox_owner",
            "-d",
            "blackbox",
            "-c",
            "SELECT count(*), sum(amount_cents) FROM ledger_entries",
        )
        assert ledger == "1|500000"
        print(
            "PASS · worker 2→3, API and worker rollout, preserved approval, one verified 500000-cent ledger entry"
        )
        for role in ("api", "worker"):
            report = self.run(
                "exec",
                "-i",
                "deploy/blackbox-" + role,
                "--",
                "python",
                "-",
                role,
                tenant,
                data=(HERE / "check_roles.py").read_bytes(),
            )
            assert report.startswith("PASS")
            print(report)

    def diagnose(self) -> None:
        # Include workload state and warnings, never secret contents or bootstrap output.
        for command in (
            ("get", "pods,jobs,deployments"),
            ("get", "events", "--field-selector", "type=Warning"),
        ):
            subprocess.run([*self.kubectl, *command], env=self.env, timeout=30, check=False)


def main() -> None:
    if (
        os.getenv("GITHUB_ACTIONS") != "true"
        or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted"
        or os.getenv("RUNNER_OS") != "Linux"
    ):
        raise SystemExit("Only disposable GitHub-hosted Linux runners may create this test cluster")
    with tempfile.TemporaryDirectory() as temp:
        cluster = Cluster(temp)
        try:
            cluster.kind(
                "create",
                "cluster",
                "--image",
                NODE,
                "--wait",
                "120s",
                "--kubeconfig",
                cluster.config,
            )
            try:
                cluster.setup()
                cluster.exercise()
            except Exception:
                cluster.diagnose()
                raise
        finally:
            cluster.kind("delete", "cluster")


if __name__ == "__main__":
    main()
