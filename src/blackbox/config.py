import os
from pathlib import Path
from typing import Literal, Self
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import make_url

from .domain import Contract, Hash, Slug, digest
from .model_contract import PLANNING_REQUEST
from .runtime.contracts import ActionManifest, RuntimeReleasePin, SessionRequest, ToolManifest


class ReleasePolicy(Contract):
    max_age_seconds: int = Field(default=604800, ge=60, le=7776000, strict=True)
    min_cases: int = Field(default=16, ge=1, le=32, strict=True)
    min_model_calls: int = Field(default=10, ge=1, le=32, strict=True)
    min_success_rate: float = Field(default=0.95, ge=0, le=1, strict=True)
    max_p95_ms: float | None = Field(default=None, ge=0, strict=True, allow_inf_nan=False)
    max_cost_usd: float | None = Field(default=None, ge=0, strict=True, allow_inf_nan=False)


class ReleasePin(ReleasePolicy):
    """Out-of-band trust anchor set by the deployment owner."""

    evaluation_id: Slug
    event_hash: Hash
    dataset_hash: Hash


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
    runtime_tools: list[ToolManifest] = Field(default_factory=list, max_length=32)
    runtime_tools_url: str | None = None
    runtime_tools_key: SecretStr | None = None
    runtime_mcp_tools: list[ToolManifest] = Field(default_factory=list, max_length=32)
    runtime_mcp_url: str | None = None
    runtime_mcp_key: SecretStr | None = None
    runtime_actions: list[ActionManifest] = Field(default_factory=list, max_length=16)
    runtime_actions_url: str | None = None
    runtime_actions_key: SecretStr | None = None
    runtime_model_enabled: bool = False
    runtime_remote_benchmarks: bool = False
    runtime_release_required: bool = False
    runtime_releases: list[RuntimeReleasePin] = Field(default_factory=list, max_length=32)
    webhook_url: str | None = None
    webhook_secret: SecretStr | None = None
    model_url: str | None = None
    model_key: SecretStr | None = None
    model_name: str | None = None
    candidate_model: str | None = None
    model_release_required: bool = False
    model_release: ReleasePin | None = None
    input_price_per_million: float = Field(default=0, ge=0, allow_inf_nan=False)
    output_price_per_million: float = Field(default=0, ge=0, allow_inf_nan=False)
    candidate_input_price_per_million: float = Field(default=0, ge=0, allow_inf_nan=False)
    candidate_output_price_per_million: float = Field(default=0, ge=0, allow_inf_nan=False)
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
        for endpoint in (
            self.connector_url,
            self.webhook_url,
            self.model_url,
            self.runtime_tools_url,
            self.runtime_mcp_url,
            self.runtime_actions_url,
        ):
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
        # API and worker must see the same immutable manifests. Only the worker needs keys.
        seen: set[str] = set()
        for manifests, url, key in (
            (self.runtime_tools, self.runtime_tools_url, self.runtime_tools_key),
            (self.runtime_mcp_tools, self.runtime_mcp_url, self.runtime_mcp_key),
            (self.runtime_actions, self.runtime_actions_url, self.runtime_actions_key),
        ):
            if not (manifests or url or key):
                continue
            if not (manifests and url and (self.managed_api or key)):
                raise ValueError("Configure runtime tools, URL and matching worker key")
            for tool in manifests:
                if tool.name in seen:
                    raise ValueError("Each runtime tool must have a distinct name across drivers")
                if tool.name.split(".")[0] in {
                    "catalog",
                    "inventory",
                    "delivery",
                    "orders",
                    "payments",
                    "records",
                    "data",
                    "refunds",
                }:
                    raise ValueError("Runtime tools require a separate namespace")
                seen.add(tool.name)
        if self.runtime_actions:
            read_tools = {
                spec.name: spec for spec in [*self.runtime_tools, *self.runtime_mcp_tools]
            }
            for action in self.runtime_actions:
                source = read_tools.get(action.inputs["resource_id"].source or "")
                if (
                    not source
                    or "resource_id" not in source.outputs
                    or "version" not in source.outputs
                    or source.outputs["resource_id"].kind != "string"
                    or source.outputs["version"].kind != "integer"
                ):
                    raise ValueError("Actions require a configured read with record ID and version")
            if self.runtime_actions_key and self.runtime_actions_key in (
                self.runtime_tools_key,
                self.runtime_mcp_key,
                self.model_key,
                self.connector_token,
            ):
                raise ValueError("Use a separate worker credential for actions")
        if self.runtime_remote_benchmarks and (
            self.mode != "self-hosted"
            or not self.runtime_model_enabled
            or not self.model_name
            or not self.candidate_model
            or self.candidate_model.strip() == self.model_name.strip()
            or any(
                not value.isprintable()
                or not value.strip()
                or value.strip() != value
                or len(value) > 120
                for value in (self.model_name, self.candidate_model)
            )
            or any(
                price > 1_000_000
                for price in (
                    self.input_price_per_million,
                    self.output_price_per_million,
                    self.candidate_input_price_per_million,
                    self.candidate_output_price_per_million,
                )
            )
        ):
            raise ValueError(
                "Remote tool benchmarks require self-hosted runtime planning and two distinct model IDs with bounded rates"
            )
        if self.runtime_release_required and (
            self.mode != "self-hosted" or not self.runtime_model_enabled
        ):
            raise ValueError("Runtime releases require self-hosted remote planning")
        scopes = {(pin.agent, pin.target, tuple(pin.observations)) for pin in self.runtime_releases}
        if len(scopes) != len(self.runtime_releases):
            raise ValueError("Provide one release per runtime scope")
        if self.runtime_releases and not self.runtime_release_required:
            raise ValueError("Enable runtime_release_required before supplying runtime releases")
        if self.runtime_model_enabled and (
            not self.model_url
            or (self.model_release_required and not self.runtime_release_required)
        ):
            raise ValueError(
                "Runtime remote planning needs an explicit model independent of refund release gates"
            )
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
        if self.model_release_required and not self.model_url:
            raise ValueError("A release requirement needs a remote model")
        if self.model_release and not self.model_release_required:
            raise ValueError("Enable model_release_required before supplying release evidence")
        return self

    def target(self, tenant: str) -> str:
        if self.connector == "ledger" or self.integration_tenant != tenant:
            return "ledger"
        return self.connector + ":" + digest(self.connector_url)[:24]

    def evaluation_target(self, tenant: str, version: str) -> str | None:
        """Bind concrete routing, estimated costs and request format across alias promotion."""
        if (
            version not in ("primary", "candidate")
            or not self.model_url
            or self.integration_tenant != tenant
        ):
            return None
        candidate = version == "candidate"
        model = self.candidate_model if candidate else self.model_name
        if not model:
            return None
        return digest(
            {
                "tenant": tenant,
                "endpoint": self.model_url,
                "model": model,
                "request": PLANNING_REQUEST,
                "input": "intent-and-order-v1",
                "input_rate": self.candidate_input_price_per_million
                if candidate
                else self.input_price_per_million,
                "output_rate": self.candidate_output_price_per_million
                if candidate
                else self.output_price_per_million,
            }
        )

    def runtime_pin(self, request: SessionRequest) -> RuntimeReleasePin | None:
        return next(
            (
                pin
                for pin in self.runtime_releases
                if pin.agent == request.agent
                and pin.target == request.target
                and pin.observations == request.observations
            ),
            None,
        )

    def runtime_planner_target(self, tenant: str, request: SessionRequest) -> str | None:
        if not self.runtime_release_required:
            return self.planner_target(tenant)
        # Runtime and refund model releases use different evidence. Preserve
        # in-flight sessions when only an unrelated scope or signing key changes.
        pin = self.runtime_pin(request)
        return digest(
            [
                "runtime-release-v1",
                tenant,
                self.model_url,
                self.model_name,
                pin.model_dump() if pin else None,
            ]
        )

    def planner_target(self, tenant: str) -> str | None:
        if not self.model_url or not self.model_name or self.integration_tenant != tenant:
            return None
        # Secrets can rotate without silently rerouting already queued order data.
        if self.model_release_required:
            return digest(
                {
                    "target": self.evaluation_target(tenant, "primary"),
                    "release": self.model_release.model_dump() if self.model_release else None,
                }
            )
        return digest({"tenant": tenant, "endpoint": self.model_url, "model": self.model_name})

    def webhook(self, tenant: str) -> str | None:
        return self.webhook_url if self.integration_tenant == tenant else None
