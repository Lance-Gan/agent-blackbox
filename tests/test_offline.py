"""Verify the kit installation path without access to a Docker daemon."""

import json
from pathlib import Path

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
