"""Verify the kit installation path without access to a Docker daemon."""

import json
import os
import subprocess
import sys
from pathlib import Path

import httpx
import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture()
def kit(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(ROOT / "scripts"))
    import offline_install as install

    platform = "linux/arm64"
    doc = yaml.safe_load((ROOT / "compose.yaml").read_text())
    images = {}
    commit = "b" * 40
    for role, service in (("database", "database"), ("app", "api"), ("secrets", "secrets")):
        images[role] = {
            "source": doc["services"][service]["image"],
            "tag": install.release_tag(role, commit, platform, "a" * 64),
            "fingerprint": "a" * 64,
        }
    record = {"format": install.FORMAT, "commit": commit, "platform": platform, "images": images}
    (tmp_path / "release.json").write_text(json.dumps(record))
    for name in [
        "offline.py",
        "images.tar",
        "openapi.json",
        "compose.yaml",
        "source.tar.gz",
        "README.md",
        "env.example",
        "agent.whl",
        "agent.tgz",
        "agent.tar.gz",
    ]:
        (tmp_path / name).write_text("fixture")
    sums = "".join(f"{install.sha256(path)}  {path.name}\n" for path in tmp_path.iterdir())
    (tmp_path / "SHA256SUMS").write_text(sums)
    assert install.verify_files(tmp_path) == record
    return install, record


@pytest.mark.parametrize(
    "name",
    [
        "offline.py",
        "images.tar",
        "release.json",
        "README.md",
        "agent.whl",
        "openapi.json",
        "compose.yaml",
    ],
)
def test_offline_files_must_match_recorded_bytes(kit, tmp_path, name):
    install, _ = kit
    (tmp_path / name).write_text("altered data")
    with pytest.raises(ValueError, match="mismatched"):
        install.verify_files(tmp_path)


@pytest.mark.parametrize("mode", ["repeated", "missing", "relative", "link"])
def test_ambiguous_paths_or_incomplete_kit_fail(kit, tmp_path, mode):
    install, _ = kit
    sums = tmp_path / "SHA256SUMS"
    entries = sums.read_text().splitlines()
    if mode == "repeated":
        entries.append(entries[0])
    if mode == "missing":
        entries = [s for s in entries if "images.tar" not in s]
    if mode == "relative":
        entries.append("a" * 64 + "  ../relative")
    if mode == "link":
        (tmp_path / "compose.yaml").rename(tmp_path / "copy")
        (tmp_path / "compose.yaml").symlink_to("copy")
    sums.write_text("\n".join(entries))
    with pytest.raises(ValueError):
        install.verify_files(tmp_path)


def test_platform_or_name_conflict_never_invokes_load(kit, tmp_path, monkeypatch):
    install, record = kit
    monkeypatch.setattr(install, "docker", lambda *args: pytest.fail("Must not import"))
    monkeypatch.setattr(install, "native_platform", lambda: "linux/amd64")
    with pytest.raises(ValueError, match="architecture"):
        install.load(tmp_path, record)
    monkeypatch.setattr(install, "native_platform", lambda: "linux/arm64")
    monkeypatch.setattr(install, "existing", lambda name: True)
    monkeypatch.setattr(install, "inspect_image", lambda *args: {"fingerprint": "b" * 64})
    with pytest.raises(ValueError, match="Conflicting"):
        install.load(tmp_path, record)


def test_native_inspection_checks_os_and_arch_on_docker_148(kit, monkeypatch):
    install, _ = kit

    def docker(*args):
        assert args == ("image", "inspect", "local")
        return json.dumps([{"Os": "linux", "Architecture": "amd64"}])

    monkeypatch.setattr(install, "docker", docker)
    with pytest.raises(ValueError, match="platform mismatch"):
        install.inspect_image("local", "linux/arm64")


def test_runtime_identity_covers_entrypoint_and_layers(kit, monkeypatch):
    install, _ = kit
    image = {
        "Os": "linux",
        "Architecture": "arm64",
        "RootFS": {"Layers": ["one"]},
        "Config": {"Cmd": ["start"]},
        "Id": "transient",
    }
    monkeypatch.setattr(install, "docker", lambda *args: json.dumps([image]))

    def fingerprint():
        return install.inspect_image("local", "linux/arm64")["fingerprint"]

    original = fingerprint()
    image["Id"] = "other"
    assert fingerprint() == original
    image["Config"]["Entrypoint"] = ["other"]
    assert fingerprint() != original
    image["Config"].pop("Entrypoint")
    image["RootFS"]["Layers"] = ["one", "two"]
    assert fingerprint() != original


def test_render_preserves_secret_placeholders_and_rejects_service_drift(kit, monkeypatch):
    import package_offline

    _, record = kit
    monkeypatch.setenv("BB_MODEL_KEY", "must-never-export")
    spec = yaml.safe_load((ROOT / "compose.yaml").read_text())
    result = package_offline.render(spec, record)
    assert "must-never-export" not in result
    services = yaml.safe_load(result)["services"]
    for service in services.values():
        assert service["pull_policy"] == "never" and "build" not in service
        assert service["platform"] == "linux/arm64"
    assert services["worker"]["environment"]["BB_MODEL_KEY"] == "${BB_MODEL_KEY:-}"
    assert "BB_MODEL_KEY" not in services["api"]["environment"]
    spec["services"]["other"] = {}
    with pytest.raises(ValueError):
        package_offline.render(spec, record)


@pytest.mark.parametrize("mode", ["complete", "missing", "unlisted", "replaced", "unbound"])
def test_viewer_must_match_checksums_and_release_when_present(kit, tmp_path, mode):
    install, record = kit
    manifest = tmp_path / "release.json"
    viewer = tmp_path / "review.html"
    viewer.write_bytes(b"original")
    if mode != "unbound":
        record["review_sha256"] = install.sha256(viewer)
    manifest.write_text(json.dumps(record))
    if mode == "missing":
        viewer.unlink()
    if mode == "replaced":
        viewer.write_bytes(b"replacement")
    # A re-export with a recalculated checksum must still match the pinned manifest.
    sums = "".join(
        f"{install.sha256(item)}  {item.name}\n"
        for item in tmp_path.iterdir()
        if item.name != "SHA256SUMS" and not (mode == "unlisted" and item == viewer)
    )
    (tmp_path / "SHA256SUMS").write_text(sums)
    if mode == "complete":
        assert install.verify_files(tmp_path) == record
    else:
        with pytest.raises(ValueError, match="offline viewer"):
            install.verify_files(tmp_path)


@pytest.mark.parametrize("failure", ["timeout", "exit", "unavailable"])
def test_temporary_tag_cleanup_is_bounded_and_continues(kit, monkeypatch, capsys, failure):
    import package_offline

    calls = []

    def remove(args, **options):
        assert args[:-1] == ["docker", "image", "rm", "--no-prune"]
        assert options["check"] and 0 < options["timeout"] <= 30
        calls.append(args[-1])
        if len(calls) == 1:
            if failure == "timeout":
                raise subprocess.TimeoutExpired(args, options["timeout"])
            if failure == "exit":
                raise subprocess.CalledProcessError(1, args)
            raise FileNotFoundError("Docker CLI unavailable")

    monkeypatch.setattr(package_offline.subprocess, "run", remove)
    package_offline.remove_temporary_tags(["first", "last"])
    assert calls == ["last", "first"]
    assert "temporary tag last" in capsys.readouterr().err


def test_disposable_compose_is_bounded_even_before_health_checks_start(kit, tmp_path):
    import check_offline

    env = os.environ.copy()
    with pytest.raises(subprocess.TimeoutExpired):
        check_offline.run_compose(
            [sys.executable, "-I", "-c", "import time; time.sleep(60)"], tmp_path, env, timeout=0.2
        )
    with pytest.raises(subprocess.CalledProcessError) as error:
        check_offline.run_compose(
            [sys.executable, "-I", "-c", "raise SystemExit(3)"], tmp_path, env, timeout=10
        )
    assert error.value.returncode == 3
    check_offline.run_compose([sys.executable, "-I", "-c", "pass"], tmp_path, env, timeout=10)


@pytest.mark.parametrize("mode", ["complete", "stale", "missing", "language", "wrong-root", "link"])
def test_kit_compares_served_files_including_lazy_chunks(kit, tmp_path, mode):
    import check_offline

    web = tmp_path / "web"
    (web / "assets").mkdir(parents=True)
    index = b'<html lang="en"><script src="/assets/main.js"></script><div id="root"></div>'
    if mode == "language":
        index = index.replace(b'lang="en"', b'lang="zh-CN"')
    (web / "index.html").write_bytes(index)
    if mode != "missing":
        (web / "assets/main.js").write_bytes(b"entry point")
    (web / "assets/drill.js").write_bytes(b"lazy import")
    if mode == "link":
        (web / "assets/alias.js").symlink_to(web / "assets/main.js")
    seen = []

    def reply(request):
        seen.append(request.url.path)
        path = request.url.path.removeprefix("/") or "index.html"
        if mode == "stale" and path == "assets/drill.js":
            return httpx.Response(200, content=index)
        if mode == "wrong-root" and path == "index.html":
            return httpx.Response(200, content=b"old deployment")
        return httpx.Response(200, content=(web / path).read_bytes())

    with httpx.Client(base_url="http://test", transport=httpx.MockTransport(reply)) as client:
        if mode != "complete":
            with pytest.raises(ValueError):
                check_offline.verify_console(client, web)
            return
        count, digest = check_offline.verify_console(client, web)
        assert count == 3 and len(digest) == 64
        assert sorted(seen) == ["/", "/assets/drill.js", "/assets/main.js"]
        (web / "assets/drill.js").write_bytes(b"new bundle")
        assert check_offline.verify_console(client, web)[1] != digest
