"""Export the machine-readable REST contract without opening a deployment database."""

import json
from pathlib import Path

from blackbox.api import create_app
from blackbox.config import Settings


def main() -> None:
    settings = Settings(_env_file=None, database_url="sqlite:///:memory:", web_dir="/nonexistent")
    app = create_app(settings)
    schema = app.openapi()
    target = Path("dist/openapi.json")
    target.parent.mkdir(exist_ok=True)
    target.write_text(json.dumps(schema, ensure_ascii=False, indent=2, sort_keys=True) + "\n")
    print(
        f"{target} · {len(schema['paths'])} paths · {len(schema['components']['schemas'])} schemas"
    )


if __name__ == "__main__":
    main()
