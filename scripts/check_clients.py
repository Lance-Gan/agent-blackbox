"""Cross-language acceptance test using only locally built distribution artifacts."""

import json
import os
import secrets
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any

from smoke import demo_server


def check(directory: Path, python: Path, node: Path) -> None:
    env = {
        key: value
        for key, value in os.environ.items()
        if key not in ("PYTHONPATH", "BB_TOKEN", "NODE_PATH")
    }

    def run(*commands: str, cwd: Path = directory) -> Any:
        output = subprocess.check_output(commands, cwd=cwd, env=env, text=True, timeout=45)
        return json.loads(output)

    def js(script: str) -> Any:
        return run(
            "node",
            "--input-type=module",
            "--eval",
            "import {Blackbox} from '@agent-blackbox/sdk';"
            "const bb=new Blackbox({baseUrl:process.env.BB_URL,demo:true});" + script,
            cwd=node,
        )

    def py(script: str) -> Any:
        return run(
            str(python / "bin/python"),
            "-c",
            "from blackbox_sdk import Blackbox; import json,os; "
            "bb=Blackbox(os.environ['BB_URL'],demo=True); " + script,
        )

    def cli(*arguments: str, expected: int = 0) -> Any:
        process = subprocess.run(
            [str(python / "bin/blackbox"), "--demo", "--compact", *arguments],
            capture_output=True,
            text=True,
            env=env,
            cwd=directory,
            timeout=45,
        )
        assert process.returncode == expected, (
            arguments[0],
            process.returncode,
            process.stderr[:512],
        )
        return json.loads(process.stdout)

    with demo_server() as url:
        import httpx
        from smoke import wait_for

        with httpx.Client(base_url=url) as client:
            wait_for(client, "/readyz", "status", "ready")
        env["BB_URL"] = url
        tools = cli("tools")
        assert tools == js("console.log(JSON.stringify(await bb.runtimeCatalog()))")
        assert tools == py("print(json.dumps(bb.runtime_catalog()))")
        session_spec = {
            "agent": "fulfillment",
            "target": "inventory.reserve",
            "objective": "Review reservation",
            "inputs": {"sku": "SKU-1001", "quantity": 3, "region": "east"},
        }
        env["BB_SPEC"] = json.dumps(session_spec)
        (directory / "session.json").write_text(env["BB_SPEC"])
        preview = cli("session-preview", "session.json")
        assert preview == py(
            "print(json.dumps(bb.preview_session(json.loads(os.environ['BB_SPEC']))))"
        )
        assert preview == js(
            "console.log(JSON.stringify(await bb.previewSession(JSON.parse(process.env.BB_SPEC))))"
        )
        assert (
            preview["minimum_units"] == 10 and preview["requires_approval"] and not cli("sessions")
        )
        env["BB_PLAN_HASH"] = preview["fingerprint"]
        row = py(
            "print(json.dumps(bb.start_session(json.loads(os.environ['BB_SPEC']),key='reserve-sdk',preview_hash=os.environ['BB_PLAN_HASH'])))"
        )
        assert row["fingerprint"] == preview["fingerprint"]
        assert (
            row["id"]
            == js(
                "console.log(JSON.stringify(await bb.startSession(JSON.parse(process.env.BB_SPEC),{key:'reserve-sdk',previewHash:process.env.BB_PLAN_HASH})))"
            )["id"]
        )
        assert (
            row["id"]
            == cli(
                "session-start",
                "session.json",
                "--key",
                "reserve-sdk",
                "--preview-hash",
                preview["fingerprint"],
            )["id"]
        )
        print(
            "PASS · identical non-executing preview and pinned start with retries in both SDKs and CLI"
        )
        env["BB_SESSION"] = row["id"]
        review = js("console.log(JSON.stringify(await bb.waitSession(process.env.BB_SESSION)))")
        assert (
            review["status"] == "awaiting_approval"
            and review["pending"]["arguments"]["quantity"] == 3
        )
        assert cli("session", row["id"]) == review
        cli(
            "session-review", row["id"], "approve", "--fingerprint", review["review"]["fingerprint"]
        )
        verified = py("print(json.dumps(bb.wait_session(os.environ['BB_SESSION'])))")
        assert verified["status"] == "succeeded" and verified["result"]["remaining"] == 117
        assert cli("inventory")[0]["available"] == 117
        assert cli("session-events", row["id"]) == js(
            "console.log(JSON.stringify(await bb.sessionEvents(process.env.BB_SESSION)))"
        )
        choices = cli("session-decisions", row["id"])
        assert (
            choices
            == py("print(json.dumps(bb.session_decisions(os.environ['BB_SESSION'])))")
            == js("console.log(JSON.stringify(await bb.sessionDecisions(process.env.BB_SESSION)))")
        )
        assert len(choices["points"]) == 4 and choices["remote"] is None
        assert set(choices["scope"]["tools"]) == {p["original"] for p in choices["points"]}
        assert choices["scope"]["observations"] == []
        spec = {
            "name": "Select the next tool",
            "mode": "local",
            "cases": [
                {"source": row["id"], "event": p["event"], "expected": p["original"]}
                for p in choices["points"]
            ],
        }
        env["BB_BENCH"] = json.dumps(spec)
        (directory / "bench.json").write_text(env["BB_BENCH"])
        inspected = cli("benchmark-preview", "bench.json")
        assert (
            inspected
            == py("print(json.dumps(bb.preview_benchmark(json.loads(os.environ['BB_BENCH']))))")
            == js(
                "console.log(JSON.stringify(await bb.previewBenchmark(JSON.parse(process.env.BB_BENCH))))"
            )
        )
        assert inspected["model_requests"] == 0
        env["BB_BENCH_HASH"] = inspected["preview_hash"]
        submitted = js(
            "console.log(JSON.stringify(await bb.startBenchmark(JSON.parse(process.env.BB_BENCH),{key:'tool-pair',previewHash:process.env.BB_BENCH_HASH})))"
        )
        env["BB_BENCH_JOB"] = submitted["id"]
        comparison = cli(
            "benchmark-start",
            "bench.json",
            "--key",
            "tool-pair",
            "--preview-hash",
            inspected["preview_hash"],
            "--wait",
        )
        assert (
            comparison["gate"]["passed"]
            and comparison["gate"]["improvements"] == 1
            and comparison["completed"] == 8
        )
        assert (
            comparison
            == js("console.log(JSON.stringify(await bb.waitBenchmark(process.env.BB_BENCH_JOB)))")
            == py("print(json.dumps(bb.wait_benchmark(os.environ['BB_BENCH_JOB'])))")
        )
        assert (
            cli("benchmarks")
            == js("console.log(JSON.stringify(await bb.benchmarks()))")
            == py("print(json.dumps(bb.benchmarks()))")
        )
        assert cli("benchmark", submitted["id"], "--wait") == comparison
        decision_pass = comparison
        (directory / "decisions-pass.json").write_text(json.dumps(decision_pass))
        spec["cases"][1]["expected"] = "delivery.quote"
        (directory / "bench-fail.json").write_text(json.dumps(spec))
        changed = cli("benchmark-preview", "bench-fail.json")
        assert changed["dataset_hash"] != inspected["dataset_hash"]
        declined = cli(
            "benchmark-start",
            "bench-fail.json",
            "--key",
            "bench-fail",
            "--preview-hash",
            changed["preview_hash"],
            "--wait",
            expected=3,
        )
        assert (
            "regression" in declined["gate"]["reasons"] and cli("inventory")[0]["available"] == 117
        )
        (directory / "decisions-declined.json").write_text(json.dumps(declined))
        print(
            "PASS · fixed decision inputs, pins, model comparisons and negative control across installed SDKs"
        )
        search = py("print(json.dumps(bb.search_sessions('SKU-1001',sandbox=False)))")
        assert search == js(
            "console.log(JSON.stringify(await bb.searchSessions({q:'SKU-1001',sandbox:false})))"
        )
        assert search["items"][0]["id"] == row["id"] and search["next_cursor"] is None
        stats = cli("session-operations", "--window", "1h")
        assert stats["counts"] == {"succeeded": 1} and stats["spent"] == 10
        assert cli("session-operations", "--sandbox")["counts"] == {}
        assert (
            js("console.log(JSON.stringify(await bb.sessionOperations('1h')))")["targets"]
            == stats["targets"]
        )
        assert py("print(json.dumps(bb.session_operations('1h')))")["targets"] == stats["targets"]
        detail = cli(
            "session-search",
            "--model",
            "local-v2",
            "--target",
            "inventory.reserve",
            "--no-sandbox",
            "--created-from",
            str(stats["start"]),
            "--created-before",
            str(stats["end"]),
        )
        assert detail == search
        print(
            "PASS · tool sessions, approval, receipt, event history and cohort filters across SDKs and CLI"
        )
        selectors = cli("runtime-releases")
        assert selectors == {
            "state": "unconfigured",
            "required": False,
            "model": None,
            "entries": [],
        }
        assert js("console.log(JSON.stringify(await bb.runtimeReleases()))") == selectors
        assert py("print(json.dumps(bb.runtime_releases()))") == selectors
        print("PASS · online tool selection release status across both SDKs and CLI")
        admission = cli("model-release")
        assert admission["state"] == "unconfigured" and not admission["allowed"]
        assert js("console.log(JSON.stringify(await bb.modelRelease()))") == admission
        submitted = py(
            "print(json.dumps(bb.refund('ORD-7829',500000,key='agent:ticket-123',refund_reference='case-A22')))"
        )
        env["BB_RUN"] = submitted["id"]
        approval = js("""
            const same=await bb.refund('ORD-7829',500000,{key:'agent:ticket-123',refundReference:'case-A22'});
            if(same.id!==process.env.BB_RUN) throw Error('Duplicate execution');
            const task=await bb.wait(same.id);
            if(task.status!=='awaiting_approval')throw Error('Expected approval');
            console.log(JSON.stringify(await bb.evidence(task.approval_id)));
        """)
        assert approval["run_id"] == submitted["id"]
        assert approval["evidence"]["intent"]["amount_cents"] == 500000
        assert approval["evidence"]["simulation"]["after_cents"] == 350000
        approved = cli(
            "approve",
            approval["id"],
            "--fingerprint",
            approval["fingerprint"],
            "--comment",
            "SDK test",
        )
        assert approved["id"] == submitted["id"]
        receipt = js("console.log(JSON.stringify((await bb.wait(process.env.BB_RUN)).receipt))")
        assert receipt["amount_cents"] == 500000 and receipt["operation_id"] == submitted["id"]
        assert cli("get", submitted["id"])["receipt"] == receipt
        assert py("print(json.dumps(bb.get_run(os.environ['BB_RUN'])['receipt']))") == receipt
        assert approval["evidence"]["refund_reference_hash"] == submitted["refund_reference_hash"]
        resolved = cli("resolve-refund", "case-A22")
        assert resolved["id"] == submitted["id"]
        assert py("print(json.dumps(bb.resolve_refund('case-A22')))") == resolved
        assert js("console.log(JSON.stringify(await bb.resolveRefund('case-A22')))") == resolved
        repeated = cli(
            "refund",
            "ORD-7829",
            "--amount-cents",
            "500000",
            "--key",
            "agent:ticket-123",
            "--reference",
            "case-A22",
        )
        assert repeated == resolved
        print("PASS · same refund reference and receipt across installed clients")
        trace = cli("trace", submitted["id"])
        assert sum(event["kind"] == "gateway.executed" for event in trace) == 1
        assert cli("verify")["valid"]
        event_pin = {k: trace[0][k] for k in ("sequence", "hash")}
        env["BB_AUDIT_EVENT"] = json.dumps(event_pin)
        for checked_pin in [
            cli(
                "verify",
                "--sequence",
                str(event_pin["sequence"]),
                "--event-hash",
                event_pin["hash"],
            ),
            py(
                "print(json.dumps(bb.verify_audit(event=json.loads(os.environ['BB_AUDIT_EVENT']))))"
            ),
            js(
                "console.log(JSON.stringify(await bb.verifyAudit(JSON.parse(process.env.BB_AUDIT_EVENT))))"
            ),
        ]:
            assert checked_pin["valid"] and checked_pin["matched_event"] == event_pin
        print("PASS · both clients and CLI bind one chosen event to a full-chain verification")
        spend = cli("refund-budget")["workspace"]
        assert spend["confirmed_cents"] >= 500000 and spend["reserved_cents"] == 0
        assert js("console.log(JSON.stringify((await bb.refundBudget()).workspace))") == spend
        assert py("print(json.dumps(bb.refund_budget()['workspace']))") == spend
        print("PASS · rolling refund budget agrees across both SDKs and CLI")
        page = cli("search", "ord-7829", "--status", "succeeded", "--no-sandbox", "--limit", "1")
        assert page["items"][0]["id"] == submitted["id"] and page["next_cursor"] is None
        assert py("print(json.dumps(bb.search_runs('ORD-7829',sandbox=False,limit=1)))") == page
        assert (
            js(
                "console.log(JSON.stringify(await bb.searchRuns({q:'ORD-7829',tool:'payments.refund',sandbox:false,limit:1})))"
            )
            == page
        )
        first = js("console.log(JSON.stringify(await bb.searchRuns({sandbox:false,limit:1})))")
        assert first["items"] == page["items"] and first["next_cursor"]
        prior = cli("search", "--no-sandbox", "--before", json.dumps(first["next_cursor"]))
        assert len(prior["items"]) == 3
        assert all(r["id"] != submitted["id"] and not r["sandbox"] for r in prior["items"])
        print("PASS · scoped run search with explicit sandbox=false across all clients")
        from blackbox.domain import canonical, uid
        from blackbox.webhooks import signature

        # Verify identical bytes produced by the runtime using both installed packages.
        stamp = str(int(time.time()))
        delivery, secret = uid("wh"), secrets.token_hex(32)
        body = canonical(trace[-1])
        env["INBOX_TEST"] = json.dumps(
            {
                "secret": secret,
                "tenant": trace[-1]["tenant"],
                "body": body,
                "headers": {
                    "X-Blackbox-Delivery": delivery,
                    "X-Blackbox-Timestamp": stamp,
                    "X-Blackbox-Signature": signature(secret, stamp, delivery, body.encode()),
                },
            }
        )
        python_event = py(
            "from blackbox_sdk import verify_webhook; "
            "params=json.loads(os.environ['INBOX_TEST']); params['body']=params['body'].encode(); "
            "verified=verify_webhook(**params); print(json.dumps([verified.delivery_id,verified.event]))"
        )
        ts_event = js("""
            const {verifyWebhook}=await import('@agent-blackbox/sdk');
            const params=JSON.parse(process.env.INBOX_TEST);
            params.body=Buffer.from(params.body);
            const verified=await verifyWebhook(params);
            console.log(JSON.stringify([verified.deliveryId,verified.event]));
        """)
        del env["INBOX_TEST"]
        assert python_event == ts_event == [delivery, trace[-1]]
        assert cli("deliveries", "--state", "dead") == []
        print("PASS · installed SDKs verify the same signed runtime event")
        point = next(event for event in trace if event["kind"] == "order.read")
        env["BB_POINT"] = json.dumps(point)
        earlier = cli(
            "replay",
            submitted["id"],
            "--sequence",
            str(point["sequence"]),
            "--key",
            "snapshot-1",
            "--wait",
        )
        assert earlier["sandbox"] and earlier["snapshot"] == point["data"]["output"]
        assert (
            js("""
          console.log(JSON.stringify(await bb.replay(process.env.BB_RUN,{key:'snapshot-1',snapshotEvent:JSON.parse(process.env.BB_POINT)})))
        """)["id"]
            == earlier["id"]
        )
        assert (
            py(
                "print(json.dumps(bb.replay(os.environ['BB_RUN'],key='snapshot-1',snapshot_event=json.loads(os.environ['BB_POINT']))))"
            )["id"]
            == earlier["id"]
        )
        print("PASS · one historical snapshot and idempotency key across CLI and both clients")
        scenario = {
            "label": "Refund replay",
            "revision": cli("policy")["revision"],
            "thresholds": {"auto_limit_cents": 500000, "hard_limit_cents": 800000},
            "fault": "lease_loss",
        }
        (directory / "scenario.json").write_text(json.dumps(scenario))
        env["BB_SCENARIO"] = json.dumps({**scenario, "event": point})
        preview = cli(
            "preview-order", submitted["id"], "scenario.json", "--sequence", str(point["sequence"])
        )
        assert (
            preview["candidate"]["verdict"] == "allow"
            and preview["baseline"]["verdict"] == "approval"
        )
        assert preview == js(
            "console.log(JSON.stringify(await bb.previewOrder(process.env.BB_RUN,JSON.parse(process.env.BB_SCENARIO))))"
        )
        assert preview == py(
            "print(json.dumps(bb.preview_order(os.environ['BB_RUN'],json.loads(os.environ['BB_SCENARIO']))))"
        )
        simulation = js(
            "console.log(JSON.stringify(await bb.forkOrder(process.env.BB_RUN,JSON.parse(process.env.BB_SCENARIO),{key:'fork-order'})))"
        )
        env["BB_BRANCH"] = simulation["id"]
        shadow = py("print(json.dumps(bb.wait_branch(os.environ['BB_BRANCH'])))")
        assert shadow["verified"] and shadow["recoveries"] == 1 and shadow["verdict"] == "allow"
        assert cli("branch", simulation["id"]) == shadow
        assert (
            cli(
                "simulate-order",
                submitted["id"],
                "scenario.json",
                "--sequence",
                str(point["sequence"]),
                "--key",
                "fork-order",
                "--wait",
            )
            == shadow
        )
        assert shadow == py(
            "print(json.dumps(bb.fork_order(os.environ['BB_RUN'],json.loads(os.environ['BB_SCENARIO']),key='fork-order')))"
        )
        session_event = cli("session-events", row["id"])[-1]
        session_test = {
            "label": "Stock replay",
            "revision": verified["binding"]["profile"]["revision"],
            "available": 0,
            "event": session_event,
        }
        env["BB_SCENARIO"] = json.dumps(session_test)
        branch = py(
            "print(json.dumps(bb.fork_session(os.environ['BB_SESSION'],json.loads(os.environ['BB_SCENARIO']),key='fork-session')))"
        )
        env["BB_BRANCH"] = branch["id"]
        stock_preview = js(
            "console.log(JSON.stringify(await bb.waitBranch(process.env.BB_BRANCH)))"
        )
        assert (
            stock_preview["status"] == "blocked"
            and stock_preview["reason"] == "runtime.stock_insufficient"
        )
        assert stock_preview == js(
            "console.log(JSON.stringify(await bb.forkSession(process.env.BB_SESSION,JSON.parse(process.env.BB_SCENARIO),{key:'fork-session'})))"
        )
        (directory / "session-test.json").write_text(
            json.dumps({k: v for k, v in session_test.items() if k != "event"})
        )
        assert (
            cli(
                "simulate-session",
                row["id"],
                "session-test.json",
                "--sequence",
                str(session_event["sequence"]),
                "--key",
                "fork-session",
                expected=3,  # CLI makes an expected policy block visible to pipelines.
            )
            == stock_preview
        )
        branches = cli("branches", "--root", row["id"])
        assert len(branches) == 1 and branches[0]["id"] == branch["id"]
        assert branches == py("print(json.dumps(bb.branches(root=os.environ['BB_SESSION'])))")
        assert branches == js(
            "console.log(JSON.stringify(await bb.branches({root:process.env.BB_SESSION})))"
        )
        print(
            "PASS · point-in-time scenario, lease recovery and stock simulation across CLI and SDKs"
        )
        session_case = {
            **session_test,
            "source": row["id"],
            "expected": "runtime.stock_insufficient",
            "forbidden_tools": ["delivery.quote"],
        }
        evaluation = {
            "name": "Fulfillment",
            "cases": [
                session_case,
                {
                    **session_case,
                    "label": "Verified",
                    "expected": "verified",
                    "forbidden_tools": [],
                    "available": 120,
                    "output": {"remaining": 117},
                },
            ],
        }
        env["BB_TRIAL_SPEC"] = json.dumps(evaluation)
        trial = js(
            "console.log(JSON.stringify(await bb.startExperiment(JSON.parse(process.env.BB_TRIAL_SPEC),{key:'trial'})))"
        )
        env["BB_TRIAL"] = trial["id"]
        finished = py("print(json.dumps(bb.wait_experiment(os.environ['BB_TRIAL'])))")
        assert (
            finished["completed"] == 4
            and finished["gate"]["passed"]
            and finished["gate"]["improvements"] == 1
        )
        assert cli("experiment", trial["id"], "--wait") == finished
        assert (
            js("console.log(JSON.stringify(await bb.waitExperiment(process.env.BB_TRIAL)))")
            == finished
        )
        assert (
            py(
                "print(json.dumps(bb.start_experiment(json.loads(os.environ['BB_TRIAL_SPEC']),key='trial')))"
            )
            == finished
        )
        assert (
            cli("experiments")
            == js("console.log(JSON.stringify(await bb.experiments()))")
            == py("print(json.dumps(bb.experiments()))")
        )
        (directory / "experiment.json").write_text(
            json.dumps({**finished["spec"], "max_candidate_units": 1})
        )
        failed = cli(
            "experiment-start", "experiment.json", "--wait", "--key", "fail-units", expected=3
        )
        assert failed["gate"]["reasons"] == ["total_units"]
        assert cli("experiment", failed["id"], expected=3) == failed
        (directory / "passed.json").write_text(json.dumps(finished))
        (directory / "denied.json").write_text(json.dumps(failed))
        assert cli("inventory")[0]["available"] == 117
        print(
            "PASS · paired historical session evaluation, measured gate and failing CLI exit code"
        )
        cases = cli(
            "case-from-run",
            submitted["id"],
            "--sequence",
            str(point["sequence"]),
            "--title",
            "Refund above threshold",
            "--reason",
            "Refund this purchase",
            "--expected",
            "approval",
        )
        assert cases[0]["intent"]["order_id"].startswith("CASE-")
        assert "ORD-7829" not in json.dumps(cases) and submitted["id"] not in json.dumps(cases)
        for sample in [
            js("""console.log(JSON.stringify(await bb.caseFromRun(process.env.BB_RUN,{
                title:'high',reason:'Refund this purchase',expected:'approval',snapshotEvent:JSON.parse(process.env.BB_POINT)})))"""),
            py(
                "print(json.dumps(bb.case_from_run(os.environ['BB_RUN'],title='high',reason='Refund this purchase',expected='approval',snapshot_event=json.loads(os.environ['BB_POINT']))))"
            ),
        ]:
            assert (
                sample["snapshot"]["refunded_cents"] == cases[0]["snapshot"]["refunded_cents"] == 0
            )
        del env["BB_POINT"]
        env["BB_CASES"] = json.dumps(cases)
        saved = py(
            "print(json.dumps(bb.create_suite('Customer care',json.loads(os.environ['BB_CASES']),key='save-1')))"
        )
        env["BB_SUITE"] = saved["ref"]["id"]
        newer = js("""
            const rows=JSON.parse(process.env.BB_CASES);
            rows[0].title="Approved wording";
            console.log(JSON.stringify(await bb.reviseSuite(process.env.BB_SUITE,rows,{key:'save-2',parent:1})))
        """)
        assert newer["ref"]["revision"] == 2
        assert cli("suite", env["BB_SUITE"]) == newer
        assert len(cli("suites", env["BB_SUITE"])) == 2
        ref = cli("suite", env["BB_SUITE"], "--revision", "1", "--ref")
        assert ref == saved["ref"]
        (directory / "case-ref.json").write_text(json.dumps(ref))
        comparison = cli(
            "evaluate", "--suite-ref", "case-ref.json", "--key", "run-saved-1", "--wait"
        )
        assert comparison["dataset"]["suite_ref"] == ref and comparison["dataset"]["cases"] == cases
        assert comparison["summary"]["candidate"]["passed"] == 1
        pinned = js("""
          const old=await bb.savedSuite(process.env.BB_SUITE,1)
          console.log(JSON.stringify(await bb.evaluate({key:'run-saved-1',suiteRef:old.ref})))
        """)
        assert pinned["id"] == comparison["id"]
        print(
            "PASS · CLI labelled an example, Python saved v1, TS added v2 and reran v1 by exact reference"
        )
        policy = cli("policy")
        policy["policy"]["auto_limit_cents"] = 500_000
        env["PROPOSED_POLICY"] = json.dumps(policy)
        (directory / "policy.json").write_text(env["PROPOSED_POLICY"])
        forecast = cli("policy-preview", "policy.json")
        assert forecast["examined"] == 4 and forecast["newly_automatic"] == 1
        for item in [
            py("print(json.dumps(bb.preview_policy(**json.loads(os.environ['PROPOSED_POLICY']))))"),
            js("""const proposal=JSON.parse(process.env.PROPOSED_POLICY);
            console.log(JSON.stringify(await bb.previewPolicy(proposal.policy,proposal.revision)))"""),
        ]:
            item["at"] = forecast["at"]
            assert item == forecast
        stop = subprocess.run(
            [
                str(python / "bin/blackbox"),
                "--demo",
                "policy-preview",
                "policy.json",
                "--no-relaxations",
            ],
            cwd=directory,
            env=env,
            capture_output=True,
            text=True,
            timeout=30,
        )
        assert stop.returncode == 3 and json.loads(stop.stdout)["passed"] is False
        assert cli("policy")["revision"] == policy["revision"]
        print(
            "PASS · three identical policy comparisons, one new automatic action, widening check exits 3"
        )
        exported = cli("audit-export", "history.ndjson", "--checkpoint", "anchor.json")
        assert exported["valid"] and exported["checked"] >= len(trace)
        events = py("print(json.dumps(next(bb.stream(after=0))))")
        assert events["sequence"] == 1
        report = cli("evaluate", "--key", "sdk:experiment", "--wait")
        assert report["status"] == "completed" and report["summary"]["candidate"]["count"] == 16
        print("PASS · wheel + npm tarball + CLI observed one approved and verified write")
        env["BB_EVAL"] = report["id"]
        result = cli("gate", report["id"], "--min-cases", "16", "--max-cost-usd", "0")
        assert result["passed"] and not result["regressions"] and len(result["improvements"]) == 4
        js_gate = js(
            "console.log(JSON.stringify(await bb.gate(process.env.BB_EVAL, {min_cases:16,max_cost_usd:0})))"
        )
        py_gate = py(
            "print(json.dumps(bb.gate(os.environ['BB_EVAL'], {'min_cases':16,'max_cost_usd':0})))"
        )
        assert result == js_gate == py_gate
        # A CI system must receive a nonzero exit and parseable JSON for a failed release.
        negative = subprocess.run(
            [
                str(python / "bin/blackbox"),
                "--demo",
                "--compact",
                "evaluate",
                "--key",
                "sdk:negative",
                "--baseline",
                "local-v2",
                "--candidate",
                "local-v1",
                "--gate",
                "--dataset-hash",
                report["dataset_hash"],
            ],
            cwd=directory,
            env=env,
            capture_output=True,
            text=True,
            timeout=45,
        )
        assert negative.returncode == 3, negative.stderr
        denied = json.loads(negative.stdout)
        assert not denied["passed"] and denied["regressions"] == result["improvements"]
        print("PASS · release gate agrees across SDKs, negative control correctly exits 3")
        saved_policy = cli(
            "policy-apply", "policy.json", "--expected-hash", forecast["proposed_hash"]
        )
        assert saved_policy["revision"] == policy["revision"] + 1

    # The HTTP server has stopped and no credential is passed to the verifier.
    checked = run(
        str(python / "bin/blackbox"), "audit-check", "history.ndjson", "--checkpoint", "anchor.json"
    )
    assert checked["valid"] and checked["independently_pinned_through"] == exported["checked"]
    print("PASS · independent offline CLI verification after server shutdown")

    # Exercise the published quick start against an installed wheel, with no network.
    root = Path(__file__).resolve().parents[1]
    for index, recording, counts in (
        ("docs/demo/english/range.json", "docs/demo/english/history.ndjson", (118, 2, 562, 0, 1)),
        ("examples/replay/lease.json", "docs/demo/runtime/history.ndjson", (168, 2, 857, 0, 1)),
        ("examples/replay/review.json", "docs/demo/events.ndjson", (43, 3, 10793, 10711, 0)),
    ):
        archive_path = root / recording
        interval = run(
            str(python / "bin/blackbox"),
            "replay-check",
            str(root / index),
            str(archive_path),
            "--checkpoint",
            str(archive_path.with_name("head.json")),
        )
        assert interval["valid"]
        assert (
            interval["checked"],
            interval["events_in_range"],
            interval["elapsed_ms"],
            interval["review_wait_ms"],
            interval["recoveries"],
        ) == counts
    print("PASS · recovery and review intervals match all three recorded investigations")
    base = ["history.ndjson", "--checkpoint", "anchor.json"]
    decision = cli(
        "benchmark-check",
        "decisions-pass.json",
        *base,
        "--id",
        decision_pass["id"],
        "--dataset-hash",
        decision_pass["preview"]["dataset_hash"],
    )
    assert decision["valid"] and decision["passed"] and decision["gate"] == decision_pass["gate"]
    negative_comparison = cli("benchmark-check", "decisions-declined.json", *base, expected=3)
    assert negative_comparison["valid"] and not negative_comparison["passed"]
    changed = {**decision_pass, "gate": {**decision_pass["gate"], "passed": False}}
    (directory / "decisions-changed.json").write_text(json.dumps(changed))
    invalid = cli("benchmark-check", "decisions-changed.json", *base, expected=2)
    assert not invalid["valid"] and invalid["code"] == "benchmark_gate_mismatch"
    print("PASS · offline decision comparison distinguishes passed, unmet and altered reports")
    passed = run(
        str(python / "bin/blackbox"),
        "experiment-check",
        "passed.json",
        *base,
        "--id",
        finished["id"],
        "--dataset-hash",
        finished["dataset_hash"],
    )
    assert passed["valid"] and passed["passed"] and passed["gate"] == finished["gate"]
    unmet = cli("experiment-check", "denied.json", *base, expected=3)
    assert unmet["valid"] and not unmet["passed"] and unmet["gate"] == failed["gate"]
    forged = {**finished, "gate": {**finished["gate"], "passed": False}}
    (directory / "changed.json").write_text(json.dumps(forged))
    invalid = cli("experiment-check", "changed.json", *base, expected=2)
    assert not invalid["valid"] and invalid["code"] == "experiment_hash_mismatch"
    print("PASS · offline experiment verification distinguishes passed, unmet and invalid reports")
    # Only ephemeral test keys inside the temporary package consumer. Never use the user's agent.
    no_agent = {k: v for k, v in env.items() if k != "SSH_AUTH_SOCK"}
    subprocess.run(
        ["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "test", "-f", "ephemeral"],
        cwd=directory,
        env=no_agent,
        check=True,
        timeout=10,
    )
    subprocess.run(
        [
            "ssh-keygen",
            "-Y",
            "sign",
            "-f",
            "ephemeral",
            "-n",
            "agent-blackbox-audit-v1",
            "anchor.json",
        ],
        cwd=directory,
        env=no_agent,
        check=True,
        timeout=10,
    )
    public = (directory / "ephemeral.pub").read_text()
    (directory / "allowed_signers").write_text(
        'witness@audit.example namespaces="agent-blackbox-audit-v1" ' + public
    )
    options = [
        str(python / "bin/blackbox"),
        "audit-check-signed",
        "history.ndjson",
        "--tenant",
        exported["tenant"],
        "--signer",
        "witness@audit.example",
        "--min-sequence",
        str(exported["checked"]),
        "--allowed-signers",
        "allowed_signers",
        "--signature",
        "anchor.json.sig",
    ]
    verified = run(*options)
    signed_decisions = run(
        options[0], "benchmark-check-signed", "decisions-pass.json", *options[2:]
    )
    assert (
        signed_decisions["archive"]["signature_verified"]
        and signed_decisions["gate"] == decision["gate"]
    )
    signed_report = run(options[0], "experiment-check-signed", "passed.json", *options[2:])
    assert (
        signed_report["archive"]["signature_verified"] and signed_report["gate"] == finished["gate"]
    )
    assert verified["signature_verified"] and verified["hash"] == exported["hash"]
    revoked = subprocess.run(
        [*options, "--revocations", "ephemeral.pub"],
        env=no_agent,
        cwd=directory,
        capture_output=True,
        text=True,
        timeout=20,
    )
    assert revoked.returncode == 3 and json.loads(revoked.stdout)["code"] == "signature_not_trusted"
    print("PASS · OpenSSH signed audit verified offline, revoked signer rejected")


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="bb-packages-") as tmp:
        directory = Path(tmp)
        python, node = directory / "python", directory / "node"
        node.mkdir()
        subprocess.run(["uv", "build", "sdk/python", "--out-dir", str(directory)], check=True)
        subprocess.run(["uv", "venv", str(python)], check=True)
        subprocess.run(
            [
                "uv",
                "pip",
                "install",
                "--python",
                str(python / "bin/python"),
                str(next(directory.glob("*.whl"))),
            ],
            check=True,
        )
        subprocess.run(["npm", "pack", "--pack-destination", tmp], cwd="sdk/typescript", check=True)
        subprocess.run(
            [
                "npm",
                "install",
                "--no-fund",
                "--no-audit",
                "--offline",
                "--prefix",
                str(node),
                str(next(directory.glob("*.tgz"))),
            ],
            check=True,
        )
        check(directory, python, node)


if __name__ == "__main__":
    main()
