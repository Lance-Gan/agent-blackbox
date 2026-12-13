# Agent Blackbox Python SDK & CLI

[Quick start](../../README.md) · [Python controller](../../examples/runtime/controller.py) · [Offline verification](../../docs/replay-verification.md)

Install from the repository root with `python -m pip install ./sdk/python` using Python 3.10 or later. Use `blackbox --help` for commands. In demo mode you can follow the refund and approval example in the quick start. For self-hosting, supply `BB_URL` and a scoped `BB_TOKEN` through your trusted environment.

Preview a tool session with `plan = client.preview_session(spec)`. After reviewing the graph and budget, use `client.start_session(spec, key="task-1", preview_hash=plan["fingerprint"])`. A retry must use the same principal, body and key.

```sh
blackbox replay-check examples/replay/lease.json docs/demo/runtime/history.ndjson --checkpoint docs/demo/runtime/head.json
```

The command checks an exported event index against an exact archive head. The sample reports 168 events checked, 2 in the selected interval and 1 recovery. Use `verify_replay` or `verify_signed_replay` for Python integration. For independent verification, supply a trusted external checkpoint or signer policy, plus the intended endpoint hashes.

## 中文使用说明

可用 `blackbox replay-check` 或 `blackbox replay-check-signed` 核验[时间机导出的区间索引](../../docs/audit.md#核验回放区间)。配合 `--id`、`--start-hash` 和 `--end-hash`，按事先确认的任务和端点核对。

[通用 Agent 会话](../../docs/agent-runtime.md)支持 `runtime_catalog`、`start_session`、`wait_session`、`propose` 和 `review_session`。参见[逐轮控制示例](../../examples/runtime/controller.py)。

用 `plan = bb.preview_session(spec)` [预检](../../docs/agent-runtime.md#启动前预检)，确认工具、预算与数据外发范围后使用 `bb.start_session(spec, key="task-1", preview_hash=plan["fingerprint"])` 锁定执行计划。CLI 对应 `session-preview spec.json` 和 `session-start spec.json --key task-1 --preview-hash "$PLAN_HASH"`。

[会话洞察](../../docs/monitoring.md#从会话图表进入单次运行)支持 `session_operations("1h", sandbox=False)`。使用 `search_sessions(created_from=stats["start"], created_before=stats["end"], sandbox=False)` 读取同一批会话。可选 `agent`、`target`、`model`、`source`、`status` 与 `before` 游标过滤。CLI 使用 `session-operations` 与 `session-search`。文本来自 `--query-stdin` 时请通过受控输入传入。

[外部变更](../../docs/record-changes.md)处于 `needs_reconciliation` 时，操作员可用 `bb.reconcile_session(session_id)` 或 `blackbox session-reconcile "$SESSION_ID"` 重新读取原回执，不会再次派发变更。

[通用模型发布检查](../../docs/runtime-release.md)使用 `client.runtime_releases()` 或 `blackbox runtime-releases`。管理员可用 `client.benchmark_release_pin(job, min_cases=4, max_age_seconds=86400)` 或 `blackbox benchmark-release-pin "$JOB" --min-cases 4 --max-age-seconds 86400` 导出提案。生成提案不会改变模型版本。

从 0.3.2 开始，一份模型对照可包含 1–16 个不同的历史提议。`session_decisions` 的 `scope` 提供[工具覆盖提示](../../docs/model-benchmarks.md#提交前找出缺少的工具)，没有提议时为 `None`。先核对 `plan["model_requests"]`，管理员确认后才可能产生远程请求，最多 32 次。会话回归仍为 1–8 个场景。

[固定输入模型对照](../../docs/model-benchmarks.md)使用 `session_decisions`、`preview_benchmark` 和 `start_benchmark(spec, preview_hash=plan["preview_hash"], key="compare-1")`。用 `wait_benchmark` 等待最终判分。远程预测还要求管理员明确设置 `allow_remote=True`。已完成的报告可用 `verify_benchmark` 或 `verify_signed_benchmark` 在本地重算。CLI 的 `benchmark-check` 与 `benchmark-check-signed` 支持独立链头或签名，参见[模型对照离线核验](../../docs/model-benchmarks.md#离线核验)。

[会话回归评估](../../docs/session-experiments.md)可用 `start_experiment` 成对提交、`wait_experiment` 读取最终判分、`cancel_experiment` 停止未完成的分支。CLI 使用 `experiment-start trial.json --key trial-1 --wait`，门槛未通过时退出码为 3。

Python 3.10+，核心 SDK 与 CLI 在运行时只依赖标准库。可选 [MCP stdio 入口](../../docs/mcp.md)使用官方 MCP SDK。从仓库根目录运行 `python -m pip install ./sdk/python`。也可用 `uv pip install ./sdk/python`。

```python
from blackbox_sdk import Blackbox

client = Blackbox("http://127.0.0.1:8787", demo=True)
run = client.refund("ORD-7829", 500_000, key="ticket-42:refund", refund_reference="RET-42")
result = client.wait(run["id"])
print(result["status"], result["approval_id"])
```

`wait` 在待审批、待核对与终态返回。高额退款要由独立审核人在控制台或使用审核人凭据批准。自托管传入 `token=os.environ["BB_TOKEN"]`，省略 `demo`。外部域名使用 HTTPS。不要为同一笔业务重试生成新键。交接后用 `client.resolve_refund("RET-42")` 按[工作区退款业务号](../../docs/refund-references.md)查询。

```sh
blackbox --demo whoami
blackbox --demo lookup ORD-7829 --key ticket-42:read --wait
blackbox --demo refund ORD-7829 --amount-cents 500000 --key ticket-42:refund --reference RET-42 --wait
blackbox --demo resolve-refund RET-42
blackbox --demo search ORD-7829 --no-sandbox --limit 10
blackbox --demo approvals
blackbox --demo evidence "$APPROVAL_ID"
blackbox --demo approve "$APPROVAL_ID" --fingerprint "$REVIEWED_SHA256" --comment "已核对"
blackbox --demo wait "$RUN_ID"
blackbox --demo trace "$RUN_ID"
blackbox --demo replay "$RUN_ID" --key ticket-42:retry --fault timeout_once --wait
blackbox --demo evaluate --key exp-42 --wait
blackbox --demo evaluate --key build-43 --gate --min-cases 16 --max-regressions 0
blackbox --demo gate "$EVALUATION_ID" --min-success-rate 0.95
blackbox --demo suite
blackbox --demo verify
blackbox --demo audit-export history.ndjson --checkpoint head.json
blackbox audit-check history.ndjson --checkpoint head.json
```

用 `client.verify_audit(event=event)` 或 `blackbox --demo verify --sequence "$SEQ" --event-hash "$HASH"` 复核一条事件和整个工作区的链。检查 `valid`，并保留 `matched_event` 与链头。旧服务若未确认此事件，SDK 会报 `audit.event_unverified`。详见[核对原始记录](../../docs/audit.md#从一个时间点核对原始记录)。

会话评估结束后，可以分别使用 `verify_experiment` 和 `verify_signed_experiment` 重算门槛。离线 CLI 支持 `experiment-check report.json history.ndjson --checkpoint head.json` 和 `experiment-check-signed`。两者都要求精确匹配归档的可信链头。退出码 0 表示达标，3 表示证据有效但未达标，2 表示核验失败。发布检查应传入独立记录的 `--id` 与 `--dataset-hash`。详见[离线核验](../../docs/session-experiments.md#离线核验)。

需要验证独立审核人签过名的归档时，使用 `blackbox audit-check-signed` 或 `verify_signed_export`。该模式需要本机安装支持 `-Y verify` 的 OpenSSH。审核人私钥不交给 SDK。参见[信任文件、签署和撤销流程](../../docs/audit.md#4-独立签名与完整归档验签)。

## 预览授权变化

```python
draft = client.policy()
draft["policy"]["auto_limit_cents"] = 500_000
report = client.preview_policy(**draft, limit=50)
print(report["changes"], report["newly_automatic"], report["unknown"])
```

只有管理员可预览和发布。核对后使用 `client.update_policy(**draft, expected_hash=report["proposed_hash"])`。命令行 `blackbox policy-preview proposal.json --no-relaxations` 可检查权限放宽，详见[预览语义](../../docs/policy-preview.md)。

## 选择历史订单

从 `trace` 输出中读取 `order.read`、`evidence.changed` 或带 `data.snapshot` 的 `policy.blocked` 的 `sequence`。在 `replay` 和 `case-from-run` 命令中传入 `--sequence "$SEQUENCE"` 可选择该时点的订单。未指定时使用最近一次观察。两种调用均由服务端读取审计事件，客户端不会上传订单快照。

```python
first = next(e for e in client.history(run["id"]) if e["kind"] == "order.read")
fork = client.replay(run["id"], key="ticket-42:first", snapshot_event=first)
print(client.wait(fork["id"])["snapshot"])
```

`client.case_from_run` 同样支持 `snapshot_event=first`。变更引用时使用新的复测键。

## 复用已审核的回归用例

从有订单快照的运行生成单条用例数组。先检查金额、状态和说明是否适合共享。批准的历史操作不代表正确的测试标签。

```sh
blackbox --demo case-from-run "$RUN_ID" --title "超限应审批" --reason "已核对退货，申请原路退款" --expected approval > cases.json
blackbox --demo suite-create --cases cases.json --name "退货审批" --key regression-1
blackbox --demo suites
blackbox --demo suite "$SUITE_ID" --revision 1 --ref > reviewed.json
blackbox --demo evaluate --key run-v1 --suite-ref reviewed.json --wait
```

修改数组后用 `blackbox --demo suite-revise "$SUITE_ID" --cases cases.json --parent 1 --key regression-2` 追加版本。`blackbox --demo suites "$SUITE_ID"` 列出历史。保留 `reviewed.json` 可以始终复跑 v1。

```python
case = client.case_from_run(run["id"], title="高额退货", reason="请原路退款", expected="approval")
saved = client.create_suite("售后回归", [case], key="save-1")
job = client.evaluate(key="compare-1", suite_ref=saved["ref"])
print(job["dataset"]["suite_ref"])
```

`client.saved_suite(id, revision=1)` 读取指定版本，`client.revise_suite(id, cases, parent=1, key="update-2")` 追加完整数组。`client.suites()` 列出最近的测试集，传入 ID 时列出该测试集的历史。详见[版本与摘要](../../docs/evaluations.md#保存和复用版本)。

## 查询与导出

`client.search_runs("ORD-7829", sandbox=False, limit=10)` 返回 `items` 和 `next_cursor`。继续翻页时保留筛选条件并传入 `before=page["next_cursor"]`。游标为空时停止。CLI 支持 `--before` 传游标 JSON，`blackbox search -` 从标准输入读取一行，方便避免把敏感订单号写到命令行历史中。

绑定 Agent 的凭据只返回[受限执行轨迹](../../docs/api.md#机器身份的执行轨迹)。带 `projection="agent"` 的记录省略工作区规则、预算和审批人信息。哈希仍指向完整审计原件。

`client.history(run_id)` 捕获开始时可见的最后序号，然后按时间顺序逐页返回事件。`blackbox trace` 输出相同范围的 JSON 数组。对长期运行的大型工作区，建议使用 `client.history()` 迭代器或离线归档命令以避免在内存中累积完整历史。

使用 `blackbox refund-budget` 或 `client.refund_budget()` 查看[跨订单用量](../../docs/refund-budgets.md)。金额单位为人民币分。已启用预算的工作区更新策略时需要保留 `refund_budget`。

CLI 通过 `BB_URL`、`BB_TOKEN` 读取连接和凭据。显式 `--demo` 忽略环境中的令牌。常规输出为 JSON，`trace --follow --after 123` 输出 JSON Lines。`audit-check` 无需服务连接或令牌，详见[离线审计](../../docs/audit.md)。退出码 1 表示 API 失败，2 表示参数、传输读取或等待错误，3 表示工作流被拦截、失败、待核对、哈希校验或[发布检查](../../docs/evaluations.md#在-ci-中设置发布条件)未通过。Python 可通过 `client.gate(evaluation_id, {"max_regressions": 0})["passed"]` 判断结果。

[在线模型验证](../../docs/evaluations.md#让评估结果约束远程模型)使用 `client.model_release()` 或 `blackbox model-release`。启用强制检查且不允许调用时 CLI 退出码为 3。管理员使用 `client.release_pin(evaluation_id, {"max_age_seconds": 86400})` 或 `blackbox --compact release-pin "$EVALUATION_ID" --max-age-seconds 86400` 导出配置提案。部署前请单独审核，导出不会改变线上模型。

## Webhook

在服务端调用 `verify_webhook(headers, raw_body, secret=..., tenant="team")` 获取验签后的投递。捕获 `WebhookError` 并拒绝处理失败的请求，成功时仍需按 `delivery_id` 持久化去重。管理员可调用 `client.deliveries(state="dead", limit=50)` 与 `client.retry_delivery(delivery_id)`。详见[接收与重试](../../docs/integrations.md#webhook)。
