"""Offline Kustomize contract checks. No connection to a Kubernetes API server."""

import subprocess
from pathlib import Path
from typing import Any

import yaml

BASE = Path(__file__).resolve().parents[1] / "deploy" / "kubernetes"


def render(stage: str) -> list[dict[str, Any]]:
    raw = subprocess.check_output(["kubectl", "kustomize", str(BASE / stage)], timeout=30)
    return list(yaml.safe_load_all(raw))


def main() -> None:
    documents = render("migrate") + render("runtime")
    resources = {(doc["kind"], doc["metadata"]["name"]): doc for doc in documents}
    assert len(resources) == len(documents)
    assert {doc["kind"] for doc in documents} == {
        "Deployment",
        "Job",
        "ConfigMap",
        "Service",
        "PodDisruptionBudget",
        "NetworkPolicy",
    }
    configs = {name: doc["data"] for (kind, name), doc in resources.items() if kind == "ConfigMap"}
    assert all(
        not any(key.endswith(("KEY", "TOKEN", "PASSWORD", "SECRET")) for key in config)
        for config in configs.values()
    )
    workload = {}
    for role, secrets in (
        ("migrate", {"owner", "runtime", "worker"}),
        ("api", {"runtime"}),
        ("worker", {"worker"}),
    ):
        name = "blackbox-" + role
        kind = "Job" if role == "migrate" else "Deployment"
        spec = resources[kind, name]["spec"]
        tmpl = spec["template"]
        labels = tmpl["metadata"]["labels"]
        assert labels["app.kubernetes.io/component"] == role
        pod = tmpl["spec"]
        assert pod["automountServiceAccountToken"] is False
        assert pod["securityContext"] == {
            "runAsNonRoot": True,
            "runAsUser": 10001,
            "runAsGroup": 10001,
            "fsGroup": 10001,
            "seccompProfile": {"type": "RuntimeDefault"},
        }
        assert not pod.get("initContainers")
        (container,) = pod["containers"]
        assert container["securityContext"] == {
            "readOnlyRootFilesystem": True,
            "allowPrivilegeEscalation": False,
            "capabilities": {"drop": ["ALL"]},
        }
        assert {vol["name"] for vol in pod["volumes"]} == secrets | {"tmp"}
        for volume in pod["volumes"]:
            if volume["name"] != "tmp":
                assert volume["secret"] == {
                    "secretName": "blackbox-" + volume["name"],
                    "defaultMode": 0o440,
                    "items": [{"key": "password", "path": "password"}],
                }
        assert {vol["name"] for vol in container["volumeMounts"] if vol.get("readOnly")} == secrets
        env = {}
        for source in container.get("envFrom", []):
            env.update(configs[source["configMapRef"]["name"]])
        for entry in container["env"]:
            var = entry["name"]
            if "value" in entry:
                env[var] = entry["value"]
            else:
                ref = entry["valueFrom"]["secretKeyRef"]
                if var == "BB_DATABASE_URL":
                    db = {"migrate": "owner", "api": "runtime", "worker": "worker"}[role]
                    assert ref == {"name": "blackbox-" + db, "key": "url"}
                else:
                    assert role in {"api", "worker"} and ref["name"] == name + "-auth"
                    assert ref["optional"] is True
        assert env["BB_MODE"] == "self-hosted"
        workload[role] = container["image"]
        if role == "migrate":
            assert container["args"] == ["init"] and spec["backoffLimit"] == 0
            continue
        assert spec["replicas"] == 2 and spec["strategy"]["rollingUpdate"]["maxUnavailable"] == 0
        assert resources["PodDisruptionBudget", name]["spec"]["selector"] == spec["selector"]
        assert env["BB_EMBEDDED_WORKER"] == "false"
        assert env["BB_PUBLIC_URL"].startswith("https://")
        for probe in ("startupProbe", "readinessProbe", "livenessProbe"):
            if role == "api":
                assert env["BB_MANAGED_API"] == "true"
                assert container[probe]["httpGet"]["httpHeaders"] == [
                    {"name": "Host", "value": "127.0.0.1"}
                ]
            else:
                assert "BB_MANAGED_API" not in env
                assert env["BB_HEARTBEAT_FILE"] in container[probe]["exec"]["command"][-1]
    assert len(set(workload.values())) == 1
    service = resources["Service", "blackbox-api"]["spec"]
    assert service["type"] == "ClusterIP"
    assert (
        service["selector"]
        == resources["Deployment", "blackbox-api"]["spec"]["selector"]["matchLabels"]
    )
    for name in ("blackbox-migrate", "blackbox-runtime"):
        network = resources["NetworkPolicy", name]["spec"]
        assert network["ingress"] == [] and set(network["policyTypes"]) == {"Ingress", "Egress"}
        assert all(entry["to"] and entry["ports"] for entry in network["egress"])
        assert {port["port"] for entry in network["egress"] for port in entry["ports"]} == {
            53,
            5432,
        }
    print(
        "PASS · offline Kustomize, workload identities, probes, pod restrictions and network defaults"
    )


if __name__ == "__main__":
    main()
