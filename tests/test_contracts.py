"""Regression checks on machine-readable contracts and public field boundaries."""

import json

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from blackbox.api import create_app
from blackbox.config import Settings
from blackbox.contracts import RunView
from blackbox.db import provision
from blackbox.domain import digest
from blackbox.evaluations import Lab
from blackbox.worker import Worker


def test_openapi_covers_authorization_errors_and_idempotency(database):
    settings = Settings(_env_file=None, mode="self-hosted")
    with TestClient(create_app(settings, database), base_url=settings.public_url) as api:
        spec = api.get("/openapi.json").raise_for_status().json()
    definitions = spec["components"]["schemas"]
    assert set(spec["components"]["securitySchemes"]) == {"AccessToken", "BrowserSession"}
    for path, operations in spec["paths"].items():
        if not path.startswith("/v1/"):
            continue
        for operation in operations.values():
            assert operation["security"] == [{"AccessToken": []}, {"BrowserSession": []}]
            responses = operation["responses"]
            assert {"401", "403", "409", "422"} <= responses.keys()
            assert responses["422"]["content"]["application/json"]["schema"]["$ref"].endswith(
                "/Failure"
            )
            if path == "/v1/events/stream":
                assert "text/event-stream" in responses["200"]["content"]
                continue
            for key, response in responses.items():
                if key.startswith("2") and key != "204":
                    shape = response["content"]["application/json"]["schema"]
                    assert "$ref" in shape or "$ref" in shape["items"]
            if any(p["name"] == "Idempotency-Key" for p in operation.get("parameters", [])):
                assert "200" in responses and ("201" in responses or "202" in responses)
    internal = {
        "credential",
        "reviewer_credential",
        "digest",
        "lease",
        "lease_until",
        "request_hash",
    }
    for name, contract in definitions.items():
        attributes = contract.get("properties", {})
        assert not internal.intersection(attributes)
        if "token" in attributes:
            assert name == "IssuedToken"
    assert definitions["RunView"]["additionalProperties"] is False


def test_audit_and_evaluation_hashes_match_serialized_responses(database):
    with database.transaction(write=True) as session:
        provision(session, "demo", "Contract tests", demo_orders=True)
    settings = Settings(_env_file=None, mode="demo")
    worker = Worker(database, settings)
    lab = Lab(database, settings)
    with TestClient(create_app(settings, database), base_url=settings.public_url) as api:
        api.headers.update({"X-Blackbox-Client": "console", "Idempotency-Key": "contract"})
        run = api.post("/v1/demo/start").raise_for_status().json()
        for _ in range(4):
            assert worker.tick()
        with pytest.raises(ValidationError):
            RunView.model_validate({**run, "credential": "private"})
        approval = api.get("/v1/approvals").raise_for_status().json()[0]
        result = (
            api.post(
                f"/v1/approvals/{approval['id']}/decision",
                json={"decision": "approve", "fingerprint": approval["fingerprint"]},
            )
            .raise_for_status()
            .json()
        )
        assert result["id"] == run["id"] and worker.tick() and worker.tick()
        report_id = api.post("/v1/evaluations", json={}).raise_for_status().json()["id"]
        for _ in range(32):
            assert lab.tick()
        report = api.get("/v1/evaluations/" + report_id).raise_for_status().json()
        assert report["status"] == "completed"
        events = api.get("/v1/events").raise_for_status().json()
        previous = "0" * 64
        for seq, event in enumerate(events, 1):
            assert event["sequence"] == seq and event["previous_hash"] == previous
            current = event.pop("hash")
            assert current == digest(event)
            previous = current
        assert events[-1]["data"]["results_hash"] == digest(report["results"])
        check = api.post("/v1/evaluations/" + report_id + "/gate", json={"min_cases": 16})
        assert check.raise_for_status().json()["passed"]
        assert check.json()["event_hash"] == previous
        assert check.json()["results_hash"] == digest(report["results"])
        assert (
            api.post("/v1/evaluations/" + report_id + "/gate", json={"no_cost": 1}).status_code
            == 422
        )
        assert previous == api.get("/v1/audit/verify").json()["hash"]
        assert "reviewer_credential" not in json.dumps(api.get("/v1/overview").json())


def test_closed_contract_errors_do_not_echo_private_values(database, caplog):
    settings = Settings(_env_file=None)
    app = create_app(settings, database)

    @app.get("/test-invalid-return", response_model=RunView)
    def invalid_return():
        return {"credential": "must-never-echo"}

    with TestClient(app, base_url=settings.public_url) as api:
        result = api.get("/test-invalid-return")
        assert result.status_code == 500
        assert result.json()["request_id"] == result.headers["X-Request-Id"]
        assert "must-never-echo" not in caplog.text + result.text
        assert api.get("/v1/events", params={"after": 10**24}).status_code == 422
