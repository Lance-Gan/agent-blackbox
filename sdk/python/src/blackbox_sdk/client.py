"""Synchronous client implemented with the standard library."""

from __future__ import annotations

import json
import math
import re
import time
from collections.abc import Iterator
from typing import Any, Literal, NoReturn, cast
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

MAX_DECISION_POINTS = 16
Data = dict[str, Any]
Tool = Literal["payments.refund", "orders.lookup", "records.delete", "data.export"]
Fault = Literal[
    "none", "timeout_once", "timeout_always", "order_frozen", "verify_mismatch", "lease_loss"
]
Action = Literal["approve", "reject"]
Model = Literal["local-v1", "local-v2", "primary", "candidate"]
DeliveryState = Literal["pending", "sending", "dead", "delivered"]


class BlackboxError(Exception):
    def __init__(self, code: str, message: str, status: int = 0, request_id: str | None = None):
        self.code, self.status, self.request_id = code, status, request_id
        super().__init__(message)


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> NoReturn:
        raise BlackboxError("unexpected_redirect", "API redirects are disabled")


def _id(value: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}", value):
        raise ValueError("Invalid resource ID")
    return value


def _point(event: Data | None) -> Data:
    if event is None:
        return {}
    sequence, value = event.get("sequence"), event.get("hash")
    if (
        type(sequence) is not int
        or not 0 < sequence < 2**63
        or not isinstance(value, str)
        or not re.fullmatch("[a-f0-9]{64}", value)
    ):
        raise ValueError("Invalid order observation reference")
    return {"snapshot_event": {"sequence": sequence, "hash": value}}


def _scenario(scenario: Data) -> Data:
    event = scenario.get("event")
    if not isinstance(event, dict):
        raise ValueError("Select a verified source event")
    return {**scenario, "event": _point(event)["snapshot_event"]}


def _benchmark_spec(spec: Data) -> Data:
    cases = spec.get("cases")
    if (
        not isinstance(cases, list)
        or not 1 <= len(cases) <= MAX_DECISION_POINTS
        or not all(isinstance(case, dict) for case in cases)
    ):
        raise ValueError("Provide between one and sixteen decision points")
    return {
        **spec,
        "cases": [{**_scenario(case), "source": _id(case.get("source", ""))} for case in cases],
    }


class Blackbox:
    def __init__(
        self,
        base_url: str = "http://127.0.0.1:8787",
        *,
        token: str | None = None,
        demo: bool = False,
        timeout: float = 20,
    ):
        parsed = urlsplit(base_url)
        if (
            not parsed.hostname
            or parsed.username is not None
            or parsed.password is not None
            or parsed.query
            or parsed.fragment
            or parsed.path not in ("", "/")
            or (
                parsed.scheme != "https"
                and not (
                    parsed.scheme == "http" and parsed.hostname in ("localhost", "127.0.0.1", "::1")
                )
            )
        ):
            raise ValueError("Expected an HTTPS origin, or HTTP on loopback")
        if bool(token) == demo:
            raise ValueError("Pass either token=... or demo=True")
        if timeout <= 0:
            raise ValueError("A positive timeout is required")
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self._headers = (
            {"Authorization": "Bearer " + token} if token else {"X-Blackbox-Client": "console"}
        )
        # Keep machine credentials out of ambient proxy settings.
        self._client = build_opener(ProxyHandler({}), _NoRedirect())

    def _open(
        self,
        path: str,
        method: str,
        body: Data | None = None,
        key: str | None = None,
        *,
        stream: bool = False,
        preview_hash: str | None = None,
    ) -> Any:
        headers = {**self._headers, "Accept": "text/event-stream" if stream else "application/json"}
        if key is not None:
            if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}", key):
                raise ValueError("Invalid idempotency key")
            headers["Idempotency-Key"] = key
        if preview_hash is not None:
            if not re.fullmatch("[0-9a-f]{64}", preview_hash):
                raise ValueError("Expected a preview fingerprint")
            headers["X-Blackbox-Preview"] = preview_hash
        data = None
        if body is not None:
            data = json.dumps(body, ensure_ascii=False, allow_nan=False).encode()
            headers["Content-Type"] = "application/json"
        request = Request(self.base_url + "/v1" + path, data=data, method=method, headers=headers)
        try:
            return self._client.open(request, timeout=self.timeout)
        except HTTPError as exc:
            with exc:
                try:
                    payload = json.loads(exc.read(8192))
                except (TypeError, ValueError):
                    payload = {}
            if not isinstance(payload, dict):
                payload = {}
            raise BlackboxError(
                payload.get("code", "http_error"),
                payload.get("message", "API request failed"),
                exc.code,
                exc.headers.get("X-Request-Id"),
            ) from exc
        except (URLError, TimeoutError, ConnectionError) as exc:
            raise BlackboxError(
                "transport", "API unavailable. Retry with the original key."
            ) from exc

    def _request(
        self,
        path: str,
        method: str = "GET",
        body: Data | None = None,
        key: str | None = None,
        *,
        preview_hash: str | None = None,
    ) -> Any:
        stream = self._open(path, method, body, key, preview_hash=preview_hash)
        try:
            with stream as response:
                return json.load(response)
        except (ValueError, TimeoutError, ConnectionError) as exc:
            raise BlackboxError(
                "response", "Unreadable API response. Reuse the original key."
            ) from exc

    def me(self) -> Data:
        return cast(Data, self._request("/me"))

    def submit(
        self,
        tool: Tool,
        order_id: str,
        *,
        key: str,
        amount_cents: int = 0,
        agent: str = "refund-assistant",
        reason: str = "Customer request",
        sandbox: bool = False,
        fault: Fault = "none",
        model: Literal["local-v2", "remote"] = "local-v2",
        refund_reference: str | None = None,
    ) -> Data:
        if (
            type(amount_cents) is not int
            or not 0 <= amount_cents <= 1_000_000_000
            or ((tool == "payments.refund") != (amount_cents > 0))
        ):
            raise ValueError("Only refunds take a positive integer amount_cents")
        if not sandbox and fault != "none":
            raise ValueError("Faults require sandbox=True")
        if refund_reference is not None and (sandbox or tool != "payments.refund"):
            raise ValueError("Only live refunds accept a refund reference")
        body = {
            **({"refund_reference": _id(refund_reference)} if refund_reference is not None else {}),
            "intent": {
                "tool": tool,
                "order_id": _id(order_id),
                "amount_cents": amount_cents,
                "agent": _id(agent),
                "reason": reason,
            },
            "sandbox": sandbox,
            "fault": fault,
            "model": model,
        }
        return cast(Data, self._request("/runs", "POST", body, key))

    def refund(
        self,
        order_id: str,
        amount_cents: int,
        *,
        key: str,
        agent: str = "refund-assistant",
        reason: str = "Customer request",
        sandbox: bool = False,
        model: Literal["local-v2", "remote"] = "local-v2",
        refund_reference: str | None = None,
    ) -> Data:
        return self.submit(
            "payments.refund",
            order_id,
            key=key,
            agent=agent,
            amount_cents=amount_cents,
            reason=reason,
            sandbox=sandbox,
            model=model,
            refund_reference=refund_reference,
        )

    def resolve_refund(self, ref: str) -> Data:
        """Look up a previously submitted operation. No business write is attempted."""
        return cast(Data, self._request("/refunds/resolve", "POST", {"refund_reference": _id(ref)}))

    def lookup(self, order_id: str, *, key: str, agent: str = "refund-assistant") -> Data:
        return self.submit(
            "orders.lookup", order_id, key=key, agent=agent, reason="Query order status"
        )

    def get_run(self, run_id: str) -> Data:
        return cast(Data, self._request("/runs/" + _id(run_id)))

    def list_runs(
        self, *, status: str | None = None, limit: int = 50, offset: int = 0
    ) -> list[Data]:
        params: Data = {"limit": limit, "offset": offset}
        if status:
            params["status"] = status
        return cast(list[Data], self._request("/runs?" + urlencode(params)))

    def runtime_catalog(self) -> Data:
        return cast(Data, self._request("/runtime/catalog"))

    def set_runtime_grant(self, agent: str, grant: Data, *, revision: int) -> Data:
        return cast(
            Data,
            self._request(
                "/runtime/agents/" + _id(agent), "PUT", {"grant": grant, "revision": revision}
            ),
        )

    def inventory(self) -> list[Data]:
        return cast(list[Data], self._request("/runtime/inventory"))

    def preview_session(self, request: Data) -> Data:
        """Resolve the plan without executing a tool, reserving quota, or starting a session."""
        return cast(Data, self._request("/runtime/sessions/preview", "POST", request))

    def start_session(self, request: Data, *, key: str, preview_hash: str | None = None) -> Data:
        """Start a bounded tool graph. Identity, inputs and graph stay pinned across retries."""
        return cast(
            Data,
            self._request("/runtime/sessions", "POST", request, key, preview_hash=preview_hash),
        )

    def get_session(self, session_id: str) -> Data:
        return cast(Data, self._request("/runtime/sessions/" + _id(session_id)))

    def sessions(
        self,
        *,
        status: str | None = None,
        agent: str | None = None,
        source: str | None = None,
        limit: int = 40,
        offset: int = 0,
    ) -> list[Data]:
        params: Data = {"limit": limit, "offset": offset}
        if status:
            params["status"] = status
        if source:
            params["source"] = _id(source)
        if agent:
            params["agent"] = _id(agent)
        return cast(list[Data], self._request("/runtime/sessions?" + urlencode(params)))

    def session_operations(
        self, window: Literal["1h", "24h", "7d"] = "24h", *, sandbox: bool = False
    ) -> Data:
        """Submission cohorts plus all current SDK, approval and retry waits in one scope."""
        params = urlencode({"window": window, "sandbox": str(sandbox).lower()})
        return cast(Data, self._request("/runtime/operations?" + params))

    def search_sessions(
        self,
        q: str | None = None,
        *,
        status: str | None = None,
        agent: str | None = None,
        sandbox: bool | None = None,
        source: str | None = None,
        target: str | None = None,
        model: str | None = None,
        created_from: int | None = None,
        created_before: int | None = None,
        before: Data | None = None,
        limit: int = 40,
    ) -> Data:
        """Seek through session history without including private terms in access URLs."""
        body = {
            "q": q,
            "status": status,
            "agent": _id(agent) if agent else None,
            "sandbox": sandbox,
            "before": before,
            "limit": limit,
        }
        for name, value in (
            ("source", source),
            ("target", target),
            ("model", model),
            ("created_from", created_from),
            ("created_before", created_before),
        ):
            if value is not None:
                body[name] = value
        return cast(Data, self._request("/runtime/sessions/search", "POST", body))

    def session_events(self, session_id: str) -> list[Data]:
        return cast(list[Data], self._request("/runtime/sessions/" + _id(session_id) + "/events"))

    def propose(
        self, session_id: str, *, turn: str, tool: str, arguments: Data, rationale: str
    ) -> Data:
        """Send the selected candidate unchanged. Never send private model reasoning."""
        if not re.fullmatch("[a-f0-9]{64}", turn):
            raise ValueError("A current turn is required")
        return cast(
            Data,
            self._request(
                "/runtime/sessions/" + _id(session_id) + "/proposals",
                "POST",
                {"turn": turn, "tool": tool, "arguments": arguments, "rationale": rationale},
            ),
        )

    def review_session(
        self, session_id: str, decision: Action, *, fingerprint: str, comment: str = ""
    ) -> Data:
        if not re.fullmatch("[a-f0-9]{64}", fingerprint):
            raise ValueError("A reviewed fingerprint is required")
        return cast(
            Data,
            self._request(
                "/runtime/sessions/" + _id(session_id) + "/decision",
                "POST",
                {"decision": decision, "fingerprint": fingerprint, "comment": comment},
            ),
        )

    def reconcile_session(self, session_id: str) -> Data:
        """Operator only. Read the receipt again without dispatching any business change."""
        return cast(
            Data, self._request("/runtime/sessions/" + _id(session_id) + "/reconcile", "POST")
        )

    def cancel_session(self, session_id: str) -> Data:
        return cast(Data, self._request("/runtime/sessions/" + _id(session_id) + "/cancel", "POST"))

    def wait_session(self, session_id: str, *, timeout: float = 60, interval: float = 0.4) -> Data:
        """Return at the next SDK turn, approval, or final state."""
        if timeout <= 0 or interval <= 0:
            raise ValueError("Expected positive timeout and interval")
        deadline = time.monotonic() + timeout
        while True:
            state = self.get_session(session_id)
            if state["status"] not in ("running", "queued", "retrying"):
                return state
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("Agent session is still active")
            time.sleep(min(remaining, interval))

    def operations(self, window: Literal["1h", "24h", "7d"] = "24h") -> Data:
        """Business run cohorts and the workspace-wide open attention queue."""
        return cast(Data, self._request("/operations?" + urlencode({"window": window})))

    def search_runs(
        self,
        q: str | None = None,
        *,
        status: str | None = None,
        sandbox: bool | None = None,
        tool: Tool | None = None,
        limit: int = 50,
        before: Data | None = None,
        created_from: int | None = None,
        created_before: int | None = None,
    ) -> Data:
        """Search visible runs. Pass next_cursor as before to get the next page."""
        if type(limit) is not int or not 1 <= limit <= 200:
            raise ValueError("Expected a run page size between 1 and 200")
        body: Data = {
            "q": q,
            "status": status,
            "sandbox": sandbox,
            "tool": tool,
            "limit": limit,
            "before": before,
            "created_from": created_from,
            "created_before": created_before,
        }
        return cast(
            Data,
            self._request("/runs/search", "POST", {k: v for k, v in body.items() if v is not None}),
        )

    def wait(self, run_id: str, *, timeout: float = 60, interval: float = 0.4) -> Data:
        """Stop on an approval, an uncertain outcome or a terminal status."""
        if interval <= 0 or timeout <= 0:
            raise ValueError("Expected positive timeout and interval")
        deadline = time.monotonic() + timeout
        while True:
            run = self.get_run(run_id)
            if run["status"] not in ("running", "queued", "retrying"):
                return run
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("Run is still active")
            time.sleep(min(remaining, interval))

    def cancel(self, run_id: str) -> Data:
        return cast(Data, self._request("/runs/" + _id(run_id) + "/cancel", "POST"))

    def reconcile(self, run_id: str) -> Data:
        return cast(Data, self._request("/runs/" + _id(run_id) + "/reconcile", "POST"))

    def deliveries(
        self, *, state: DeliveryState | None = None, before: int | None = None, limit: int = 100
    ) -> list[Data]:
        if type(limit) is not int or not 1 <= limit <= 200:
            raise ValueError("Expected a delivery page size between 1 and 200")
        params: dict[str, str | int] = {"limit": limit}
        if state is not None:
            if state not in ("pending", "sending", "dead", "delivered"):
                raise ValueError("Unknown delivery state")
            params["state"] = state
        if before is not None:
            if type(before) is not int or not 0 < before < 2**63:
                raise ValueError("Expected a positive delivery cursor")
            params["before"] = before
        return cast(list[Data], self._request("/deliveries?" + urlencode(params)))

    def retry_delivery(self, delivery_id: str) -> Data:
        return cast(Data, self._request("/deliveries/" + _id(delivery_id) + "/retry", "POST"))

    def approvals(self, *, state: str = "pending", limit: int = 50, offset: int = 0) -> list[Data]:
        return cast(
            list[Data],
            self._request(
                "/approvals?" + urlencode({"state": state, "limit": limit, "offset": offset})
            ),
        )

    def evidence(self, approval_id: str) -> Data:
        return cast(Data, self._request("/approvals/" + _id(approval_id)))

    def decide(
        self, approval_id: str, decision: Action, *, fingerprint: str, comment: str = ""
    ) -> Data:
        if not re.fullmatch("[0-9a-f]{64}", fingerprint):
            raise ValueError("A reviewed SHA-256 fingerprint is required")
        return cast(
            Data,
            self._request(
                "/approvals/" + _id(approval_id) + "/decision",
                "POST",
                {"decision": decision, "fingerprint": fingerprint, "comment": comment},
            ),
        )

    def preview_order(self, source: str, scenario: Data) -> Data:
        """Read-only policy comparison at a recorded order observation."""
        return cast(
            Data,
            self._request(
                "/simulations/orders/" + _id(source) + "/preview", "POST", _scenario(scenario)
            ),
        )

    def fork_order(self, source: str, scenario: Data, *, key: str) -> Data:
        return cast(
            Data,
            self._request("/simulations/orders/" + _id(source), "POST", _scenario(scenario), key),
        )

    def fork_session(self, source: str, scenario: Data, *, key: str) -> Data:
        return cast(
            Data,
            self._request("/simulations/sessions/" + _id(source), "POST", _scenario(scenario), key),
        )

    def branch(self, child: str) -> Data:
        return cast(Data, self._request("/simulations/" + _id(child)))

    def branches(
        self,
        *,
        kind: Literal["order", "session"] | None = None,
        source: str | None = None,
        root: str | None = None,
        limit: int = 20,
        offset: int = 0,
    ) -> list[Data]:
        params: Data = {"limit": limit, "offset": offset}
        if kind:
            params["kind"] = kind
        if source:
            params["source"] = _id(source)
        if root:
            params["root"] = _id(root)
        return cast(list[Data], self._request("/simulations?" + urlencode(params)))

    def wait_branch(self, child: str, *, timeout: float = 60, interval: float = 0.4) -> Data:
        if timeout <= 0 or interval <= 0:
            raise ValueError("Expected positive timeout and interval")
        deadline = time.monotonic() + timeout
        while True:
            item = self.branch(child)
            if item["status"] not in ("queued", "running", "retrying"):
                return item
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("Simulation is still running")
            time.sleep(min(remaining, interval))

    def session_decisions(self, session_id: str) -> Data:
        """Read authenticated historical next-tool menus. No inference or tool calls."""
        return cast(Data, self._request("/runtime/sessions/" + _id(session_id) + "/decisions"))

    def preview_benchmark(self, spec: Data) -> Data:
        """Inspect the exact model inputs before explicitly authorizing any remote inference."""
        return cast(
            Data, self._request("/runtime/benchmarks/preview", "POST", _benchmark_spec(spec))
        )

    def start_benchmark(
        self, spec: Data, *, preview_hash: str, key: str, allow_remote: bool = False
    ) -> Data:
        if not isinstance(preview_hash, str) or not re.fullmatch("[a-f0-9]{64}", preview_hash):
            raise ValueError("Review and pin a benchmark preview")
        if type(allow_remote) is not bool or allow_remote != (spec.get("mode") == "remote"):
            raise ValueError("Explicit allow_remote must match the reviewed model mode")
        body = {
            "spec": _benchmark_spec(spec),
            "preview_hash": preview_hash,
            "allow_remote": allow_remote,
        }
        return cast(Data, self._request("/runtime/benchmarks", "POST", body, key))

    def benchmarks(self, *, limit: int = 20, offset: int = 0) -> list[Data]:
        return cast(
            list[Data],
            self._request("/runtime/benchmarks?" + urlencode({"limit": limit, "offset": offset})),
        )

    def benchmark(self, job: str) -> Data:
        return cast(Data, self._request("/runtime/benchmarks/" + _id(job)))

    def runtime_releases(self) -> Data:
        """Inspect evidence for deployed remote tool selectors without calling them."""
        return cast(Data, self._request("/runtime/releases"))

    def benchmark_release_pin(
        self, job: str, *, max_age_seconds: int = 604800, min_cases: int = 1
    ) -> Data:
        """Propose a deployment pin. No live configuration is changed."""
        if (
            type(max_age_seconds) is not int
            or not 60 <= max_age_seconds <= 7776000
            or type(min_cases) is not int
            or not 1 <= min_cases <= MAX_DECISION_POINTS
        ):
            raise ValueError("Invalid release age or decision count")
        return cast(
            Data,
            self._request(
                "/runtime/benchmarks/" + _id(job) + "/release-pin",
                "POST",
                {"max_age_seconds": max_age_seconds, "min_cases": min_cases},
            ),
        )

    def cancel_benchmark(self, job: str) -> Data:
        return cast(Data, self._request("/runtime/benchmarks/" + _id(job) + "/cancel", "POST"))

    def wait_benchmark(self, job: str, *, timeout: float = 360, interval: float = 0.5) -> Data:
        if not all(math.isfinite(t) and t > 0 for t in (timeout, interval)):
            raise ValueError("Expected positive timeout and interval")
        deadline = time.monotonic() + timeout
        while True:
            item = self.benchmark(job)
            if item["status"] in ("completed", "failed", "cancelled"):
                return item
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("Model comparison is still running")
            time.sleep(min(remaining, interval))

    def start_experiment(self, spec: Data, *, key: str) -> Data:
        """Atomically enqueue both local policies on each pinned historical case."""
        cases = spec.get("cases")
        if (
            not isinstance(cases, list)
            or not 1 <= len(cases) <= 8
            or not all(isinstance(c, dict) for c in cases)
        ):
            raise ValueError("Provide between one and eight historical scenarios")
        body = {
            **spec,
            "cases": [{**_scenario(c), "source": _id(c.get("source", ""))} for c in cases],
        }
        return cast(Data, self._request("/runtime/experiments", "POST", body, key))

    def experiments(self, *, limit: int = 20, offset: int = 0) -> list[Data]:
        return cast(
            list[Data],
            self._request("/runtime/experiments?" + urlencode({"limit": limit, "offset": offset})),
        )

    def experiment(self, experiment_id: str) -> Data:
        return cast(Data, self._request("/runtime/experiments/" + _id(experiment_id)))

    def cancel_experiment(self, experiment_id: str) -> Data:
        return cast(
            Data, self._request("/runtime/experiments/" + _id(experiment_id) + "/cancel", "POST")
        )

    def wait_experiment(
        self, experiment_id: str, *, timeout: float = 120, interval: float = 0.5
    ) -> Data:
        if not all(math.isfinite(t) and t > 0 for t in (timeout, interval)):
            raise ValueError("Expected positive timeout and interval")
        deadline = time.monotonic() + timeout
        while True:
            item = self.experiment(experiment_id)
            if item["gate"] is not None and item["report_hash"]:
                return item
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("Session evaluation is still running")
            time.sleep(min(remaining, interval))

    def replay(
        self, run_id: str, *, key: str, fault: Fault = "none", snapshot_event: Data | None = None
    ) -> Data:
        body = {"fault": fault, **_point(snapshot_event)}
        return cast(Data, self._request("/runs/" + _id(run_id) + "/replay", "POST", body, key))

    def events(
        self,
        run_id: str | None = None,
        *,
        after: int = 0,
        limit: int = 100,
        through: int | None = None,
        descending: bool = False,
        search: str | None = None,
    ) -> list[Data]:
        query: Data = {"after": after, "limit": limit}
        if through is not None:
            query["through"] = through
        if descending:
            query["descending"] = "true"
        if search:
            query["q"] = search
        if run_id:
            query["run_id"] = _id(run_id)
        return cast(list[Data], self._request("/events?" + urlencode(query)))

    def history(self, run_id: str | None = None, *, after: int = 0) -> Iterator[Data]:
        """Read all visible events through a fixed upper sequence, oldest first."""
        latest = self.events(run_id, after=after, descending=True, limit=1)
        if not latest:
            return
        through = latest[0]["sequence"]
        while after < through:
            page = self.events(run_id, after=after, through=through, limit=200)
            if not page:
                raise BlackboxError(
                    "truncated_events", "Event history did not reach the captured sequence"
                )
            for event in page:
                sequence = event["sequence"]
                if not after < sequence <= through or (run_id and event.get("run_id") != run_id):
                    raise BlackboxError("invalid_events", "Event cursor or run did not match")
                after = sequence
                yield event

    def stream(self, *, after: int = 0) -> Iterator[Data]:
        """Resume using the last event sequence as after. Does not silently reconnect."""
        with self._open(
            "/events/stream?" + urlencode({"after": after}), "GET", stream=True
        ) as response:
            kind = ""
            for line in response:
                text = line.decode().strip()
                if text.startswith("event: "):
                    kind = text[7:]
                    if kind == "revoked":
                        raise BlackboxError("revoked", "Session revoked", 401)
                if text.startswith("data: ") and kind == "audit":
                    yield json.loads(text[6:])

    def verify_audit(self, *, event: Data | None = None) -> Data:
        """Check the full tenant chain, optionally binding a recorded event to the same scan."""
        path = "/audit/verify"
        pin = None
        if event is not None:
            pin = _point(event)["snapshot_event"]
            path += "?" + urlencode({"sequence": pin["sequence"], "event_hash": pin["hash"]})
        result = cast(Data, self._request(path))
        if pin is not None and result.get("valid") is True:
            matched = result.get("matched_event")
            if (
                not isinstance(matched, dict)
                or type(matched.get("sequence")) is not int
                or matched != pin
            ):
                raise BlackboxError(
                    "audit.event_unverified", "The server did not confirm this event"
                )
        return result

    def refund_budget(self) -> Data:
        """Read confirmed and still-reserved CNY refund amounts across orders."""
        return cast(Data, self._request("/refund-budget"))

    def policy(self) -> Data:
        return cast(Data, self._request("/policy"))

    def preview_policy(self, policy: Data, *, revision: int, limit: int = 50) -> Data:
        """Reclassify recent non-sandbox requests without contacting a model or tool."""
        body = {"policy": policy, "revision": revision, "limit": limit}
        return cast(Data, self._request("/policy/preview", "POST", body))

    def update_policy(
        self, policy: Data, *, revision: int, expected_hash: str | None = None
    ) -> Data:
        body: Data = {"policy": policy, "revision": revision}
        if expected_hash is not None:
            body["expected_hash"] = expected_hash
        return cast(Data, self._request("/policy", "PUT", body))

    def case_from_run(
        self,
        run_id: str,
        *,
        title: str,
        reason: str,
        expected: Literal["allow", "approval", "deny"],
        agent: str = "refund-assistant",
        snapshot_event: Data | None = None,
    ) -> Data:
        """Create an unsaved, manually labelled draft with a new order identifier."""
        body = {
            "run_id": _id(run_id),
            **_point(snapshot_event),
            "title": title,
            "reason": reason,
            "expected": expected,
            "agent": agent,
        }
        return cast(Data, self._request("/evaluation-suite/from-run", "POST", body))

    def create_suite(self, name: str, cases: list[Data], *, key: str) -> Data:
        return cast(Data, self._request("/suites", "POST", {"name": name, "cases": cases}, key))

    def revise_suite(self, suite_id: str, cases: list[Data], *, parent: int, key: str) -> Data:
        body = {"parent": parent, "cases": cases}
        return cast(
            Data, self._request("/suites/" + _id(suite_id) + "/revisions", "POST", body, key)
        )

    def saved_suite(self, suite_id: str, *, revision: int | None = None) -> Data:
        path = "/suites/" + _id(suite_id)
        if revision is not None:
            path += "?" + urlencode({"revision": revision})
        return cast(Data, self._request(path))

    def suites(
        self, suite_id: str | None = None, *, limit: int = 25, before: int | None = None
    ) -> list[Data]:
        """List heads, or list all revisions of one suite by descending audit sequence."""
        path = "/suites"
        if suite_id is not None:
            path += "/" + _id(suite_id) + "/revisions"
        query = {"limit": limit}
        if before is not None:
            query["before"] = before
        return cast(list[Data], self._request(path + "?" + urlencode(query)))

    def evaluate(
        self,
        *,
        key: str,
        baseline: Model = "local-v1",
        candidate: Model = "local-v2",
        cases: list[Data] | None = None,
        policy: Data | None = None,
        suite_ref: Data | None = None,
    ) -> Data:
        if cases is not None and suite_ref is not None:
            raise ValueError("Choose a saved revision or inline cases")
        body: Data = {
            "baseline": baseline,
            "candidate": candidate,
            "cases": cases,
            "policy": policy,
        }
        if suite_ref is not None:
            body["suite_ref"] = suite_ref
        return cast(Data, self._request("/evaluations", "POST", body, key))

    def evaluation(self, evaluation_id: str) -> Data:
        return cast(Data, self._request("/evaluations/" + _id(evaluation_id)))

    def evaluation_suite(self) -> Data:
        return cast(Data, self._request("/evaluation-suite"))

    def cancel_evaluation(self, evaluation_id: str) -> Data:
        return cast(Data, self._request("/evaluations/" + _id(evaluation_id) + "/cancel", "POST"))

    def gate(self, evaluation_id: str, criteria: Data | None = None) -> Data:
        """Check the completed, audited result without calling either model again."""
        return cast(
            Data,
            self._request("/evaluations/" + _id(evaluation_id) + "/gate", "POST", criteria or {}),
        )

    def model_release(self) -> Data:
        """Inspect this tenant's current remote planning admission decision."""
        return cast(Data, self._request("/model-release"))

    def release_pin(self, evaluation_id: str, policy: Data | None = None) -> Data:
        """Export deployment evidence for review without changing the live model."""
        return cast(
            Data,
            self._request(
                "/evaluations/" + _id(evaluation_id) + "/release-pin", "POST", policy or {}
            ),
        )
