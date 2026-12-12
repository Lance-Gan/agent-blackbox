"""OpenID Connect Authorization Code flow with S256 PKCE and explicit group mapping."""

import base64
import hashlib
import secrets
from urllib.parse import urlencode, urlsplit

import httpx
import jwt
from sqlalchemy import delete, select

from .config import Settings
from .db import Database
from .domain import Actor, Data, Problem, Role, digest, now_ms, token_digest
from .identity import issue
from .schema import LoginAttempt


class OIDC:
    def __init__(self, db: Database, config: Settings, client: httpx.Client):
        self.db, self.config, self.client = db, config, client

    @property
    def callback(self) -> str:
        return self.config.public_url + "/auth/callback"

    def _metadata(self) -> Data:
        issuer = self.config.oidc_issuer
        if not issuer:
            raise Problem("sso_disabled", "Single sign-on is not configured", 404)
        response = self.client.get(issuer.rstrip("/") + "/.well-known/openid-configuration")
        response.raise_for_status()
        data: Data = response.json()
        if data["issuer"] != issuer:
            raise ValueError("Issuer mismatch")
        for key in ("authorization_endpoint", "token_endpoint", "jwks_uri"):
            endpoint = urlsplit(data[key])
            if (
                endpoint.scheme != "https"
                or not endpoint.hostname
                or endpoint.username
                or endpoint.fragment
            ):
                raise ValueError("Invalid OIDC endpoint")
        return data

    def start(self) -> tuple[str, str]:
        try:
            metadata = self._metadata()
        except (httpx.HTTPError, KeyError, TypeError, ValueError) as exc:
            raise Problem("oidc_unavailable", "Could not load identity provider", 503) from exc
        state, nonce, verifier = (secrets.token_urlsafe(36) for _ in range(3))
        challenge = (
            base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
            .decode()
            .rstrip("=")
        )
        with self.db.transaction(write=True) as session:
            session.execute(delete(LoginAttempt).where(LoginAttempt.expires_at <= now_ms()))
            session.add(
                LoginAttempt(
                    state=token_digest(state),
                    nonce=nonce,
                    verifier=verifier,
                    expires_at=now_ms() + 300_000,
                )
            )
        query = urlencode(
            {
                "client_id": self.config.oidc_client_id,
                "response_type": "code",
                "scope": "openid profile",
                "redirect_uri": self.callback,
                "state": state,
                "nonce": nonce,
                "code_challenge_method": "S256",
                "code_challenge": challenge,
            }
        )
        return metadata["authorization_endpoint"] + "?" + query, state

    def complete(self, state: str, cookie: str, code: str) -> tuple[str, int]:
        if not state or not secrets.compare_digest(state.encode(), cookie.encode()):
            raise Problem("invalid_state", "Invalid sign-in state", 400)
        with self.db.transaction(write=True) as session:
            attempt = session.scalar(
                select(LoginAttempt)
                .where(LoginAttempt.state == token_digest(state))
                .with_for_update()
            )
            if not attempt or attempt.expires_at <= now_ms():
                raise Problem("invalid_state", "Sign-in expired or already used", 400)
            session.delete(attempt)
        try:
            return self._exchange(code, attempt)
        except (
            httpx.HTTPError,
            jwt.PyJWTError,
            ValueError,
            TypeError,
            KeyError,
            AttributeError,
        ) as exc:
            raise Problem(
                "invalid_identity", "Identity provider authentication failed", 401
            ) from exc

    def _exchange(self, code: str, attempt: LoginAttempt) -> tuple[str, int]:
        config = self.config
        if not (config.oidc_client_id and config.oidc_client_secret and config.oidc_tenant):
            raise ValueError("Missing OIDC configuration")
        metadata = self._metadata()
        exchange = self.client.post(
            metadata["token_endpoint"],
            auth=(config.oidc_client_id, config.oidc_client_secret.get_secret_value()),
            data={
                "code": code,
                "redirect_uri": self.callback,
                "grant_type": "authorization_code",
                "code_verifier": attempt.verifier,
            },
        )
        exchange.raise_for_status()
        token = exchange.json()["id_token"]
        header = jwt.get_unverified_header(token)
        if header["alg"] not in ("RS256", "ES256") or not header.get("kid"):
            raise ValueError("Invalid signing algorithm")
        jwks = self.client.get(metadata["jwks_uri"])
        jwks.raise_for_status()
        matches = [
            key
            for key in jwks.json()["keys"]
            if key.get("kid") == header["kid"]
            and key.get("use", "sig") == "sig"
            and key.get("alg", header["alg"]) == header["alg"]
        ]
        if len(matches) != 1:
            raise ValueError("Signing key unavailable")
        key = jwt.PyJWK.from_dict(matches[0], algorithm=header["alg"])
        claims = jwt.decode(
            token,
            key=key,
            algorithms=[header["alg"]],
            audience=config.oidc_client_id,
            issuer=config.oidc_issuer,
            options={"require": ["sub", "exp", "iss", "aud", "iat", "nonce"]},
        )
        if claims["nonce"] != attempt.nonce or not claims["sub"]:
            raise ValueError("Nonce or subject mismatch")
        audience = claims["aud"]
        if ("azp" in claims or (isinstance(audience, list) and len(audience) > 1)) and claims.get(
            "azp"
        ) != config.oidc_client_id:
            raise ValueError("Unexpected authorized party")
        groups = claims.get("groups", [])
        if not isinstance(groups, list) or not all(isinstance(group, str) for group in groups):
            raise ValueError("Invalid group claims")
        roles = {config.oidc_groups[group] for group in groups if group in config.oidc_groups}
        if len(roles) != 1:
            raise Problem("group_denied", "Exactly one workspace role is required", 403)
        subject = "sso-" + digest([claims["iss"], claims["sub"]])[:32]
        actor = Actor(tenant=config.oidc_tenant, subject=subject, role=Role(roles.pop()))
        ttl = min(config.session_ttl, int(claims["exp"]) - now_ms() // 1000)
        if ttl <= 0:
            raise ValueError("Expired")
        with self.db.transaction(write=True, tenant=actor.tenant) as session:
            _, raw = issue(session, actor, issuer=subject, ttl_seconds=ttl, kind="session")
        return raw, ttl
