import os
from pathlib import Path
from typing import Literal, Self
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import make_url

from .domain import Slug, digest


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="BB_",
        env_file=os.environ.get("BB_ENV_FILE", ".env") or None,
        extra="ignore",
        env_ignore_empty=True,
        hide_input_in_errors=True,
    )

    database_url: str = Field(default="sqlite:///.data/blackbox.db", repr=False)
    database_password_file: str | None = None
    runtime_password_file: str | None = None
    worker_password_file: str | None = None
    managed_api: bool = False
    mode: Literal["demo", "self-hosted"] = "demo"
    public_url: str = "http://127.0.0.1:8787"
    web_dir: str = "web/dist"
    heartbeat_file: Path | None = None
    embedded_worker: bool = False
    tick_ms: int = Field(default=200, ge=20, le=60_000)
    step_delay_ms: int = Field(default=0, ge=0, le=10_000)
    lease_ms: int = Field(default=60_000, ge=100, le=600_000)
    backoff_ms: int = Field(default=1000, ge=0, le=60_000)
    max_attempts: int = Field(default=3, ge=1, le=10)
    # Outbound connections are opt-in, operator configured and tenant bound.
    outbound_ca_file: Path | None = None
    integration_tenant: Slug | None = None
    connector: Literal["ledger", "http", "mcp"] = "ledger"
    connector_url: str | None = None
    connector_token: SecretStr | None = None
    webhook_url: str | None = None
    webhook_secret: SecretStr | None = None
    model_url: str | None = None
    model_key: SecretStr | None = None
    model_name: str | None = None
    candidate_model: str | None = None
    input_price_per_million: float = Field(default=0, ge=0)
    output_price_per_million: float = Field(default=0, ge=0)
    candidate_input_price_per_million: float = Field(default=0, ge=0)
    candidate_output_price_per_million: float = Field(default=0, ge=0)
    metrics_token: SecretStr | None = None
    max_active_runs: int = Field(default=250, ge=1, le=50000)
    oidc_issuer: str | None = None
    oidc_ca_file: Path | None = None
    oidc_client_id: str | None = None
    oidc_client_secret: SecretStr | None = None
    oidc_tenant: Slug | None = None
    oidc_groups: dict[str, Literal["admin", "operator", "reviewer", "viewer"]] = {}
    session_ttl: int = Field(default=28800, ge=60, le=86400)

    @property
    def secure(self) -> bool:
        return self.public_url.startswith("https://")

    @model_validator(mode="after")
    def validate_outbound(self) -> Self:
        if self.database_password_file:
            password = Path(self.database_password_file).read_text().strip()
            if not password:
                raise ValueError("Empty database password file")
            self.database_url = (
                make_url(self.database_url)
                .set(password=password)
                .render_as_string(hide_password=False)
            )
        if urlsplit(self.public_url).scheme not in {"http", "https"}:
            raise ValueError("Invalid public URL")
        origin = urlsplit(self.public_url)
        if (
            not origin.hostname
            or origin.username is not None
            or origin.password is not None
            or origin.path
            or origin.query
            or origin.fragment
        ):
            raise ValueError("Public URL must be an origin without path or trailing slash")
        if origin.port == 0:
            raise ValueError("Choose a valid public port")
        loopback = origin.hostname in ("127.0.0.1", "localhost", "::1")
        if self.mode == "demo" and not loopback:
            raise ValueError("Demo mode requires a loopback URL")
        if self.managed_api and (
            self.embedded_worker or make_url(self.database_url).username != "blackbox_app"
        ):
            raise ValueError(
                "Managed API requires its dedicated PostgreSQL role and separate worker"
            )
        if not self.secure and not loopback:
            raise ValueError("Use HTTPS outside localhost")
        issuer = urlsplit(self.oidc_issuer or "")
        if self.oidc_issuer and (
            issuer.scheme != "https"
            or not issuer.hostname
            or issuer.username is not None
            or issuer.password is not None
            or issuer.query
            or issuer.fragment
            or not self.secure
            or not self.oidc_tenant
            or not self.oidc_client_id
            or not self.oidc_client_secret
            or not self.oidc_groups
            or self.mode != "self-hosted"
        ):
            raise ValueError("Configure OIDC issuer, HTTPS, client, tenant and allowed groups")
        for endpoint in (self.connector_url, self.webhook_url, self.model_url):
            if not endpoint:
                continue
            parsed = urlsplit(endpoint)
            if (
                parsed.scheme != "https"
                or not parsed.hostname
                or parsed.username is not None
                or parsed.password is not None
                or parsed.fragment
                or parsed.query
            ):
                raise ValueError("Use HTTPS endpoints without credentials, query or fragment")
            if not self.integration_tenant or self.mode == "demo":
                raise ValueError("External connectors require a dedicated self-hosted tenant")
        if self.connector != "ledger" and not (
            self.connector_url and (self.managed_api or self.connector_token)
        ):
            raise ValueError("Configure connector URL and token")
        if (
            self.webhook_url
            and not self.managed_api
            and (not self.webhook_secret or len(self.webhook_secret.get_secret_value()) < 32)
        ):
            raise ValueError("Configure webhook secret (at least 32 characters)")
        if self.model_url and not (self.model_name and (self.managed_api or self.model_key)):
            raise ValueError("Configure model name and key")
        return self

    def target(self, tenant: str) -> str:
        if self.connector == "ledger" or self.integration_tenant != tenant:
            return "ledger"
        return self.connector + ":" + digest(self.connector_url)[:24]

    def planner_target(self, tenant: str) -> str | None:
        if not self.model_url or not self.model_name or self.integration_tenant != tenant:
            return None
        # Secrets can rotate without silently rerouting already queued order data.
        return digest({"tenant": tenant, "endpoint": self.model_url, "model": self.model_name})

    def webhook(self, tenant: str) -> str | None:
        return self.webhook_url if self.integration_tenant == tenant else None
