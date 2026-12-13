"""Exercise the maximum tool graph across prediction, offline grading and deployment."""

import json

import httpx
import pytest
from blackbox_sdk import verify_benchmark
from experiment_evidence import archive_for
from fastapi.testclient import TestClient
from test_agent_runtime import Harness
from test_runtime_adapters import ENDPOINT, PLANNER, reply
from test_runtime_release import path, promoted, status
from test_tool_benchmarks import REMOTE, get, peek, submit

from blackbox.api import create_app
from blackbox.domain import Problem
from blackbox.runtime.adapters import HttpsReader, ResponsesSelector
from blackbox.runtime.benchmark_worker import BenchmarkWorker
from blackbox.runtime.catalog import update_profile
from blackbox.runtime.commands import Runtime
from blackbox.runtime.contracts import Grant, GrantChange, SessionRequest
from blackbox.runtime.worker import Executor


def graph(count):
    return [
        {
            "name": f"chain.read_{index}",
            "description": f"Read stage {index}",
            "inputs": {
                "value": {
                    "kind": "integer",
                    **({"source": f"chain.read_{index - 1}"} if index else {}),
                }
            },
            "outputs": {"value": {"kind": "integer"}},
        }
        for index in range(count)
    ]


def register(database, count):
    tools = graph(count)
    h = Harness(database, **{**REMOTE, "runtime_tools": tools})
    update_profile(
        h.db,
        h.settings,
        h.admin,
        "chain-agent",
        GrantChange(
            revision=0,
            grant=Grant(tools=[m["name"] for m in tools], max_steps=16, allow_remote=True),
        ),
    )
    h.request = SessionRequest(
        agent="chain-agent",
        target=tools[-1]["name"],
        objective="Retrieve the final verified value",
        inputs={"value": 0},
    )
    return h


def test_longer_graph_still_forbidden_at_the_runtime_boundary(database):
    h = register(database, 17)
    with pytest.raises(Problem) as error:
        h.runtime.submit(h.operator, h.request, "over-limit")
    assert error.value.code == "runtime.graph_scope"


def test_all_sixteen_tools_can_be_graded_and_released_without_live_reads(database, tmp_path):
    h = register(database, 16)
    names = [m["name"] for m in graph(16)]
    reads, predictions = [], []

    def dispatch(request):
        body = json.loads(request.content)
        if str(request.url) == PLANNER:
            context = json.loads(body["input"])
            predictions.append((body["model"], context))
            return httpx.Response(200, json=reply(context["options"][0]["name"]))
        assert str(request.url) == ENDPOINT
        reads.append(body["tool"])
        return httpx.Response(
            200,
            json={"call_id": body["call_id"], "output": {"value": body["arguments"]["value"] + 1}},
        )

    with (
        httpx.Client(transport=httpx.MockTransport(dispatch)) as transport,
        TestClient(create_app(h.settings, h.db), base_url=h.settings.public_url) as api,
    ):
        h.api, h.auth, h.mode = api, h.admin_auth, "remote"
        reader = HttpsReader(ENDPOINT, REMOTE["runtime_tools_key"], transport)
        h.executor = Executor(h.db, h.settings, reader=reader)
        source = h.drain(h.runtime.submit(h.operator, h.request, "source")[0])
        assert source.status == "succeeded" and source.result == {"value": 16}
        assert reads == names and predictions == []
        source_path = "/v1/runtime/sessions/" + source.id + "/decisions"
        decisions = h.api.get(source_path, headers=h.auth).raise_for_status().json()
        assert decisions["scope"]["tools"] == names
        points = decisions["points"]
        assert [p["original"] for p in points] == names
        cases = [
            {"source": source.id, "event": p["event"], "expected": p["original"]} for p in points
        ]
        h.spec = {"name": "All steps", "cases": cases, "mode": h.mode}
        preview = peek(h).raise_for_status().json()
        assert preview["model_requests"] == 32
        assert peek(h, {**h.spec, "cases": [*cases, cases[0]]}).status_code == 422
        first = {"spec": h.spec, "preview_hash": preview["preview_hash"]}
        assert submit(h, first).status_code == 422
        changed = {**first, "allow_remote": True, "spec": {**h.spec, "cases": cases[:-1]}}
        assert submit(h, changed).status_code == 409
        accepted = {**first, "allow_remote": True}
        job = submit(h, accepted).raise_for_status().json()
        assert submit(h, accepted).json()["id"] == job["id"]
        assert not predictions and reads == names
        selectors = {
            side: ResponsesSelector(PLANNER, REMOTE["model_key"], transport, model, rates)
            for side, model, rates in [
                ("baseline", REMOTE["model_name"], (1, 2)),
                ("candidate", REMOTE["candidate_model"], (2, 3)),
            ]
        }
        worker = BenchmarkWorker(h.db, h.settings, selectors)
        for _ in range(32):
            assert worker.tick()
        assert not worker.tick()
        assert reads == names and len(predictions) == 32
        for i in range(16):
            baseline, candidate = predictions[i * 2 : i * 2 + 2]
            assert baseline[0] != candidate[0] and baseline[1] == candidate[1]
            assert [o["name"] for o in baseline[1]["observations"]] == names[:i]
        report = get(h, job["id"])
        assert report["gate"]["passed"] and report["gate"]["candidate"]["passed"] == 16
        artifact, history, head = archive_for(h, report, tmp_path)
        assert verify_benchmark(artifact, history, checkpoint=head)["gate"] == report["gate"]

        def pin(minimum):
            return api.post(path(job["id"]), json={"min_cases": minimum}, headers=h.auth)

        assert pin(17).status_code == 422
        proof = pin(16).raise_for_status().json()
        assert proof["min_cases"] == 16
        cfg = promoted(proof, runtime_tools=graph(16))
        assert status(h, cfg).state == "approved"
        runtime = Runtime(h.db, cfg)
        request = h.request.model_copy(update={"model": "remote"})
        session = runtime.submit(h.operator, request, "released")[0]
        assert reads == names and len(predictions) == 32
        h.executor = Executor(h.db, cfg, planner=selectors["candidate"], reader=reader)
        finished = h.drain(session)
        assert finished.status == "succeeded" and finished.result == source.result
        assert reads == 2 * names and len(predictions) == 48
        assert all(model == REMOTE["candidate_model"] for model, _ in predictions[32:])
