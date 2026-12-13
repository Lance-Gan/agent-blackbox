"""Exercise an offline bundle made by the current checkout in its own disposable project."""

import argparse
import hashlib
import json
import os
import re
import signal
import socket
import subprocess
import sys
import tarfile
import tempfile
import uuid
from contextlib import suppress
from pathlib import Path

import httpx
from build_review import build as build_review
from offline_install import sha256, verify_files
from runtime_sample import collect, verify
from smoke import exercise

ROOT = Path(__file__).resolve().parents[1]


def verify_console(client: httpx.Client, root: Path) -> tuple[int, str]:
    """Compare every served asset with the one installed in the API image."""
    index = root / "index.html"
    if not index.is_file():
        raise ValueError("Missing packaged console")
    html = index.read_text(encoding="utf-8")
    if '<html lang="en"' not in html or 'id="root"' not in html:
        raise ValueError("Expected an English console entry point")
    required = re.findall(r'(?:src|href)="/(assets/[^"]+)"', html)
    manifest = {}
    for file in root.rglob("*"):
        if file.is_symlink():
            raise ValueError("Unexpected link in console")
        if not file.is_file():
            continue
        name = file.relative_to(root).as_posix()
        if name != "index.html" and not re.fullmatch(r"assets/[\w.-]+", name):
            raise ValueError("Unexpected asset path")
        response = client.get("/" if name == "index.html" else "/" + name).raise_for_status()
        digest = sha256(file)
        if hashlib.sha256(response.content).hexdigest() != digest:
            raise ValueError("Served content differs from image: " + name)
        manifest[name] = digest
    if not required or not set(required).issubset(manifest):
        raise ValueError("Missing console dependency")
    canonical = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode()
    return len(manifest), hashlib.sha256(canonical).hexdigest()


def run_compose(args: list[str], folder: Path, env: dict[str, str], timeout: float) -> None:
    # The Compose health timeout starts after container creation. Bound the Docker
    # CLI and its Compose plugin together if the daemon stalls before that point.
    with subprocess.Popen(args, cwd=folder, env=env, start_new_session=os.name == "posix") as child:
        try:
            code = child.wait(timeout=timeout)
        except (subprocess.TimeoutExpired, KeyboardInterrupt):
            if os.name == "posix":
                with suppress(ProcessLookupError):
                    os.killpg(child.pid, signal.SIGTERM)
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    with suppress(ProcessLookupError):
                        os.killpg(child.pid, signal.SIGKILL)
            else:
                child.kill()
            raise
        if code:
            raise subprocess.CalledProcessError(code, args)


def check(archive: Path) -> None:
    expected = archive.with_suffix(".gz.sha256").read_text(encoding="ascii").strip()
    if expected != f"{sha256(archive)}  {archive.name}":
        raise ValueError("Archive does not match its recorded checksum")
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    project = "blackbox-kit-test-" + uuid.uuid4().hex
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    env = {
        k: v for k, v in os.environ.items() if not k.startswith(("BB_", "COMPOSE_", "PYTHONPATH"))
    }
    env.update(
        BB_PORT=str(port),
        BB_MODE="demo",
        BB_PUBLIC_URL=url,
        BB_STEP_DELAY_MS="35",
        BB_TICK_MS="40",
        BB_BACKOFF_MS="50",
    )
    with tempfile.TemporaryDirectory(prefix="bb-kit-verify-") as tmp:
        folder = Path(tmp) / archive.name.removesuffix(".tar.gz")
        with tarfile.open(archive) as compressed:
            for item in compressed:
                if not item.isfile() or Path(item.name).parent != Path(folder.name):
                    raise ValueError("Unexpected archive entry")
                compressed.extract(item, tmp, filter="data")
        record = verify_files(folder)
        if (
            record["commit"] != commit
            or (folder / "offline.py").read_bytes()
            != (ROOT / "scripts/offline_install.py").read_bytes()
        ):
            raise ValueError("This drill only runs a bundle from the current revision")
        if (folder / "review.html").read_bytes() != build_review():
            raise ValueError("The included viewer differs from the current evidence")
        if (folder / "README.md").read_bytes() != (
            ROOT / "docs/offline-quickstart.md"
        ).read_bytes():
            raise ValueError("Offline instructions differ from the current revision")
        print("Verified offline viewer against all three recording archives", flush=True)
        subprocess.run([sys.executable, "offline.py", "load"], cwd=folder, env=env, check=True)
        compose = [
            "docker",
            "compose",
            "--project-name",
            project,
            "--file",
            str(folder / "compose.yaml"),
        ]
        rendered = json.loads(
            subprocess.check_output(
                [*compose, "config", "--format", "json"], cwd=folder, env=env, text=True
            )
        )
        services = rendered["services"]
        assert len(services) == 5 and all(
            s.get("pull_policy") == "never" and "build" not in s for s in services.values()
        )
        assert {s["image"] for s in services.values()} == {
            i["tag"] for i in record["images"].values()
        }
        try:
            run_compose(
                [
                    *compose,
                    "up",
                    "-d",
                    "--no-build",
                    "--pull",
                    "never",
                    "--wait",
                    "--wait-timeout",
                    "150",
                ],
                folder,
                env,
                timeout=180,
            )
            dist = Path(tmp) / "console"
            run_compose([*compose, "cp", "api:/app/web/dist", str(dist)], folder, env, timeout=45)
            with httpx.Client(base_url=url, timeout=15, trust_env=False) as client:
                assert client.get("/openapi.json").raise_for_status().json() == json.loads(
                    (folder / "openapi.json").read_text()
                )
                count, digest = verify_console(client, dist)
                print(f"PASS · {count} console files match the image. SHA-256 {digest}", flush=True)
            evidence = Path(tmp) / "inventory-drill"
            evidence.mkdir(mode=0o700)
            collect(evidence, url)
            proof = verify(evidence)
            assert proof["valid"] and proof["snapshot_quantity"] == 120
            print(
                "PASS · offline runtime, 12 isolated branches, budget control, "
                "8 decisions, unchanged inventory and recomputed audit evidence",
                flush=True,
            )
            exercise(url)
            print(
                "PASS · offline image import, no builds or pulls, live contract and full approval flow",
                commit,
                record["platform"],
            )
        finally:
            run_compose([*compose, "down", "--volumes"], folder, env, timeout=90)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "archive", type=Path, help="A trusted local tar.gz generated by package_offline.py"
    )
    check(parser.parse_args().archive.resolve())
