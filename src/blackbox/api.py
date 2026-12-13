"""HTTP interface, browser authentication and same-origin console hosting."""

import logging
import ssl
import threading
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
from fastapi import Depends, FastAPI, Query, Request, Response
from fastapi.exceptions import RequestValidationError, ResponseValidationError
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select
from starlette.datastructures import MutableHeaders
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from . import __version__
from .config import Settings
from .contracts import AuthConfig
from .db import Database, check_mode
from .domain import Actor, Data, Problem, uid
from .identity import COOKIE, authenticate, hosts, revoke, set_session
from .oidc import OIDC
from .routes import router
from .runtime.api import runtime_router
from .schema import Tenant
from .service import serve_worker
from .simulation_api import simulation_router
from .telemetry import prometheus
from .wire import DocumentError, decode_object

log = logging.getLogger(__name__)


class HttpBoundary:
    """Bound body size even for chunked uploads. Stream responses without buffering."""

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        request_id = uid("req")
        scope["request_id"] = request_id

        async def send_response(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers["X-Request-Id"] = request_id
                headers["X-Content-Type-Options"] = "nosniff"
                headers["X-Frame-Options"] = "DENY"
                headers["Referrer-Policy"] = "no-referrer"
                headers["Content-Security-Policy"] = (
                    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                    "img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; "
                    "base-uri 'none'; form-action 'self'"
                )
                if scope["path"].startswith(("/auth", "/v1", "/metrics")):
                    headers["Cache-Control"] = "no-store"
            await send(message)

        # Prevent proxies and application code from choosing different identities or keys.
        critical = {b"authorization", b"origin", b"host", b"content-type", b"idempotency-key"}
        names = [key.lower() for key, _ in scope["headers"] if key.lower() in critical]
        if len(set(names)) != len(names):
            await JSONResponse(
                {
                    "code": "duplicate_header",
                    "message": "Ambiguous headers",
                    "request_id": request_id,
                },
                400,
            )(scope, receive, send_response)
            return

        if scope["method"] not in {"POST", "PUT", "PATCH", "DELETE"}:
            await self.app(scope, receive, send_response)
            return
        body = bytearray()
        while True:
            chunk = await receive()
            if chunk["type"] == "http.disconnect":
                return
            body.extend(chunk.get("body", b""))
            if len(body) > 65_536:
                response = JSONResponse(
                    {
                        "code": "body_too_large",
                        "message": "Request exceeds 64 KiB",
                        "request_id": request_id,
                    },
                    413,
                )
                await response(scope, receive, send_response)
                return
            if not chunk.get("more_body"):
                break
        if body:
            try:
                decode_object(body)
            except DocumentError:
                await JSONResponse(
                    {
                        "code": "validation",
                        "message": "Expected one unambiguous JSON object",
                        "request_id": request_id,
                    },
                    422,
                )(scope, receive, send_response)
                return
        sent = False

        async def read() -> Message:
            nonlocal sent
            if sent:
                return await receive()
            sent = True
            return {"type": "http.request", "body": bytes(body), "more_body": False}

        await self.app(scope, read, send_response)


def create_app(
    config: Settings | None = None,
    db: Database | None = None,
    *,
    identity_client: httpx.Client | None = None,
) -> FastAPI:
    cfg = config or Settings()
    database = db or Database(cfg.database_url, managed_api=cfg.managed_api)
    client = identity_client or httpx.Client(
        timeout=8.0,
        follow_redirects=False,
        trust_env=False,
        verify=ssl.create_default_context(cafile=cfg.oidc_ca_file) if cfg.oidc_ca_file else True,
    )
    oidc = OIDC(database, cfg, client)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        if db is None:
            check_mode(database, cfg.mode)
        stop = threading.Event()
        thread = None
        if cfg.embedded_worker:
            thread = threading.Thread(
                target=serve_worker, args=(database, cfg, stop), name="blackbox-worker", daemon=True
            )
            thread.start()
        try:
            yield
        finally:
            stop.set()
            if thread:
                thread.join(timeout=15)
            if identity_client is None:
                client.close()
            if db is None:
                database.dispose()

    app = FastAPI(
        title="Agent Blackbox",
        version=__version__,
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        description=(
            "Submit a typed intent, review its immutable evidence, then follow the receipt. "
            "Monetary fields are integer CNY cents. All timestamps are Unix milliseconds. "
            "Use bearer authorization for SDKs. Browser mutations with a session cookie or "
            "the local demo identity require X-Blackbox-Client: console and the configured origin. "
            "For submission retries keep the original Idempotency-Key and request body."
        ),
    )
    app.state.draining = lambda: False
    app.state.db = database
    app.state.settings = cfg
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=hosts(cfg))
    app.add_middleware(HttpBoundary)
    app.include_router(router)
    app.include_router(runtime_router)
    app.include_router(simulation_router)
    app.add_api_route("/metrics", prometheus, methods=["GET"], include_in_schema=False)

    @app.exception_handler(Problem)
    async def problem(request: Request, exc: Problem) -> JSONResponse:
        return JSONResponse(
            {"code": exc.code, "message": exc.message, "request_id": request.scope["request_id"]},
            status_code=exc.status,
        )

    @app.exception_handler(ResponseValidationError)
    async def invalid_response(request: Request, exc: ResponseValidationError) -> JSONResponse:
        # Validation exceptions can contain business inputs. Only log the correlation ID.
        request_id = request.scope["request_id"]
        log.error("response contract failure request_id=%s", request_id)
        return JSONResponse(
            {
                "code": "invalid_response",
                "message": "Unexpected response",
                "request_id": request_id,
            },
            status_code=500,
        )

    @app.exception_handler(RequestValidationError)
    async def invalid(request: Request, exc: RequestValidationError) -> JSONResponse:
        fields = [
            {"field": ".".join(str(loc) for loc in error["loc"]), "type": error["type"]}
            for error in exc.errors()[:10]
        ]
        return JSONResponse(
            {
                "code": "validation",
                "message": "Invalid request",
                "fields": fields,
                "request_id": request.scope["request_id"],
            },
            status_code=422,
        )

    @app.get("/livez", include_in_schema=False)
    def live() -> Data:
        return {"status": "ok"}

    @app.get("/readyz", include_in_schema=False)
    def ready() -> Data:
        try:
            with database.transaction() as session:
                session.execute(select(Tenant.id).limit(1))
        except Exception as exc:
            raise Problem("database_unavailable", "Database unavailable", 503) from exc
        return {"status": "ready"}

    @app.get("/auth/config", response_model=AuthConfig, tags=["Identity"])
    def auth_config() -> Data:
        return {"demo": cfg.mode == "demo", "sso": bool(cfg.oidc_issuer)}

    @app.get("/auth/login", status_code=303, response_class=RedirectResponse, tags=["Identity"])
    def login() -> RedirectResponse:
        url, state = oidc.start()
        response = RedirectResponse(url, status_code=303)
        response.set_cookie(
            "bb_login",
            state,
            max_age=300,
            secure=True,
            httponly=True,
            samesite="lax",
            path="/auth/callback",
        )
        return response

    @app.get("/auth/callback", status_code=303, response_class=RedirectResponse, tags=["Identity"])
    def callback(
        request: Request, state: str = Query(max_length=256), code: str = Query(max_length=4096)
    ) -> RedirectResponse:
        raw, ttl = oidc.complete(state, request.cookies.get("bb_login", ""), code)
        response = RedirectResponse("/", status_code=303)
        response.delete_cookie("bb_login", path="/auth/callback")
        set_session(response, raw, cfg, ttl)
        return response

    @app.post("/auth/logout", status_code=204, tags=["Identity"])
    def logout(response: Response, actor: Actor = Depends(authenticate)) -> None:
        if actor.credential:
            with database.transaction(write=True, tenant=actor.tenant) as session:
                revoke(session, actor, actor.credential, own_session=True)
        response.delete_cookie(COOKIE, path="/")

    web = Path(cfg.web_dir)
    if (web / "index.html").is_file():
        app.mount("/assets", StaticFiles(directory=web / "assets"), name="assets")

        @app.get("/", include_in_schema=False)
        def console() -> FileResponse:
            return FileResponse(web / "index.html", headers={"Cache-Control": "no-cache"})

    return app
