# Agent Blackbox films

| [![A ¥5,000 decision](trailer.webp)](product-film.mp4) | [![Inside the console](demo.webp)](../demo/english/walkthrough.mp4) |
| --- | --- |
| **Product film · 00:52** · [MP4](product-film.mp4) · [English](product-film.en.srt) · [中文](product-film.zh-CN.srt) | **Walkthrough · 01:13** · [MP4](../demo/english/walkthrough.mp4) · [English](../demo/english/walkthrough.en.srt) · [中文](../demo/english/walkthrough.zh-CN.srt) |

**A ¥5,000 decision** is an edited introduction with original motion graphics, music and excerpts from the console. The English captions and Chinese translation cover the full film. It is 1920 × 1080 at 30 fps with H.264 video and AAC stereo audio. There is no narration.

**Inside the console** is the original silent, 72.68-second English screen recording at 1440 × 960 and 25 fps. It follows a refund from proposal to verified receipt, then exercises two local inventory planners. The 562 ms recovery interval and the 23 versus 25 work units belong to that particular run. Use the [time and event index](../demo/english/README.md) to inspect its 118 events. Both films use the same simulated business environment. The product film adds no new evidence to the archive.

## Use the player

Select a film and press Play. Open any chapter or transcript line to start at its timestamp. Choose **中文** or **English** to switch the captions and controls in place. **CC** toggles captions. The speed selector ranges from 0.75× to 2×. **Copy link at** shares a timestamp on the public player, even from the local copy. **Download MP4** saves the selected film. For external players, download the matching SRT from the table above.

## Build a local copy

Run from the repository root with Python 3.10 or newer. The build needs no network or application dependencies.

```sh
python3 -I scripts/build_films.py
```

Open `dist/films/index.html` in a browser with H.264 support. For a second build, use a fresh path such as `--output dist/films-next`. The [builder](../../scripts/build_films.py) verifies [film digests](SHA256SUMS), [recording digests](../demo/english/SHA256SUMS), caption timing and the exact set of eight output files. It refuses to merge with an existing directory. The manifests detect local changes. Independent verification of origin requires a trusted copy of the digests.

The only distribution files are two MP4s, two WebP posters, `index.html` with embedded timed text, `player.js`, `player.css` and an empty `.nojekyll`. No API, session, payment service, analytics or external assets are required for playback. The [offline evidence viewer](../../README.md#inspect-without-running-a-server) is a separate build and contains the original recordings and their evidence.

With Node.js 22.12+ and Chrome installed, run the following from the root to test both videos locally.

```sh
npm ci --prefix web
node web/scripts/check-films.mjs dist/films
```

The test plays both videos, exercises all 19 chapters, checks the two subtitle languages, follows a shared timestamp and scans the English and Chinese layouts for accessibility issues.
