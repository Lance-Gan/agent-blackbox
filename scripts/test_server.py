"""A short-lived server for Playwright. Never select the operator's normal database."""

import os
import sys
import tempfile
from pathlib import Path

if __name__ == "__main__":
    for name in list(os.environ):
        if name.startswith("BB_"):
            del os.environ[name]
    os.environ["BB_ENV_FILE"] = ""
    from blackbox.__main__ import main

    with tempfile.TemporaryDirectory(prefix="blackbox-browser-") as temp:
        os.environ.update(
            BB_MODE="demo",
            BB_DATABASE_URL="sqlite:///" + str(Path(temp) / "browser.db"),
            BB_TICK_MS="45",
            BB_STEP_DELAY_MS="180",
            BB_BACKOFF_MS="100",
            BB_PUBLIC_URL="http://127.0.0.1:18787",
        )
        sys.argv = ["blackbox", "demo", "--port", "18787"]
        main()
