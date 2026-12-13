"""Keep the runtime, API, clients and self-hosted release manifests in lockstep."""

import json
import re
import tomllib
from pathlib import Path

from blackbox_sdk import __version__ as sdk_version

from blackbox import __version__

BASE = Path(__file__).resolve().parents[1]


def test_release_tracks_python_browser_and_client_packages():
    assert re.fullmatch(r"\d+\.\d+\.\d+", __version__)
    assert sdk_version == __version__
    for folder in ("", "sdk/python"):
        metadata = tomllib.loads((BASE / folder / "pyproject.toml").read_text())
        assert metadata["project"]["version"] == __version__
    for folder in ("web", "sdk/typescript"):
        root = BASE / folder
        package = json.loads((root / "package.json").read_text())
        locked = json.loads((root / "package-lock.json").read_text())
        assert (
            package["version"]
            == locked["version"]
            == locked["packages"][""]["version"]
            == __version__
        )


def test_release_image_tag_and_container_metadata():
    tag = f"agent-blackbox:{__version__}"
    for file in (
        "compose.yaml",
        "deploy/kubernetes/runtime/worker.yaml",
        "deploy/kubernetes/runtime/api.yaml",
        "deploy/kubernetes/migrate/job.yaml",
        ".github/workflows/verify.yml",
    ):
        assert re.findall(r"agent-blackbox:[\w.-]+", (BASE / file).read_text()) == [tag], file
    assert f'org.opencontainers.image.version="{__version__}"' in (BASE / "Dockerfile").read_text()
