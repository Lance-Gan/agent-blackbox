"""Wire worker-side capabilities separately from the HTTP control plane."""

import logging
import ssl
import threading
from collections.abc import Callable
from contextlib import ExitStack

import httpx

from .config import Settings
from .connectors import HttpConnector, McpConnector, ResponsesPlanner
from .db import Database
from .evaluations import Lab
from .ports import Planner
from .runtime.actions import Actions
from .runtime.adapters import HttpsReader, McpReader, Reader, ReadGateway, ResponsesSelector
from .runtime.benchmark_worker import BenchmarkWorker
from .runtime.decisions import Side
from .runtime.worker import Executor
from .webhooks import Dispatcher
from .worker import Worker

log = logging.getLogger(__name__)


def client(config: Settings) -> httpx.Client:
    def no_cookies(request: httpx.Request) -> None:
        request.headers.pop("cookie", None)

    return httpx.Client(
        timeout=httpx.Timeout(15, connect=4),
        verify=ssl.create_default_context(cafile=config.outbound_ca_file)
        if config.outbound_ca_file
        else True,
        follow_redirects=False,
        trust_env=False,
        event_hooks={"request": [no_cookies]},
    )


def auxiliary(stop: threading.Event, task: Callable[[], bool], tick_ms: int) -> None:
    while not stop.is_set():
        try:
            if task():
                continue
        except Exception as exc:
            log.error("background task failed class=%s", type(exc).__name__)
        stop.wait(tick_ms / 1000)


def session_executor(db: Database, config: Settings, stack: ExitStack) -> Executor:
    """Keep external tool clients, credentials and connection pools isolated."""
    selector = None
    if config.runtime_model_enabled and config.model_name and config.model_key and config.model_url:
        selector = ResponsesSelector(
            config.model_url,
            config.model_key.get_secret_value(),
            stack.enter_context(client(config)),
            config.model_name,
            (config.input_price_per_million, config.output_price_per_million),
        )
    readers: dict[str, Reader] = {}
    if config.runtime_tools_url and config.runtime_tools_key:
        readers["https"] = HttpsReader(
            config.runtime_tools_url,
            config.runtime_tools_key.get_secret_value(),
            stack.enter_context(client(config)),
        )
    if config.runtime_mcp_url and config.runtime_mcp_key:
        readers["mcp"] = McpReader(
            config.runtime_mcp_url,
            config.runtime_mcp_key.get_secret_value(),
            stack.enter_context(client(config)),
        )
    writer = None
    if config.runtime_actions_url and config.runtime_actions_key:
        writer = Actions(
            config.runtime_actions_url.rstrip("/"),
            config.runtime_actions_key.get_secret_value(),
            stack.enter_context(client(config)),
        )
    return Executor(db, config, planner=selector, reader=ReadGateway(readers), writer=writer)


def benchmark_executor(db: Database, config: Settings, stack: ExitStack) -> BenchmarkWorker:
    models: dict[Side, ResponsesSelector] = {}
    if (
        config.runtime_remote_benchmarks
        and config.model_url
        and config.model_key
        and config.model_name
        and config.candidate_model
    ):
        for side, name, rates in (
            (
                "baseline",
                config.model_name,
                (config.input_price_per_million, config.output_price_per_million),
            ),
            (
                "candidate",
                config.candidate_model,
                (
                    config.candidate_input_price_per_million,
                    config.candidate_output_price_per_million,
                ),
            ),
        ):
            models["baseline" if side == "baseline" else "candidate"] = ResponsesSelector(
                config.model_url,
                config.model_key.get_secret_value(),
                stack.enter_context(client(config)),
                name,
                rates,
            )
    return BenchmarkWorker(db, config, models)


def serve_worker(db: Database, config: Settings, stop: threading.Event) -> None:
    with ExitStack() as stack:
        connector = None
        planner = None
        if config.connector != "ledger" and config.connector_url and config.connector_token:
            adapter = McpConnector if config.connector == "mcp" else HttpConnector
            connector = adapter(
                config.connector_url.rstrip("/"),
                config.connector_token.get_secret_value(),
                stack.enter_context(client(config)),
            )
        if config.model_url:
            planner = ResponsesPlanner(config, stack.enter_context(client(config)))
        worker = Worker(db, config, connector=connector, planner=planner)
        versions: dict[str, Planner] = {}
        if planner:
            versions["primary"] = planner
            if config.candidate_model:
                versions["candidate"] = ResponsesPlanner(
                    config, stack.enter_context(client(config)), candidate=True
                )
        lab = Lab(db, config, versions)
        executor = session_executor(db, config, stack)
        comparisons = benchmark_executor(db, config, stack)
        threads = [
            threading.Thread(
                target=auxiliary,
                args=(stop, comparisons.tick, max(config.tick_ms, 300)),
                daemon=True,
                name="tool-benchmarks",
            ),
            threading.Thread(
                target=auxiliary,
                args=(stop, executor.tick, max(config.tick_ms, 100)),
                daemon=True,
                name="agent-sessions",
            ),
            threading.Thread(
                target=auxiliary,
                args=(stop, lab.tick, max(config.tick_ms, 400)),
                daemon=True,
                name="evaluations",
            ),
        ]
        if config.webhook_url:
            dispatcher = Dispatcher(db, config, stack.enter_context(client(config)))
            threads.append(
                threading.Thread(
                    target=auxiliary,
                    args=(stop, dispatcher.tick, config.tick_ms),
                    daemon=True,
                    name="webhooks",
                )
            )
        for thread in threads:
            thread.start()
        try:
            worker.serve(stop)
        finally:
            stop.set()
            for thread in threads:
                thread.join(timeout=20)
