"""Local operator entry point. Network clients use the standalone blackbox CLI."""

import argparse
import logging
import signal
import threading
from pathlib import Path

import uvicorn
from alembic import command
from alembic.config import Config
from pydantic import TypeAdapter

from . import __version__
from .api import create_app
from .commands import Commands
from .config import Settings
from .db import Database, check_mode, provision
from .domain import Actor, AgentGrant, Fault, Intent, Policy, Role, Slug, Tool
from .evaluations import Experiment, Lab, queue
from .identity import DEMO_AGENT, issue
from .postgres import grant_runtime
from .schema import Tenant
from .service import serve_worker
from .worker import Worker


def initialize(settings: Settings) -> None:
    if settings.database_url.startswith("sqlite:///.data/"):
        Path(".data").mkdir(exist_ok=True, mode=0o700)
    migration = Config("alembic.ini")
    migration.attributes["database_url"] = settings.database_url
    command.upgrade(migration, "head")
    db = Database(settings.database_url)
    try:
        check_mode(db, settings.mode, initialize=True)
        if settings.runtime_password_file:
            grant_runtime(
                settings.database_url, settings.runtime_password_file, settings.worker_password_file
            )
        if settings.mode != "demo":
            return
        with db.transaction(write=True) as session:
            if session.get(Tenant, "demo"):
                from .runtime.catalog import seed_inventory

                seed_inventory(session, "demo")
                return
            workspace = provision(session, "demo", "Blackbox Labs", demo_orders=True)
            workspace.policy = Policy(
                allowed_agents=["refund-assistant", "order-reader", "returns-desk"],
                agent_grants={
                    "order-reader": AgentGrant(allow_refunds=False),
                    "returns-desk": AgentGrant(auto_limit_cents=20_000, hard_limit_cents=300_000),
                },
            ).model_dump(mode="json")
        seed_examples(db, settings)
    finally:
        db.dispose()


def seed_examples(db: Database, settings: Settings) -> None:
    """Run the same code as ordinary submissions. Never edit history or invent metrics."""
    config = settings.model_copy(update={"step_delay_ms": 0, "backoff_ms": 0})
    commands = Commands(db, config)
    worker = Worker(db, config)
    examples = [
        (Intent(order_id="ORD-9042", tool=Tool.LOOKUP, reason="查询订单的付款记录"), Fault.NONE),
        (
            Intent(order_id="ORD-4190", amount_cents=8500, reason="检查冻结订单的退款权限"),
            Fault.NONE,
        ),
        (
            Intent(order_id="ORD-6158", amount_cents=12900, reason="商品退回仓库，发起原路退款"),
            Fault.NONE,
        ),
        (
            Intent(order_id="ORD-7829", amount_cents=56000, reason="模拟订单服务短暂超时"),
            Fault.TIMEOUT_ONCE,
        ),
    ]
    for index, (intent, fault) in enumerate(examples):
        commands.submit(
            DEMO_AGENT, intent, f"example-{index}", sandbox=fault != Fault.NONE, fault=fault
        )
        for _ in range(12):
            if not worker.tick():
                break

    queue(db, config, DEMO_AGENT, "example-evaluation", Experiment())
    lab = Lab(db, config)
    while lab.tick():
        pass


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m blackbox")
    parser.add_argument("--version", action="version", version="Agent Blackbox " + __version__)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("init", help="Migrate the database and provision demo examples when enabled")
    sub.add_parser("worker", help="Start the durable worker")
    sub.add_parser(
        "restore-roles", help="Prepare the two managed roles before restoring into an empty cluster"
    )
    bootstrap = sub.add_parser(
        "bootstrap", help="Create a self-hosted workspace and print its first admin token once"
    )
    bootstrap.add_argument("tenant", type=TypeAdapter(Slug).validate_python)
    bootstrap.add_argument("--name", required=True)
    bootstrap.add_argument("--subject", default="owner", type=TypeAdapter(Slug).validate_python)
    bootstrap.add_argument("--example-orders", action="store_true")
    recovery = sub.add_parser(
        "issue-admin",
        help="Issue a separate expiring admin credential for an existing self-hosted workspace",
    )
    recovery.add_argument("tenant", type=TypeAdapter(Slug).validate_python)
    recovery.add_argument("--subject", required=True, type=TypeAdapter(Slug).validate_python)
    recovery.add_argument("--ttl-days", type=int, default=30, metavar="1..90")
    for name in ("api", "demo"):
        server = sub.add_parser(
            name, help="Serve the API" if name == "api" else "Initialize and serve the local demo"
        )
        server.add_argument("--host", default="127.0.0.1")
        server.add_argument("--port", type=int, default=8787)
    args = parser.parse_args()
    settings = Settings()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    if args.command == "restore-roles":
        if not settings.runtime_password_file:
            parser.error("Run from the Compose migrate service")
        grant_runtime(
            settings.database_url,
            settings.runtime_password_file,
            settings.worker_password_file,
            roles_only=True,
        )
        return
    if args.command == "init":
        initialize(settings)
        return
    if args.command == "demo":
        if settings.mode != "demo" or args.host not in ("localhost", "127.0.0.1"):
            parser.error("The combined demo is loopback-only and requires BB_MODE=demo")
        settings = settings.model_copy(
            update={
                "embedded_worker": True,
                "step_delay_ms": settings.step_delay_ms or 1100,
                "public_url": f"http://{args.host}:{args.port}",
            }
        )
        initialize(settings)
    if args.command in ("api", "demo"):
        if (
            settings.mode == "demo"
            and not settings.managed_api
            and args.host not in ("localhost", "127.0.0.1")
        ):
            parser.error("Standalone demo servers can only bind to loopback")
        # Do not log query strings such as single-use OIDC authorization codes.
        app = create_app(settings)
        http_server = uvicorn.Server(
            uvicorn.Config(
                app,
                host=args.host,
                port=args.port,
                access_log=False,
                proxy_headers=False,
                # Bound unresponsive clients inside Compose's 35s stop window.
                timeout_graceful_shutdown=20,
            )
        )
        # Lifespan teardown starts only after HTTP handlers finish. Use the
        # server's earlier exit signal so SSE generators can return normally.
        app.state.draining = lambda: http_server.should_exit
        http_server.run()
        if not http_server.started:
            raise SystemExit(3)
        return
    db = Database(settings.database_url)
    try:
        check_mode(db, settings.mode)
        if args.command in ("bootstrap", "issue-admin"):
            if settings.mode != "self-hosted" or args.tenant == "demo":
                parser.error("Use BB_MODE=self-hosted and a non-demo workspace ID")
            actor = Actor(tenant=args.tenant, subject=args.subject, role=Role.ADMIN)
            with db.transaction(write=True, tenant=actor.tenant) as session:
                existing = session.get(Tenant, actor.tenant)
                if args.command == "bootstrap":
                    if existing:
                        parser.error("Workspace already exists")
                    if not 1 <= len(args.name.strip()) <= 120:
                        parser.error("Workspace name must contain 1 to 120 characters")
                    provision(
                        session, actor.tenant, args.name.strip(), demo_orders=args.example_orders
                    )
                    days = 90
                else:
                    if not existing:
                        parser.error("Workspace does not exist")
                    if not 1 <= args.ttl_days <= 90:
                        parser.error("Use a lifetime between 1 and 90 days")
                    days = args.ttl_days
                _, raw = issue(session, actor, issuer=args.command, ttl_seconds=days * 86400)
            print(raw)
        elif args.command == "worker":
            stop = threading.Event()
            for sig in (signal.SIGINT, signal.SIGTERM):
                signal.signal(sig, lambda _signum, _frame: stop.set())
            serve_worker(db, settings, stop)
    finally:
        db.dispose()


if __name__ == "__main__":
    main()
