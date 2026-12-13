# Agent Blackbox · Operator guide

[Quick start](README.md) · [简体中文](README.zh-CN.md) · [Replay verification](docs/replay-verification.md) · [API guide](docs/api.md) · [Deployment](docs/self-hosting.md) · [Verification](docs/verification.md)

A self-hosted control plane and durable runtime for business operations proposed by AI agents. The platform supports typed multi-step agent sessions as well as order lookup and CNY refunds. Inspect a plan and pin its fingerprint before launch. Select a local strategy, bring a controller through an SDK, or enable a configured Responses-compatible model. Worker-side HTTPS and MCP integrations support explicitly registered read-only tools. A [separate, opt-in HTTPS adapter](docs/record-changes.md) supports independently approved, version-checked updates to nonfinancial records and a separate receipt lookup. Each proposed operation passes through authorization, simulation, optional independent review, conditional execution and receipt verification.

![An inventory reservation awaiting independent review and the tools behind it](docs/images/en/session.png)

[Watch the 73-second English walkthrough](docs/demo/english/walkthrough.mp4) · [Check the refund, worker recovery and tool choices against 118 events](docs/demo/english/README.md)

[Watch the 54-second recovery drill](docs/demo/runtime/blackbox-runtime.mp4) · [Recompute its three reports from 168 events](docs/demo/runtime/README.md) · [Watch the 47-second refund flow](docs/demo/blackbox.mp4) · [Check its 43 events against the demo ledger](docs/demo/README.md)

**Inspect all three recordings without a running service.** Use Python 3.10+ to run `python3 -I scripts/build_review.py` at the project root. Open `dist/review.html` in a local browser. The viewer opens in English and includes English and Chinese captions, 32 navigable chapters, three separate event chains, a budget comparison and the refund receipt with its ledger. All assets stay in one file. The viewer is read-only. It checks consistency against the bundled digests, which are not independent proof of origin. Use `--output` with a new path to rebuild.

Run `python3 -I scripts/runtime_sample.py` at the project root with Python 3.10+ to check the recorded inventory sample offline. The verifier uses the bundled Python SDK. It checks both a passing run and its negative budget control, plus eight predictions on fixed historical inputs. The archive and its checkpoint ship together, so independent trust requires a separate anchor. See the [capability matrix](docs/acceptance.md) and [release notes](CHANGELOG.md) in Chinese.

## Run locally

With Docker and Compose v2.24+ installed, run the following command from the repository root.

```sh
docker compose up -d --build --wait
```

Open the [recovery drill](http://127.0.0.1:8787/#simulation/drill) and choose [Start capture](docs/images/en/drill-start.png) to collect three local tool observations. A step budget prevents the live inventory write. Compare two local planning strategies across normal, out-of-stock, and worker lease-loss scenarios in six isolated branches. Inspect the [measured results](docs/images/en/drill.png), open the [recovery interval](docs/images/en/recovery.png) in Time Machine, or lower the candidate budget from 23 to 22 to see the gate reject the same dataset. [Runtime API and SDK examples](docs/agent-runtime.md) · [Simulation Lab](docs/simulation-lab.md) · [Paired regression suites](docs/session-experiments.md)

Open [the console](http://127.0.0.1:8787). On the first overview visit, the browser submits a fresh ¥5,000 demo refund if it can save the demo key. With storage blocked, start a task manually. Open a graph node to inspect its evidence. The refund exceeds the default ¥1,000 cumulative automatic limit. The reviewer can inspect the projected balance, approve or reject. Approval resumes a persisted workflow that rechecks authority and the order version before writing to the local demo ledger.

Check the [approval evidence](docs/images/en/review.png) for the cumulative threshold and projected balance recorded when a refund was submitted. If an order is reviewed twice, the event list ends at the selected request. To trace a decision back to its source, focus the [audit index](docs/images/audit-browser.png) and use the arrow keys and Enter. Each tick represents one visible result, regardless of elapsed time.

Use Ctrl + K or ⌘ + K for runs and page navigation. Open [node evidence](docs/images/node-evidence.png) to jump to the exact event, then [search the timeline](docs/images/time-find.png) by label, type, or event number. The workspace panel offers light, [dark](docs/images/en/session-dark.png), and system appearance.

The demo is unauthenticated, binds the host loopback interface and needs no external services or model keys. Keep it private. For team use, deploy a separate Compose project with `BB_MODE=self-hosted`, provision a tenant, and use scoped bearer credentials or OIDC. The console and login page default to English. Choose **中文** to switch languages without discarding form input. Existing audit data, custom tool values, CNY amounts and identifiers are preserved. The REST contract is available from [OpenAPI](http://127.0.0.1:8787/openapi.json).

## Trace and test an agent

Open [Agent Runtime](http://127.0.0.1:8787/#agents) and run `fulfillment`. The runtime derives a dependency graph from the tool contracts, performs reads and pauses before reserving stock. In [Time Machine](docs/simulation-lab.md), select the last event and create a regression suite. The three suggested cases run on two local planners, with a historical inventory snapshot, a shortage and a lost worker lease. A correct refusal can still fail the test if the agent proposed a forbidden tool or consumed too many units.

[![Paired decisions on the same historical tool contexts](docs/images/en/decisions.png)](docs/model-benchmarks.md)

Use **Compare events** to pin two points on one trace and inspect the [state and timing changes](docs/images/en/comparison.png). A shared link resolves only when the task and both event hashes match. The [offline verifier](docs/replay-verification.md) checks the interval against the full workspace audit export. The [compact view](docs/images/en/drill-mobile.png) exposes the same recovery evidence on a phone.

The [runtime guide](docs/agent-runtime.md) covers manifests, grants, remote planning and SDK-driven proposals. The [simulation lab](docs/simulation-lab.md) uses isolated historical observations. The [paired report](docs/session-experiments.md) links each finding to a sandbox session and its audit event. This comparison measures two local strategies. It does not change the live model or authorize any real write.

To isolate one decision, open a `runtime.proposed` event in Time Machine and launch a [next-tool comparison](docs/model-benchmarks.md). Check the expected and forbidden choices, inspect the exact context available before the proposal, then compare both versions. [Review disagreements](docs/images/en/decisions.png), token usage and estimated cost. The benchmark only asks for predictions. Remote comparisons require an authorized self-hosted workspace and explicit administrator consent. The fee check is applied after prediction.

## Integrate

Install the [Python client and CLI](sdk/python/README.md) with `python -m pip install ./sdk/python`. A [TypeScript package](sdk/typescript/README.md) is available for Node.js and Fetch clients.

```python
from blackbox_sdk import Blackbox

client = Blackbox("http://127.0.0.1:8787", demo=True)
run = client.refund("ORD-7829", 500_000, key="ticket-42:refund", refund_reference="RET-42")
review = client.wait(run["id"])
print(review["status"], review["approval_id"])
```

Amounts are integer CNY cents. Reuse the same actor, body and idempotency key for a retry. To hand over a case, look up `client.resolve_refund("RET-42")`. The [refund reference](docs/refund-references.md) is unique across submitters within the workspace. A second principal must review high-risk actions. Only treat a non-sandbox refund as complete after a successful terminal state and a verified receipt.

## Reliability and scope

PostgreSQL stores the durable queue, leases, workflow checkpoints, review evidence, audit chain and webhook outbox. API transactions use tenant-scoped row policies in the managed Compose stack. Workers run under a distinct database role. External writes require a stable operation ID, conditional version checks, provider deduplication and independent receipt lookup. An unresolved dispatch enters manual reconciliation. The platform makes no cross-system exactly-once guarantee.

A decision comparison accepts up to 16 historical proposals, enough to cover every tool in one maximum-size graph. Before contacting models, the editor identifies tools missing from the expected labels. Remote mode requires a reviewed preview and consent, with at most 32 model calls. Evaluation thresholds apply after predictions. The [full-graph check](tests/test_full_graph_review.py) uses isolated protocol fixtures.

The default planner is a small offline bilingual classifier. Remote Responses-compatible models, HTTPS business adapters, MCP and signed webhooks are opt-in. The evaluation lab measures paired runs on captured snapshots without payment access. The built-in cases are regression examples. Run `uv run --locked python scripts/connector_drill.py` to reproduce a lost payment response on an isolated HTTPS merchant, over both REST and MCP.

[Policy preview](docs/policy-preview.md) compares effective grants and reclassifies recent business inputs under both policies. It highlights new automatic refunds and missing evidence. Publication can check both the base revision and reviewed proposal hash.

The [agent workspace](docs/agent-runtime.md) supports dependency graphs, scoped tool manifests, external SDK controllers, optional remote planning and a transactional inventory example. [Time Machine and Simulation Lab](docs/simulation-lab.md) can replay a tool session, reuse recorded observations, compare local planning strategies, vary a budget or inject a lost lease. No remote readers, paid models, webhooks or business writes run in these branches. The stock-out example spends five tool units with the quote-first policy and three with the stock-first policy. These units measure configured work, not billing.

Run `uv run --locked python scripts/runtime_drill.py` to exercise mixed drivers over loopback TLS. A two-turn Responses fixture selects a CRM lookup over HTTPS and a discount lookup on a real Python MCP SDK server. Four sandbox branches then check the recorded structured output and a retry. The drill checks that no branch calls the provider or business endpoints again.

Timeline playback uses the last recorded order observation at or before the selected event. Sandbox replays and case drafts pin its sequence and hash, so an earlier approval can be tested even after an order change. A replay uses the current policy and local planner without calling the merchant.

[Regression suites](docs/evaluations.md#从历史任务建立回归集) can start from a captured order snapshot. The operator supplies new test wording and an expected outcome. The platform generates a test order ID and retains the financial amounts and state for review. Save immutable revisions, append new cases and refer to a specific revision and content hash when running an experiment.

[Rolling 24-hour refund budgets](docs/refund-budgets.md) can cap a workspace and each agent across orders. Unresolved writes retain their reservations until an authoritative outcome is available. The final budget check and write share a tenant lock and a database transaction.

For remote tool selection, administrators can [propose a deployment pin](docs/runtime-release.md) from a passed remote comparison. Set `BB_RUNTIME_RELEASE_REQUIRED=true` on the API and all workers. Only scopes with a matching entry in `BB_RUNTIME_RELEASES` can use remote planning. The entry binds the tenant, agent, objective tool, ordered extra observations, graph, grant, model destination, version and rates to a time-limited report. Exporting a proposal does not change the deployment.

For opt-in refund release enforcement, set `BB_MODEL_RELEASE_REQUIRED=true` with a configured remote planner. The API and worker check the pinned evaluation event, dataset, route, prices, policy and expiration at runtime. Exporting a proposal does not deploy it. See [deployment checks](docs/evaluations.md#让评估结果约束远程模型) and run `uv run --locked python scripts/model_release_drill.py` against the local HTTPS fixture.

Self-host with [Compose](docs/self-hosting.md), a [single-platform offline kit](docs/deployment.md#离线交付) or the [two-stage Kubernetes manifests](docs/kubernetes.md). Use the [monitoring guide](docs/monitoring.md) to set up Prometheus scraping and alert rules. The Kubernetes test uses an ephemeral cluster and checks a pending approval across a scale change and two rolling restarts.

See [security boundaries](SECURITY.md), [engineering notes](CONTRIBUTING.md) and [CI](https://github.com/Lance-Gan/agent-blackbox/actions/workflows/verify.yml). No open-source license has been selected.
