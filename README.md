# Agent Blackbox

[简体中文](README.zh-CN.md) · [Operator guide](README.en.md) · [Verify a replay](docs/replay-verification.md) · [Python](sdk/python/README.md) · [TypeScript](sdk/typescript/README.md) · [Build & test](CONTRIBUTING.md) · [CI](https://github.com/Lance-Gan/agent-blackbox/actions/workflows/verify.yml)

**A self-hosted runtime for AI agents that can change business data.** An agent proposes a tool call. The worker checks the grant and the business state, pauses for independent review when necessary, and verifies the result against a receipt. Operators can inspect each decision, rehearse a failure and check a recorded sequence offline.

[Watch the 73-second English walkthrough](docs/demo/english/walkthrough.mp4) · [Follow its 118 events](docs/demo/english/README.md) · [Check the evidence offline](#inspect-without-running-a-server)

[![The support agent requested a ¥5,000 refund. The policy engine stopped the write at a ¥1,000 automatic limit.](docs/images/en/overview.png)](docs/images/en/overview.png)

## Run the local demo

Use Docker with Compose v2.24 or later. The demo runs a local planner, PostgreSQL, an API and a worker. It needs no provider account or API key.

```sh
git clone https://github.com/Lance-Gan/agent-blackbox.git
cd agent-blackbox
docker compose up -d --build --wait
```

You can also [download the source archive](https://api.github.com/repos/Lance-Gan/agent-blackbox/tarball/HEAD). Extract it, open the directory containing `compose.yaml` and run only the `docker compose` command above.

Open **[Runtime overview](http://127.0.0.1:8787/#overview)**. The console opens in English. Choose **中文** in the top bar to switch to Simplified Chinese. A saved preference survives reloads. Stored requests and audit events keep their original wording.

1. **Inspect the hold.** On a new browser profile, the overview starts a sample refund. If storage is blocked, use **New run**. The ¥5,000 request exceeds the ¥1,000 automatic limit.
2. **Review the effect.** Choose **Review action** to check the [order version and projected balance](docs/images/en/review.png). Approving resumes the worker. It checks the order and permission again, updates the local demo ledger and verifies the receipt. Denying ends the run without a refund.
3. **Follow the evidence.** Open **Time Machine**, choose **Compare events** and move the start and end selectors. [Export the event index](docs/replay-verification.md) for a second reviewer.

The demo has no sign-in and uses simulated identities. Keep it on loopback. Run `docker compose down` from the same directory to stop it. Named data volumes remain. For a team deployment, start a **separate** [self-hosted stack](docs/self-hosting.md) with scoped identities and independent reviewers. Read the [security boundaries](SECURITY.md) before connecting a business system.

## Rehearse a worker failure

Open the **[recovery drill](http://127.0.0.1:8787/#simulation/drill)**. Select **Start capture**, then **Run 3 comparisons**. A step limit stops the live reservation after three reads. Two local planners run against the same recorded inventory under normal conditions, [a shortage](docs/images/en/divergence.png) and a lost worker lease. These six branches cannot dispatch business writes.

[![Three paired scenarios showing the recovery path, units and outcome for each planner](docs/images/en/drill.png)](docs/images/en/drill.png)

Choose **Inspect recovery interval** to see the loss and takeover in the [same trace](docs/images/en/recovery.png). Try lowering the candidate budget from 23 to 22. The same observations now fail the budget check. Units measure configured tool work. For a different question, **Review 4 tool choices** compares predictions on the exact context available at each decision. [See which choice changed](docs/images/en/decisions.png).

## Connect an agent

Install the client from this checkout with `python -m pip install ./sdk/python`. Run this against the local demo. Amounts use integer CNY cents.

```python
from blackbox_sdk import Blackbox

client = Blackbox("http://127.0.0.1:8787", demo=True)
run = client.refund("ORD-7829", 500_000, key="ticket-42:refund", refund_reference="RET-42")
review = client.wait(run["id"])
print(review["status"], review["approval_id"])
```

Reuse the same request and key for retries. A second operator can locate the original with `client.resolve_refund("RET-42")`. Treat a write as complete only after a verified receipt. For a multi-step agent, see the [Python controller](examples/runtime/controller.py), [Node.js controller](examples/runtime/controller.mjs) and [tool graph](docs/images/en/session.png).

## Inspect without running a server

With Python 3.10 or later, run these commands from the repository root. They use the bundled samples and require no network.

```sh
python3 -I scripts/walkthrough.py
python3 -I scripts/runtime_sample.py
python3 -I scripts/build_review.py
```

The first command checks the refund receipt, worker takeover and tool choices shown in the English walkthrough. The second checks a separate experiment, including a budget that deliberately fails. The third builds `dist/review.html`. Open it in a browser for three recordings with English and Chinese captions. Jump from 32 chapters to the original evidence across 329 events. Use `--output` with a new path for another build. The bundled hashes detect inconsistency. Establishing origin requires an independent checkpoint or signer.

## Deployment and limits

| Question | Where to start |
| --- | --- |
| What can a model request? | [Planning and tool grants](README.en.md#trace-and-test-an-agent) · [Local OpenAPI](http://127.0.0.1:8787/openapi.json) · [HTTPS and MCP](docs/agent-runtime.md) |
| What survives a restart? | [Dispatch and receipt recovery](docs/integrations.md) · [Worker and database checks](docs/verification.md) |
| What changed between two events? | [Time Machine walkthrough](docs/replay-verification.md) · [Simulation Lab](docs/simulation-lab.md) |
| How can I evaluate a candidate? | [Paired scenarios](docs/session-experiments.md) · [Tool decisions](docs/model-benchmarks.md) · [Release checks](docs/runtime-release.md) |
| How do I operate it? | [Team deployment](docs/self-hosting.md) · [Offline kits](docs/offline-quickstart.md) · [Kubernetes](docs/kubernetes.md) · [Monitoring](docs/monitoring.md) · [Acceptance checklist](docs/acceptance.md) |

The extended operations manuals and historical acceptance records are in Chinese. External writes depend on provider-side deduplication, version checks and receipt lookup. Uncertain outcomes require reconciliation. The sandbox reuses recorded data and does not execute arbitrary code. Paid models and business connectors require explicit configuration. Test your own identity, privacy, recovery and capacity requirements before production use.

No open-source license has been selected.
