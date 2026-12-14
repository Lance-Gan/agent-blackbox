"""Build the two-film static site for GitHub Pages. Python 3.10+, no dependencies."""

import argparse
import hashlib
import json
import re
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FILMS = ROOT / "docs/films"
DEMO = ROOT / "docs/demo/english"
WEB = ROOT / "web/films"
PUBLISHED = frozenset(
    {
        ".nojekyll",
        "index.html",
        "player.css",
        "player.js",
        "trailer.webp",
        "demo.webp",
        "product-film.mp4",
        "walkthrough.mp4",
    }
)
TOKEN = '"__FILM_CAPTIONS__"'


def checked(folder: Path, names: set[str]) -> dict[str, bytes]:
    """Only read fixed names. A manifest entry can never add a file to the site."""
    lines = (folder / "SHA256SUMS").read_text(encoding="ascii").splitlines()
    hashes = {}
    for line in lines:
        match = re.fullmatch(r"([0-9a-f]{64})  ([a-zA-Z0-9_.-]+)", line)
        if not match or match[2] in hashes:
            raise ValueError(f"Invalid digest manifest in {folder.name}")
        hashes[match[2]] = match[1]
    files = {}
    for name in sorted(names):
        path = folder / name
        if path.is_symlink() or not path.is_file():
            raise ValueError(f"Missing regular file {name}")
        data = path.read_bytes()
        if hashlib.sha256(data).hexdigest() != hashes.get(name):
            raise ValueError(f"Digest mismatch for {name}")
        files[name] = data
    return files


def timestamp(value: str) -> int:
    match = re.fullmatch(r"00:([0-5]\d):([0-5]\d),(\d{3})", value)
    if not match:
        raise ValueError(f"Invalid timestamp {value}")
    return 60_000 * int(match[1]) + 1000 * int(match[2]) + int(match[3])


def cues(data: bytes, duration_ms: int) -> list[tuple[int, int, str]]:
    """The two published recordings have contiguous, one-line captions."""
    result = []
    end = 0
    for n, block in enumerate(data.decode("utf-8").strip().split("\n\n"), 1):
        number, span, text = block.splitlines()
        start, until = map(timestamp, span.split(" --> "))
        if number != str(n) or start != end or until <= start or not text.strip():
            raise ValueError(f"Invalid caption {n}")
        result.append((start, until, text))
        end = until
    if end != duration_ms:
        raise ValueError("Caption duration differs from the film")
    return result


def build() -> dict[str, bytes]:
    """Keep media files separate for streaming. Inline captions also work on file://."""
    output = {".nojekyll": b""}
    captions = {}
    for key, folder, stem, duration in (
        ("trailer", FILMS, "product-film", 52_000),
        ("demo", DEMO, "walkthrough", 72_680),
    ):
        files = checked(folder, {stem + ext for ext in (".mp4", ".en.srt", ".zh-CN.srt")})
        output[stem + ".mp4"] = files[stem + ".mp4"]
        en = cues(files[stem + ".en.srt"], duration)
        zh = cues(files[stem + ".zh-CN.srt"], duration)
        if [e[:2] for e in en] != [e[:2] for e in zh]:
            raise ValueError(f"Caption timestamps differ for {key}")
        captions[key] = [
            {"start": start, "end": end, "en": text, "zh": other[2]}
            for (start, end, text), other in zip(en, zh, strict=True)
        ]
    output.update(checked(FILMS, {"trailer.webp", "demo.webp"}))
    for name in ("index.html", "player.js", "player.css"):
        path = WEB / name
        if path.is_symlink() or not path.is_file():
            raise ValueError(f"Missing player file {name}")
        # Also normalize working trees that use CRLF.
        output[name] = path.read_text(encoding="utf-8").encode("utf-8")
    template = output["index.html"].decode("utf-8")
    if template.count(TOKEN) != 1:
        raise ValueError("Expected one caption slot")
    payload = json.dumps(captions, ensure_ascii=False, separators=(",", ":")).replace(
        "<", r"\u003c"
    )
    output["index.html"] = template.replace(TOKEN, payload).encode("utf-8")
    if output.keys() != PUBLISHED:
        raise ValueError("Unexpected files in the static site")
    return output


def write_site(destination: Path) -> None:
    """Never mix website output with application archives or an earlier deployment."""
    if destination.exists() or destination.is_symlink():
        raise FileExistsError(f"Choose a new output directory with --output. Found {destination}")
    files = build()
    destination.parent.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        staging = Path(tmp) / "films"
        staging.mkdir()
        for name, content in files.items():
            (staging / name).write_bytes(content)
        staging.rename(destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "dist/films")
    args = parser.parse_args()
    write_site(args.output)
    print(f"Two films and their player ready in {args.output} ({len(PUBLISHED)} files).")
