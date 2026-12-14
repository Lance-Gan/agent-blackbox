UV ?= uv
NODE ?= npm

.PHONY: setup build demo test smoke connectors openapi check clients browser compose monitoring manifests dispatch model-release offline sample review films
setup:
	$(UV) sync --locked
	$(NODE) ci --prefix web
	$(NODE) ci --prefix sdk/typescript

build:
	$(NODE) run build --prefix web
	$(NODE) run build --prefix sdk/typescript

demo: build
	$(UV) run --locked python -m blackbox demo

check:
	$(UV) run --locked ruff format --check src tests scripts sdk/python
	$(UV) run --locked ruff check src scripts tests sdk/python migrations
	$(UV) run --locked mypy src/blackbox sdk/python/src
	$(NODE) run check --prefix web

test:
	$(UV) run --locked pytest -q
	$(NODE) test --prefix sdk/typescript

smoke:
	$(UV) run --locked python scripts/smoke.py
	$(UV) run --locked python scripts/stream_drill.py

connectors:
	$(UV) run --locked python scripts/connector_drill.py
	$(UV) run --locked python scripts/runtime_drill.py
	$(UV) run --locked python scripts/action_drill.py

model-release:
	$(UV) run --locked python scripts/model_release_drill.py

dispatch:
	$(UV) run --locked python scripts/dispatch_drill.py

openapi:
	$(UV) run --locked python scripts/export_openapi.py

clients:
	$(UV) run --locked python scripts/check_clients.py

browser: build
	$(NODE) test --prefix web

sample:
	$(UV) run --locked python -I scripts/walkthrough.py
	$(UV) run --locked python -I scripts/runtime_sample.py

review:
	$(UV) run --locked python -I scripts/build_review.py

films:
	$(UV) run --locked python -I scripts/build_films.py

monitoring:
	sh scripts/check_prometheus.sh

manifests:
	$(UV) run --locked python scripts/check_kubernetes.py

offline:
	$(UV) run --locked python scripts/package_offline.py --out-dir dist/offline
	$(UV) run --locked python scripts/check_offline.py dist/offline/agent-blackbox-*-$(shell git rev-parse --short=12 HEAD)-linux-*.tar.gz

compose:
	docker compose up --build -d --wait
