"""Verify a trusted release and load its Linux images. Python 3.10+ standard library only."""

import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

FORMAT = "agent-blackbox-offline-v1"
HEX = r"[a-f0-9]{64}"
TAG = r"agent-blackbox-offline/(app|database|secrets):[a-f0-9]{12}-(amd64|arm64)-[a-f0-9]{12}"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while block := stream.read(1024 * 1024):
            digest.update(block)
    return digest.hexdigest()


def docker(*args: str) -> str:
    return subprocess.check_output(["docker", *args], text=True).strip()


def native_platform() -> str:
    platform = docker("version", "--format", "{{.Server.Os}}/{{.Server.Arch}}")
    if platform not in ("linux/amd64", "linux/arm64"):
        raise ValueError("This bundle needs a Linux amd64 or arm64 Docker daemon")
    return platform


def inspect_image(tag: str, platform: str) -> dict[str, str]:
    # All bundles target the daemon’s native architecture. API 1.48 lacks
    # inspect --platform, so check the inspected platform before using any data.
    info = json.loads(docker("image", "inspect", tag))[0]
    if f"{info['Os']}/{info['Architecture']}" != platform:
        raise ValueError("Image platform mismatch for " + tag)
    # Multi-platform indexes and local Docker image stores may expose different IDs.
    # Bind the selected root filesystem and execution configuration independently.
    identity = {
        "platform": platform,
        "layers": info["RootFS"]["Layers"],
        "config": {
            name: info["Config"].get(name) or None
            for name in (
                "User",
                "Entrypoint",
                "Cmd",
                "Env",
                "WorkingDir",
                "Healthcheck",
                "Labels",
                "ExposedPorts",
                "Volumes",
                "StopSignal",
                "OnBuild",
                "Shell",
            )
        },
    }
    encoded = json.dumps(identity, sort_keys=True, separators=(",", ":")).encode()
    return {"image_id": info["Id"], "fingerprint": hashlib.sha256(encoded).hexdigest()}


def existing(tag: str) -> bool:
    return bool(docker("image", "ls", "--format", "{{.ID}}", tag))


def verify_files(root: Path) -> dict[str, Any]:
    lines = (root / "SHA256SUMS").read_text(encoding="ascii").splitlines()
    checked = set()
    for line in lines:
        match = re.fullmatch(f"({HEX})  ([A-Za-z0-9][A-Za-z0-9._-]*)", line)
        if not match:
            raise ValueError("Invalid checksum entry")
        expected, name = match.groups()
        item = root / name
        if name in checked or item.is_symlink() or not item.is_file() or sha256(item) != expected:
            raise ValueError("Missing, duplicate, or mismatched file: " + name)
        checked.add(name)
    required = {
        "compose.yaml",
        "images.tar",
        "openapi.json",
        "release.json",
        "offline.py",
        "source.tar.gz",
        "README.md",
        "env.example",
    }
    if not required.issubset(checked) or not all(
        any(name.startswith("agent") and name.endswith(ext) for name in checked)
        for ext in (".whl", ".tgz", ".tar.gz")
    ):
        raise ValueError("Incomplete release")
    data: dict[str, Any] = json.loads((root / "release.json").read_text(encoding="utf-8"))
    if (
        data.get("format") != FORMAT
        or not re.fullmatch("[a-f0-9]{40}", data["commit"])
        or data["platform"] not in ("linux/amd64", "linux/arm64")
        or set(data["images"]) != {"app", "database", "secrets"}
    ):
        raise ValueError("Incorrect release manifest")
    # Older v1 archives did not include the optional browser viewer.
    viewer = root / "review.html"
    has_viewer = "review_sha256" in data or viewer.exists() or viewer.is_symlink()
    if has_viewer and ("review.html" not in checked or data.get("review_sha256") != sha256(viewer)):
        raise ValueError("Missing or mismatched offline viewer")
    for role, record in data["images"].items():
        tag = record["tag"]
        if (
            not re.fullmatch(TAG, tag)
            or not re.fullmatch(HEX, record["fingerprint"])
            or tag != release_tag(role, data["commit"], data["platform"], record["fingerprint"])
        ):
            raise ValueError("Incorrect image reference")
    return data


def release_tag(role: str, commit: str, platform: str, fingerprint: str) -> str:
    return (
        f"agent-blackbox-offline/{role}:{commit[:12]}-{platform.split('/')[1]}-{fingerprint[:12]}"
    )


def verify_images(release: dict[str, Any], *, missing_ok: bool = False) -> None:
    for image in release["images"].values():
        tag = image["tag"]
        if missing_ok and not existing(tag):
            continue
        if inspect_image(tag, release["platform"])["fingerprint"] != image["fingerprint"]:
            raise ValueError("Conflicting or unexpected image: " + tag)


def load(root: Path, release: dict[str, Any]) -> None:
    if native_platform() != release["platform"]:
        raise ValueError("Wrong architecture, expected " + release["platform"])
    verify_images(release, missing_ok=True)
    docker("image", "load", "--input", str(root / "images.tar"), "--platform", release["platform"])
    verify_images(release)
    print("Verified all three Docker images. No containers were started.")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "action", choices=("check", "load"), help="Verify files, optionally load images"
    )
    args = parser.parse_args()
    root = Path(__file__).resolve().parent
    try:
        release = verify_files(root)
        print("Verified release", release["commit"], release["platform"])
        if args.action == "load":
            load(root, release)
    except (ValueError, OSError, KeyError, TypeError, subprocess.CalledProcessError) as error:
        print("Offline verification failed:", error, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
