"""Opaque high-entropy tokens and server-side browser sessions."""

import secrets
from urllib.parse import urlsplit

from fastapi import Request, Response
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from .audit import record
from .config import Settings
from .db import Database, tenant_for
from .domain import Actor, Data, Problem, Role, now_ms, token_digest, uid
from .schema import Credential

COOKIE = "bb_session"
DEMO_HUMAN = Actor(tenant="demo", subject="demo-reviewer", role=Role.ADMIN)
DEMO_AGENT = Actor(tenant="demo", subject="demo-agent", role=Role.OPERATOR)


def issue(
    session: Session, actor: Actor, *, issuer: str, ttl_seconds: int | None, kind: str = "token"
) -> tuple[Credential, str]:
    tenant_for(session, actor.tenant)
    raw = "bb_" + secrets.token_urlsafe(36)
    now = now_ms()
    key = Credential(
        id=uid("key"),
        tenant=actor.tenant,
        subject=actor.subject,
        agent=actor.agent,
        role=actor.role,
        digest=token_digest(raw),
        kind=kind,
        created_at=now,
        expires_at=now + ttl_seconds * 1000 if ttl_seconds else None,
    )
    session.add(key)
    record(session, actor.tenant, f"{kind}.issued", issuer, describe_key(key))
    return key, raw


def describe_key(credential: Credential) -> Data:
    return {
        field: getattr(credential, field)
        for field in (
            "id",
            "subject",
            "agent",
            "role",
            "created_at",
            "expires_at",
            "revoked_at",
            "kind",
        )
    }


def revoke(session: Session, actor: Actor, key_id: str, *, own_session: bool = False) -> None:
    if not own_session:
        actor.require(Role.ADMIN)
    key = session.scalar(
        select(Credential)
        .where(Credential.id == key_id, Credential.tenant == actor.tenant)
        .with_for_update()
    )
    if not key or (own_session and (actor.credential != key.id or key.kind != "session")):
        raise Problem("credential_not_found", "Credential not found", 404)
    if not key.revoked_at:
        key.revoked_at = now_ms()
        record(session, actor.tenant, f"{key.kind}.revoked", actor.subject, {"id": key.id})


def active_role(
    session: Session,
    credential_id: str,
    *,
    tenant: str,
    subject: str,
    role: Role,
    agent: str | None = None,
    lock: bool = False,
) -> bool:
    """Recheck a persisted principal, including its live role and agent binding."""
    statement = select(Credential.id, Credential.expires_at).where(
        Credential.id == credential_id,
        Credential.tenant == tenant,
        Credential.subject == subject,
        Credential.role.in_((role, Role.ADMIN)),
        Credential.agent.is_(None) | (Credential.agent == agent),
        Credential.revoked_at.is_(None),
    )
    row = session.execute(statement.with_for_update(read=True) if lock else statement).one_or_none()
    # A blocked SELECT may acquire the lock after the credential expires.
    return bool(row and (row.expires_at is None or row.expires_at > now_ms()))


def resolve(db: Database, raw: str, kind: str) -> Actor:
    if not raw or len(raw) > 256:
        raise Problem("unauthenticated", "Sign in required", 401)
    digest = token_digest(raw)
    with db.transaction() as session:
        if db.managed_api:
            tenant = session.scalar(
                text("SELECT public.blackbox_workspace(:digest, :kind)"),
                {"digest": digest, "kind": kind},
            )
            if not tenant:
                raise Problem("unauthenticated", "Invalid or expired credential", 401)
            db.set_tenant(session, tenant)
        key = session.scalar(
            select(Credential).where(Credential.kind == kind, Credential.digest == digest)
        )
        if not key or key.revoked_at or (key.expires_at and key.expires_at <= now_ms()):
            raise Problem("unauthenticated", "Invalid or expired credential", 401)
        return Actor(
            tenant=key.tenant,
            subject=key.subject,
            role=Role(key.role),
            agent=key.agent,
            credential=key.id,
        )


def check_browser_write(request: Request, config: Settings) -> None:
    if request.method in ("GET", "HEAD", "OPTIONS"):
        return
    origin = request.headers.get("origin")
    allowed = {config.public_url}
    if config.mode == "demo":
        # Permit the host's alternate loopback spelling, only on the same scheme and port.
        address = urlsplit(config.public_url)
        port = ":" + str(address.port) if address.port else ""
        for host in ("localhost", "127.0.0.1"):
            alias = f"{address.scheme}://{host}{port}"
            if alias == str(request.base_url).rstrip("/"):
                allowed.add(alias)
    if request.headers.get("x-blackbox-client") != "console" or (origin and origin not in allowed):
        raise Problem("origin_denied", "Use the configured console origin and client header", 403)


def authenticate(request: Request) -> Actor:
    config: Settings = request.app.state.settings
    db: Database = request.app.state.db
    authorization = request.headers.get("authorization")
    if authorization is not None:
        scheme, _, raw = authorization.partition(" ")
        if scheme.lower() != "bearer":
            raise Problem("unauthenticated", "Bearer token required", 401)
        return resolve(db, raw, "token")
    check_browser_write(request, config)
    if config.mode == "demo":
        return DEMO_HUMAN
    return resolve(db, request.cookies.get(COOKIE, ""), "session")


def set_session(response: Response, value: str, config: Settings, ttl: int) -> None:
    response.set_cookie(
        COOKIE, value, httponly=True, secure=config.secure, max_age=ttl, samesite="lax", path="/"
    )


def hosts(config: Settings) -> list[str]:
    host = urlsplit(config.public_url).hostname
    return list({host or "localhost", "localhost", "127.0.0.1"})


def human(actor: Actor) -> None:
    if actor.agent:
        raise Problem("agent_scope", "A user credential is required", 403)
