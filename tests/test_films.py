"""The film player is an isolated publication, separate from the offline evidence kit."""

import hashlib
import json
import re
import runpy
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts/build_films.py"
films = runpy.run_path(str(SCRIPT))


def test_only_the_two_films_and_player_are_published(tmp_path):
    site = tmp_path / "public"
    command = [sys.executable, "-I", str(SCRIPT), "--output", str(site)]
    subprocess.run(command, cwd=tmp_path, check=True, timeout=30)
    assert {p.name for p in site.iterdir()} == {
        ".nojekyll",
        "index.html",
        "player.js",
        "player.css",
        "trailer.webp",
        "demo.webp",
        "product-film.mp4",
        "walkthrough.mp4",
    }
    for source in ["films/product-film.mp4", "demo/english/walkthrough.mp4"]:
        assert (site / Path(source).name).read_bytes() == (ROOT / "docs" / source).read_bytes()
    page = (site / "index.html").read_text(encoding="utf-8")
    assert "__FILM_CAPTIONS__" not in page
    data = json.loads(
        re.search(r'<script id="captions" type="application/json">(.*?)</script>', page, re.S)[1]
    )
    assert set(data) == {"trailer", "demo"}
    for name, count, end in [("trailer", 15, 52_000), ("demo", 20, 72_680)]:
        lines = data[name]
        assert len(lines) == count
        assert lines[0]["start"] == 0 and lines[-1]["end"] == end
        assert all(line["en"] and line["zh"] for line in lines)
        assert [line["end"] for line in lines[:-1]] == [line["start"] for line in lines[1:]]
    (site / "existing.txt").write_bytes(b"preserve")
    with pytest.raises(FileExistsError):
        films["write_site"](site)
    assert (site / "existing.txt").read_bytes() == b"preserve"


def test_digest_checks_never_expand_the_publish_set(tmp_path):
    checked = films["checked"]
    path = tmp_path / "video.mp4"
    manifest = tmp_path / "SHA256SUMS"
    digest = hashlib.sha256(b"original").hexdigest()
    entry = f"{digest}  video.mp4\n"
    manifest.write_text(entry + f"{digest}  other.json\n")
    path.write_bytes(b"original")
    assert checked(tmp_path, {path.name}) == {path.name: b"original"}
    path.write_bytes(b"replaced")
    with pytest.raises(ValueError, match="Digest mismatch"):
        checked(tmp_path, {path.name})
    path.unlink()
    path.symlink_to(manifest)
    with pytest.raises(ValueError, match="regular file"):
        checked(tmp_path, {path.name})
    for invalid in [entry * 2, f"{digest}  ../unexpected\n"]:
        manifest.write_text(invalid)
        with pytest.raises(ValueError, match="manifest"):
            checked(tmp_path, {path.name})


@pytest.mark.parametrize(
    "broken",
    [
        b"2\n00:00:00,000 --> 00:00:01,000\ncaption",
        b"1\n00:00:00,010 --> 00:00:01,000\ncaption",
        b"1\n00:00:00,000 --> 00:00:01,001\ncaption",
        b"1\n00:00:00,000 --> 00:00:00,000\ncaption",
        b"1\n00:00:00,000 --> 00:60:00,000\ncaption",
    ],
)
def test_malformed_or_out_of_sync_captions_stop_the_build(broken):
    with pytest.raises(ValueError):
        films["cues"](broken, 1000)
