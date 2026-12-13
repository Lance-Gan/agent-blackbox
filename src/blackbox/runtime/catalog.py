"""Resolve a typed tool graph and pin its least-privilege execution envelope."""

from collections.abc import Iterable

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..audit import record
from ..config import Settings
from ..db import Database, tenant_for
from ..domain import Actor, Data, Problem, Role, canonical, digest
from ..identity import active_role, human
from ..schema import AgentProfile, Inventory
from .contracts import (
    MAX_GRAPH_STEPS,
    Binding,
    Candidate,
    Catalog,
    CatalogItem,
    Completed,
    Grant,
    GrantChange,
    Limits,
    Manifest,
    Port,
    Ports,
    Profile,
    SessionRequest,
    Values,
)

ALGORITHM = "tool-graph-v1"
SKU = Port(kind="string")
QUANTITY = Port(kind="integer", minimum=1, maximum=10000)
REGION = Port(kind="string", choices=["east", "south", "north", "west"])
WAREHOUSE = Port(kind="string", source="catalog.lookup")
VERSION = Port(kind="integer", minimum=1, maximum=2**31 - 1)
AMOUNT = Port(kind="integer", minimum=0, maximum=1_000_000)
WEIGHT = Port(kind="integer", minimum=1, maximum=1_000_000)

NATIVE: tuple[Manifest, ...] = (
    Manifest(
        name="catalog.lookup",
        driver="native",
        effect="read",
        units=1,
        description="按 SKU 查找已登记商品的名称、发货仓与单件克重。",
        inputs={"sku": SKU},
        outputs={"product": Port(kind="string"), "warehouse": SKU, "weight_grams": WEIGHT},
    ),
    Manifest(
        name="inventory.check",
        driver="native",
        effect="read",
        units=2,
        description="核对发货仓，读取可用库存和资源版本。",
        inputs={"sku": SKU, "warehouse": WAREHOUSE},
        outputs={"available": AMOUNT, "stock_version": VERSION},
    ),
    Manifest(
        name="delivery.quote",
        driver="native",
        effect="read",
        units=2,
        description="按商品克重、件数和收货区域计算示例运费与运输天数。",
        inputs={
            "weight_grams": WEIGHT.model_copy(update={"source": "catalog.lookup"}),
            "quantity": QUANTITY,
            "region": REGION,
        },
        outputs={
            "fee_cents": Port(kind="integer", minimum=0),
            "eta_days": Port(kind="integer", minimum=1),
        },
    ),
    Manifest(
        name="inventory.reserve",
        driver="native",
        effect="write",
        units=5,
        description="人工复核后按原版本预留库存，独立读取预留回执验证结果。",
        inputs={
            "sku": SKU,
            "warehouse": WAREHOUSE,
            "quantity": QUANTITY,
            "stock_version": VERSION.model_copy(update={"source": "inventory.check"}),
            "available": AMOUNT.model_copy(update={"source": "inventory.check"}),
            "fee_cents": Port(kind="integer", minimum=0, source="delivery.quote"),
        },
        outputs={
            "reservation_id": Port(kind="session_id"),
            "reserved": QUANTITY,
            "remaining": AMOUNT,
            "version": VERSION,
        },
    ),
)
DEFAULTS = {
    "fulfillment": Grant(tools=[spec.name for spec in NATIVE], max_reservation=50),
    "stock-reader": Grant(
        tools=[spec.name for spec in NATIVE if spec.effect == "read"], max_steps=5, max_units=8
    ),
}


def seed_inventory(session: Session, tenant: str) -> None:
    """Seed only dedicated examples. Reinitialization never restores consumed stock."""
    for sku, title, warehouse, grams, available in (
        ("SKU-1001", "便携扩展坞", "SHA-01", 480, 120),
        ("SKU-1002", "显示器支架", "SZX-02", 3200, 8),
        ("SKU-1003", "会议麦克风", "SHA-01", 850, 0),
    ):
        if session.get(Inventory, (tenant, sku)) is None:
            session.add(
                Inventory(
                    tenant=tenant,
                    sku=sku,
                    name=title,
                    warehouse=warehouse,
                    weight_grams=grams,
                    available=available,
                )
            )


def manifests(settings: Settings, tenant: str) -> dict[str, Manifest]:
    result = {spec.name: spec for spec in NATIVE}
    if settings.integration_tenant == tenant and settings.runtime_tools_url:
        for external in settings.runtime_tools:
            result[external.name] = Manifest(**external.model_dump(), driver="https", effect="read")
    if settings.integration_tenant == tenant and settings.runtime_mcp_url:
        for external in settings.runtime_mcp_tools:
            result[external.name] = Manifest(**external.model_dump(), driver="mcp", effect="read")
    if (
        settings.mode != "demo"
        and settings.integration_tenant == tenant
        and settings.runtime_actions_url
    ):
        for action in settings.runtime_actions:
            result[action.name] = Manifest(
                **action.model_dump(), driver="https-action", effect="write"
            )
    return result


def tool_fingerprint(
    settings: Settings, tenant: str, registry: dict[str, Manifest], spec: Manifest
) -> str:
    if spec.driver != "https-action":
        return digest(spec.model_dump())
    # A read-only grant must never silently become a write grant after reconfiguration.
    # Pin the actual dependency graph too, but allow rotation of worker-only credentials.
    routes = {
        "https-action": settings.runtime_actions_url,
        "https": settings.runtime_tools_url,
        "mcp": settings.runtime_mcp_url,
    }
    dependencies: Data = {}
    remaining = [spec.name]
    while remaining:
        name = remaining.pop()
        if name in dependencies:
            continue
        item = registry.get(name)
        dependencies[name] = [item.model_dump(), routes.get(item.driver)] if item else None
        if item:
            remaining.extend(port.source for port in item.inputs.values() if port.source)
    return digest(["record-change-v1", tenant, spec.name, dependencies])


def profiles(session: Session, settings: Settings, tenant: str) -> dict[str, Profile]:
    result = {}
    if settings.mode == "demo" and tenant == "demo":
        result = {
            agent: Profile(agent=agent, revision=0, grant=grant)
            for agent, grant in DEFAULTS.items()
        }
    for item in session.scalars(select(AgentProfile).where(AgentProfile.tenant == tenant)):
        result[item.agent] = Profile(
            agent=item.agent, revision=item.revision, grant=Grant.model_validate(item.grant)
        )
    return result


def describe(ports: Ports) -> Data:
    return {
        "type": "object",
        "properties": {key: port.schema_entry() for key, port in ports.items()},
        "additionalProperties": False,
        "required": sorted(ports),
    }


def remote_model(settings: Settings, tenant: str) -> str | None:
    if (
        settings.runtime_model_enabled
        and settings.integration_tenant == tenant
        and (not settings.model_release_required or settings.runtime_release_required)
    ):
        return settings.model_name
    return None


def catalog(db: Database, settings: Settings, actor: Actor) -> Catalog:
    with db.transaction(tenant=actor.tenant) as session:
        workspace = tenant_for(session, actor.tenant)
        scope = profiles(session, settings, actor.tenant)
        available = manifests(settings, actor.tenant)
        model = remote_model(settings, actor.tenant)
        if actor.agent:
            profile = scope.get(actor.agent)
            if not profile or not profile.grant.enabled:
                raise Problem("runtime.agent_denied", "Agent is not enabled", 403)
            scope = {actor.agent: profile}
            available = {
                name: spec for name, spec in available.items() if name in profile.grant.tools
            }
            if not profile.grant.allow_remote:
                model = None
        return Catalog(
            profiles=list(scope.values()),
            remote_model=model,
            suspended=workspace.policy["suspended"],
            tools=[
                CatalogItem(
                    manifest=spec,
                    fingerprint=tool_fingerprint(settings, actor.tenant, available, spec),
                    input_schema=describe(spec.inputs),
                    output_schema=describe(spec.outputs),
                )
                for spec in available.values()
            ],
        )


def resolve(
    registry: dict[str, Manifest], granted: Iterable[str], targets: list[str]
) -> list[Manifest]:
    """Topological closure. Tools may consume only prior read results. No diamonds with competing literals."""
    scope = set(granted)
    result: dict[str, Manifest] = {}
    visiting: set[str] = set()
    literals: dict[str, Port] = {}

    def add(name: str) -> None:
        if name in result:
            return
        if name in visiting:
            raise Problem("runtime.tool_cycle", "Circular tool dependency", 422)
        if name not in scope or name not in registry:
            raise Problem("runtime.tool_denied", "Tool or prerequisite is not granted", 403)
        spec = registry[name]
        visiting.add(name)
        for key, port in spec.inputs.items():
            if port.source is None:
                if key in literals and literals[key] != port:
                    raise Problem("runtime.ambiguous_input", "Conflicting input definitions", 422)
                literals[key] = port
                continue
            add(port.source)
            upstream = result[port.source]
            output = upstream.outputs.get(port.field or key)
            if not output or upstream.effect != "read" or output.kind != port.kind:
                raise Problem("runtime.source_invalid", "Unbound or incompatible source", 422)
        visiting.remove(name)
        result[name] = spec

    for name in targets:
        add(name)
    return list(result.values())


def update_profile(
    db: Database, settings: Settings, actor: Actor, agent: str, change: GrantChange
) -> Profile:
    human(actor)
    actor.require(Role.ADMIN)
    grant = change.grant
    if grant.enabled:
        if grant.allow_remote and not remote_model(settings, actor.tenant):
            raise Problem("runtime.model_disabled", "Remote planning unavailable", 422)
        registry = manifests(settings, actor.tenant)
        for name in grant.tools:
            resolve(registry, grant.tools, [name])
        expected_pins = {
            name: tool_fingerprint(settings, actor.tenant, registry, registry[name])
            for name in grant.tools
            if registry[name].driver == "https-action"
        }
        if grant.action_pins != expected_pins:
            raise Problem(
                "runtime.action_pin", "Grant must pin every current action fingerprint", 422
            )
    with db.transaction(write=True, tenant=actor.tenant) as session:
        tenant_for(session, actor.tenant, lock=True)
        demo = settings.mode == "demo" and actor.tenant == "demo" and actor.credential is None
        if not demo and (
            not actor.credential
            or not active_role(
                session,
                actor.credential,
                tenant=actor.tenant,
                subject=actor.subject,
                role=Role.ADMIN,
                lock=True,
            )
        ):
            raise Problem("runtime.actor_revoked", "Administrator authorization expired", 403)
        collection = profiles(session, settings, actor.tenant)
        current = collection.get(agent)
        if (current.revision if current else 0) != change.revision:
            raise Problem("runtime.grant_conflict", "Agent policy revision changed")
        if not current and len(collection) >= 100:
            raise Problem("runtime.agent_limit", "Too many agent profiles", 429)
        next_revision = change.revision + 1
        row = session.get(AgentProfile, (actor.tenant, agent))
        if row is None:
            row = AgentProfile(tenant=actor.tenant, agent=agent)
            session.add(row)
        row.revision = next_revision
        row.grant = grant.model_dump()
        profile = Profile(agent=agent, revision=next_revision, grant=grant)
        record(
            session,
            actor.tenant,
            "runtime.profile_changed",
            actor.subject,
            {
                "profile": profile.model_dump(),
                "previous": current.model_dump() if current else None,
            },
        )
        return profile


def validate_values(ports: Ports, values: Values) -> None:
    if set(values) != set(ports) or not all(
        port.accepts(values[key]) for key, port in ports.items()
    ):
        raise Problem(
            "runtime.schema_mismatch", "Values do not conform to the bound tool schema", 422
        )


def bind(settings: Settings, tenant: str, profile: Profile, request: SessionRequest) -> Binding:
    grant = profile.grant
    if request.agent != profile.agent or not grant.enabled:
        raise Problem("runtime.agent_denied", "Agent is not enabled", 403)
    registry = manifests(settings, tenant)
    specs = resolve(registry, grant.tools, [*request.observations, request.target])
    if len(specs) > MAX_GRAPH_STEPS or any(
        spec.effect == "write" and request.target != spec.name for spec in specs
    ):
        raise Problem("runtime.graph_scope", "Only the explicit target can have side effects", 422)
    for spec in specs:
        pin = grant.action_pins.get(spec.name)
        if (spec.driver == "https-action" or pin) and (
            spec.driver != "https-action"
            or pin != tool_fingerprint(settings, tenant, registry, spec)
        ):
            raise Problem("runtime.action_pin", "Action authorization is missing or outdated", 403)
    literals = {
        key: port for spec in specs for key, port in spec.inputs.items() if port.source is None
    }
    validate_values(literals, request.inputs)
    if request.model == "remote" and (not grant.allow_remote or not remote_model(settings, tenant)):
        raise Problem("runtime.model_disabled", "Remote planning unavailable", 403)
    if request.model == "sdk" and not grant.allow_sdk:
        raise Problem("runtime.model_disabled", "SDK planning is disabled", 403)
    limits = Limits(
        steps=min(request.max_steps or grant.max_steps, grant.max_steps),
        units=min(request.max_units or grant.max_units, grant.max_units),
        seconds=min(request.timeout_seconds or grant.timeout_seconds, grant.timeout_seconds),
    )
    # Pin endpoints and prices but allow secret rotation. Public views expose only the hash.
    routing = digest(
        {
            "tenant": tenant,
            "model": request.model,
            "planner": settings.runtime_planner_target(tenant, request)
            if request.model == "remote"
            else None,
            "prices": [settings.input_price_per_million, settings.output_price_per_million]
            if request.model == "remote"
            else None,
            "gateway": settings.runtime_tools_url
            if any(spec.driver == "https" for spec in specs)
            else None,
            **(
                {"action": settings.runtime_actions_url}
                if any(spec.driver == "https-action" for spec in specs)
                else {}
            ),
            # Preserve bindings for sessions created before the additional driver existed.
            **(
                {"mcp": settings.runtime_mcp_url}
                if any(spec.driver == "mcp" for spec in specs)
                else {}
            ),
        }
    )
    return Binding(
        profile=profile, tools=specs, limits=limits, routing=routing, algorithm=ALGORITHM
    )


def live_binding(
    session: Session, settings: Settings, tenant: str, profile: Profile, request: SessionRequest
) -> Binding:
    """Use for execution and live previews. Historical menu reconstruction remains read-only."""
    binding = bind(settings, tenant, profile, request)
    if request.model == "remote" and settings.runtime_release_required:
        # Reports reconstruct their own historical menus via bind, independently of
        # live admission. Delay this import so the catalog can serve both paths.
        from .promotion import checked, denied

        pin = settings.runtime_pin(request)
        if not pin:
            raise denied("missing")
        checked(session, settings, tenant, pin, (request, binding))
    return binding


def candidates(
    request: SessionRequest, binding: Binding, history: list[Completed]
) -> list[Candidate]:
    """Generate possible calls from server-owned facts. Never merge untrusted output into inputs."""
    observed = {h.tool: h.output for h in history}
    result = []
    for tool in binding.tools:
        if tool.name in observed:
            continue
        arguments: Values = {}
        for key, port in tool.inputs.items():
            if port.source is None:
                arguments[key] = request.inputs[key]
            elif port.source in observed:
                arguments[key] = observed[port.source][port.field or key]
            else:
                break
        else:
            validate_values(tool.inputs, arguments)
            result.append(
                Candidate(tool=tool.name, arguments=arguments, units=tool.units, effect=tool.effect)
            )
    return result


def same_object(left: object, right: object) -> bool:
    # Python considers bool and int equal; the gateway must not.
    return canonical(left) == canonical(right)
