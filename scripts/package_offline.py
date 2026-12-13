"""Build a private, single-platform offline kit from a committed source tree."""

import argparse
import gzip
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import tomllib
from pathlib import Path
from typing import Any

import yaml
from offline_install import (
    FORMAT,
    docker,
    existing,
    inspect_image,
    native_platform,
    release_tag,
    sha256,
    verify_files,
)

ROOT = Path(__file__).resolve().parents[1]
ROLES = {
    "api": "app",
    "worker": "app",
    "migrate": "app",
    "secrets": "secrets",
    "database": "database",
}


def run(*args: str, cwd: Path, env: dict[str, str]) -> None:
    subprocess.run(args, cwd=cwd, env=env, check=True)


def render(source: dict, release: dict) -> str:
    # Do not run compose config to generate this file. That would interpolate
    # deployment credentials from a developer's shell into the portable YAML.
    if set(source["services"]) != set(ROLES):
        raise ValueError("Update offline mappings for the new services")
    services = {}
    for service, role in ROLES.items():
        item = dict(source["services"][service])
        if item["image"] != release["images"][role]["source"]:
            raise ValueError("Compose image changed for " + service)
        item.pop("build", None)
        item.update(
            image=release["images"][role]["tag"], platform=release["platform"], pull_policy="never"
        )
        services[service] = item
    return yaml.safe_dump(
        {"name": "agent-blackbox-offline", "services": services, "volumes": source["volumes"]},
        sort_keys=False,
    )


def build_clients(source: Path, destination: Path, env: dict[str, str]) -> None:
    # A clean checkout avoids packaging an old dist directory or editable imports.
    staging = source / "dist"
    run(
        sys.executable,
        "scripts/export_openapi.py",
        cwd=source,
        env={**env, "PYTHONPATH": str(source / "src")},
    )
    run(sys.executable, "-I", "scripts/build_review.py", cwd=source, env=env)
    run("uv", "build", "sdk/python", "--out-dir", str(staging), cwd=source, env=env)
    run(
        "npm",
        "ci",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        cwd=source / "sdk/typescript",
        env=env,
    )
    run("npm", "pack", "./sdk/typescript", "--pack-destination", str(staging), cwd=source, env=env)
    for pattern in ("openapi.json", "review.html", "*.whl", "*.tar.gz", "*.tgz"):
        [item] = staging.glob(pattern)
        shutil.copyfile(item, destination / item.name)


def remove_temporary_tags(added: list[str]) -> None:
    """Only remove aliases allocated by this invocation. Never prune or force."""
    for name in reversed(added):
        try:
            subprocess.run(
                ["docker", "image", "rm", "--no-prune", name],
                stdout=subprocess.DEVNULL,
                check=True,
                timeout=20,
            )
        except (OSError, subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
            # Docker Desktop can stall after exporting the layers. Keep the archive
            # and make any outstanding aliases visible without masking a build error.
            print(
                f"Warning: could not remove temporary tag {name} ({type(error).__name__}). "
                "Inspect this tag on the build host.",
                file=sys.stderr,
            )


def pack_images(source: Path, bundle: Path, release: dict[str, Any], env: dict[str, str]) -> None:
    spec = yaml.safe_load((source / "compose.yaml").read_text(encoding="utf-8"))
    platform = release["platform"]
    commit = release["commit"]
    images = release["images"]
    tags = []
    added = []
    try:
        for role, service in (("database", "database"), ("secrets", "secrets"), ("app", "migrate")):
            original = spec["services"][service]["image"]
            if role == "app":
                source_tag = "agent-blackbox-build:" + commit[:12] + "-" + os.urandom(6).hex()
                if existing(source_tag):
                    raise ValueError("Temporary build tag already in use")
                run(
                    "docker",
                    "build",
                    "--platform",
                    platform,
                    "--label",
                    "org.opencontainers.image.revision=" + commit,
                    "-t",
                    source_tag,
                    ".",
                    cwd=source,
                    env=env,
                )
                added.append(source_tag)
            else:
                if "@sha256:" not in original:
                    raise ValueError("Offline dependencies must be pinned by digest")
                source_tag = original
                # Pull only when the digest isn't cached for this platform.
                check = subprocess.run(
                    ["docker", "image", "inspect", original],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    env=env,
                )
                if check.returncode:
                    run(
                        "docker",
                        "image",
                        "pull",
                        "--platform",
                        platform,
                        original,
                        cwd=source,
                        env=env,
                    )
            identifier = inspect_image(source_tag, platform)
            tag = release_tag(role, commit, platform, identifier["fingerprint"])
            if existing(tag):
                if inspect_image(tag, platform)["fingerprint"] != identifier["fingerprint"]:
                    raise ValueError("Existing tag conflicts with this release")
            else:
                docker("image", "tag", source_tag, tag)
                added.append(tag)
            tags.append(tag)
            images[role] = {"source": original, "tag": tag, **identifier}
        (bundle / "compose.yaml").write_text(render(spec, release), encoding="utf-8")
        docker(
            "image", "save", "--platform", platform, "--output", str(bundle / "images.tar"), *tags
        )
        with tarfile.open(bundle / "images.tar") as archive:
            manifest = archive.extractfile("manifest.json")
            assert manifest is not None
            names = [tag for item in json.load(manifest) for tag in item.get("RepoTags") or []]
            if sorted(names) != sorted(tags):
                raise ValueError("Archive contains unexpected image names")
    finally:
        remove_temporary_tags(added)


def pack(out: Path) -> Path:
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    epoch = int(
        subprocess.check_output(["git", "show", "-s", "--format=%ct", commit], cwd=ROOT, text=True)
    )
    platform = native_platform()
    env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith(("BB_", "COMPOSE_", "PYTHONPATH", "VIRTUAL_ENV"))
    }
    env["SOURCE_DATE_EPOCH"] = str(epoch)
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".bb-kit-", dir=out) as work:
        tmp = Path(work)
        source = tmp / "source"
        source.mkdir()
        src_archive = tmp / "source.tar.gz"
        run(
            "git",
            "archive",
            "--format=tar.gz",
            "--output=" + str(src_archive),
            commit,
            cwd=ROOT,
            env=env,
        )
        with tarfile.open(src_archive) as archive:
            archive.extractall(source, filter="data")
        version = tomllib.loads((source / "pyproject.toml").read_text())["project"]["version"]
        label = f"agent-blackbox-{version}-{commit[:12]}-{platform.replace('/', '-')}"
        bundle = tmp / label
        bundle.mkdir()
        final = out / (label + ".tar.gz")
        if final.exists() or final.with_suffix(".gz.sha256").exists():
            raise FileExistsError("Use a new --out-dir to preserve " + str(final))
        shutil.move(src_archive, bundle / "source.tar.gz")
        shutil.copyfile(source / "scripts/offline_install.py", bundle / "offline.py")
        shutil.copyfile(source / "docs/offline-quickstart.md", bundle / "README.md")
        shutil.copyfile(source / ".env.example", bundle / "env.example")
        release = {
            "format": FORMAT,
            "commit": commit,
            "platform": platform,
            "version": version,
            "images": {},
        }
        build_clients(source, bundle, env)
        release["review_sha256"] = sha256(bundle / "review.html")
        pack_images(source, bundle, release, env)
        (bundle / "release.json").write_text(json.dumps(release, indent=2, sort_keys=True) + "\n")
        sums = "".join(f"{sha256(path)}  {path.name}\n" for path in sorted(bundle.iterdir()))
        (bundle / "SHA256SUMS").write_text(sums, encoding="ascii")
        verify_files(bundle)
        archive_file = tmp / final.name
        with (
            archive_file.open("wb") as raw,
            gzip.GzipFile(
                filename="", fileobj=raw, mode="wb", compresslevel=3, mtime=epoch
            ) as stream,
            tarfile.open(fileobj=stream, mode="w|") as output,
        ):
            for file in sorted(bundle.iterdir()):
                header = tarfile.TarInfo(label + "/" + file.name)
                header.size = file.stat().st_size
                header.mode = 0o644
                header.mtime = epoch
                with file.open("rb") as contents:
                    output.addfile(header, contents)
        checksum = sha256(archive_file)
        os.link(archive_file, final)
        with final.with_suffix(".gz.sha256").open("x", encoding="ascii") as target:
            target.write(f"{checksum}  {final.name}\n")
        print("Verified offline kit", final, checksum)
        return final


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out-dir", type=Path, default=ROOT / "dist")
    args = parser.parse_args()
    pack(args.out_dir.resolve())
