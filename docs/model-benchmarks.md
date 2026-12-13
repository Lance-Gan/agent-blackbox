# 在同一个历史节点比较工具选择

一笔预留申请查到商品之后，可以先看库存，也可以先问运费。将这一步交给两个版本，给它们相同的候选菜单和已有观察，检查各自下一步会选什么。后续每一题独立使用当时的真实观察。即使某一方选错，也不会改变下一题的输入。

| 验证目标 | 入口 | 实际执行范围 |
| --- | --- | --- |
| 在固定上下文里检查一次选择 | 本页的模型对照 | 两个本地策略，或显式授权的两个远程模型。只做提议，不调用业务工具 |
| 比较完整路径、消耗、故障与接管 | [会话回归](session-experiments.md) | 本地 v1 与 v2 规划，使用历史读取和沙箱回执 |
| 改变一笔交易的策略或状态 | [Simulation Lab](simulation-lab.md) | 隔离分支，无企业写入或模型调用 |
| 比较退款规划与发布条件 | [订单评估](evaluations.md) | 订单专用评估与单独的远程发布设置 |

## 从一笔预留开始

启动[本地演示](../README.zh-CN.md#快速启动)，打开 [Agent 运行时](http://127.0.0.1:8787/#agents)。运行 `fulfillment`，选择有库存的商品，申请 3 件。等到出现「等待独立审批」即可，保持申请未批准。

1. 点击「模型对照」带入本次会话的提议。也可以在 Time Machine 选中一条 `runtime.proposed` 事件，点击「对比这次选择」，只带入这一个决策点。
2. [在编辑器核对预期和禁用项](images/decisions-editor.png)。选择第二题，确认预期是「库存查询」。试着将「运费试算」设为禁用。这样可以检验供应商在得到库存信息前是否提前询价。历史提议只是一份待核对的草稿。
3. 点击「预览 4 个节点」。切换到第二题，[查看共同上下文和函数契约](images/decisions-review.png)。两个版本都只能看到商品目录的结果，此时没有库存数据，也没有正确答案。
4. 选择「开始本地对照」。在「选择不同」中点开[逐题详情](images/decisions-diff.png)，核对原提议和模型分别选了什么。点「回放原提议」能跳回带有序号和哈希的原始事件。
5. 点「复用题目」，将第二题预期改成「运费试算」，保存相同上下文的另一次对照。即使把最低通过率降到 10%，新出现的退步仍会阻止达标。在[历史记录](images/decisions-history.png)或[手机报告](images/decisions-mobile.png)中可复查两次结果。导出包含业务参数，请在授权范围内保管。

[![未额外禁用运费试算时，基线有一题选择顺序不同，候选通过四题](images/decisions-report.png)](images/decisions-report.png)

### 提交前找出缺少的工具

在第 2 题把预期切换成「运费试算」。现在有两道题预期选择运费，没有一道题预期选择库存，覆盖从 4/4 降到 3/4。展开「预期工具覆盖」查看全部工具，点击「可选」跳转到能够选择库存查询的题目。按钮只定位，不代替操作员改标签。如果没有合适的提议，提示「需添加题目」。只比较单个选择时仍然可以执行。

[![第 2 题和第 3 题均预期询价，缺少库存查询，编辑器定位可补测的历史节点](images/decisions-coverage.png)](images/decisions-coverage.png)

- 「预期工具覆盖」按不同工具名统计。标签 `stop`、禁用项和重复的预期都不会补足其他工具。「不同输入」按 `context_hash` 去重。两者都不能替代发布检查。
- `GET /v1/runtime/sessions/{id}/decisions` 返回 `scope`，包含图中所有工具名、附加观察与范围指纹。没有提议时为 `null`。它描述会话起点的授权范围，不包含后续观察值、业务凭据或模型回答。切换 Agent、授权版本、目标、工具图或附加观察可能改变指纹。
- 可以混合不同范围的题目比较规划表现。混合时页面提示分开评审。工具覆盖与范围只帮助选题。发送给模型的题面和离线报告格式不变。服务端独立核验发布资格。
- 提议多于 4 个时，使用下拉框或前后按钮跳转。焦点在节点上时可用左右方向键、Home 和 End。超过 8 个提议的对照需要 0.3.2 及以上的 API、执行器和 SDK。

### 从命令行复现

安装 [Python SDK](api.md)，使用现有会话或运行下方第一条命令创建新的预留。用获得的会话 ID 设置 `SESSION`。

```sh
blackbox --demo session-start examples/runtime/reserve.json --key decision-demo-1 --wait
blackbox --demo session-decisions "$SESSION"
python examples/runtime/decisions.py "$SESSION" > decisions.json
blackbox --demo benchmark-preview decisions.json > reviewed.json
```

[生成脚本](../examples/runtime/decisions.py)只发 GET 请求，最多把 16 次提议当作标签草稿。**历史选择可能有误。** 人工核对或修改每项 `expected`，按需增加 `forbidden`。改过文件后重新预览。检查 `reviewed.json` 中的 `requests`、`route`、`model_requests` 及 `samples`。本地模式的远程请求数为 0。将确认过的 `preview_hash` 赋给 `PLAN_HASH`。

```sh
blackbox --demo benchmark-start decisions.json --preview-hash "$PLAN_HASH" --key compare-1 --wait
blackbox --demo benchmarks
blackbox --demo benchmark "$JOB" --wait
```

默认演示由库存优先的 v2 提交。在四个节点上，v1 预期符合 3 项，v2 符合 4 项。第二题两方均只知道商品目录的返回值，v1 选择运费试算，v2 选择库存查询。最后一题的预留选择只计入评分，不新增审批、回执或账本记录。将第二题预期改成 `delivery.quote`，再次预览，使用新指纹和新请求键，可以看到候选退步。已完成且未通过、已取消或失败的任务使 CLI 返回 3。仅排队成功时没有最终结论。

## 如何读一项对照

每个用例只有 `source`、`event`、`expected` 与可选 `forbidden`。`event` 必须对应同一工作区下该会话的 `runtime.proposed` 事件序号和哈希。每批 1–16 个不同的节点，可以来自不同会话。服务端校验原始配置、当前授权、事件链和历史观察，只使用该提议前已完成的读取。预期可以是当前可执行的工具名或 `stop`。禁用项必须出现在该题候选中，且不能与预期冲突。

- `requests` 展示两个版本共享的请求体，调用时分别添加已声明的 `model` 字段。远程请求仅使用任务目标、目标工具、当前可见菜单及参数、已取得的输出与固定的函数契约。原提议、后续输出、断言、禁用列表与审批内容不会作为评分提示发送。上下文上限 16 KiB。
- `dataset_hash` 标识题目、标签、输入摘要与来源指纹。`preview_hash` 额外绑定部署路由、两个版本、费率、门槛、提交主体和工作区。提交前任一条件发生变更时必须重新预览。重试同一次提交使用原键、原输入和原指纹。
- 每题的基线和候选依次打分。模型错误、选错工具、命中禁用清单或被运行时预算与写入规则拒绝时，该次选择不通过。审核者可复查各节点的候选、耗时和输出。`stop` 只有在标签明确要求停止时才正确。拒绝、无效结构或多提议都不会被当作主动停止。
- `min_pass_bps` 为候选最低通过率，10000 表示全部通过。任一方模型出错、候选违规或出现基线通过但候选失败的节点，均阻止通过。可以额外限制候选单次预测的 `max_p95_ms`、候选总 `max_tokens` 和 `max_cost_microusd`。最后一项以百万分之一美元为单位。未提供完整用量或费率时估算显示为空，相应的门槛检查失败。
- 预测延迟以毫秒记录，向上取整至微秒精度，只测选择器调用，不包括队列等待、审批或工具执行。每个版本最多 16 个样本，按最近上秩计算的 P95 等于最大值。用量由上游报告，金额按部署配置的每百万输入与输出 token 单价估算。费用门槛在比较结束后判定，不能用来限制已发出请求的实际账单。门槛通过不会修改在线路由。

## 显式启用远程版本对照

仅在已获数据处理授权的独立自托管环境启用。默认关闭。按[远程选择器](agent-runtime.md#远程选择器)配置 Responses 兼容的固定 HTTPS 目标、工作区以及执行器密钥。额外配置 `BB_CANDIDATE_MODEL`，与 `BB_MODEL_NAME` 使用两个不同的版本标识，同时设置 `BB_RUNTIME_REMOTE_BENCHMARKS=true`。如有价格门槛，请同时配置 `BB_INPUT_PRICE_PER_MILLION`、`BB_OUTPUT_PRICE_PER_MILLION`、`BB_CANDIDATE_INPUT_PRICE_PER_MILLION`、`BB_CANDIDATE_OUTPUT_PRICE_PER_MILLION`。零费率会被视为单价未知。平台固定请求的模型 ID，无法证明上游别名一直指向同一组权重。

1. 使用未绑定单个 Agent 的管理员身份，确认源 Agent 的授权在原会话创建时已经启用 `allow_remote`，并且之后未变更。跨工作区、沙箱来源、只允许本地规划的来源以及普通操作员的远程请求均拒绝。
2. 将用例集的 `mode` 显式改成 `remote`，在受控环境运行 `blackbox benchmark-preview decisions.json`。该操作不发送模型请求。逐项审核可能包含业务信息的输入。未确认数据处理安排时保留本地模式。
3. 运行 `blackbox benchmark-start decisions.json --key remote-1 --preview-hash "$PLAN_HASH" --allow-remote --wait`。每题两个版本，共最多 32 次模型请求。按 `model_requests` 核对本次调用次数。费用条件在预测完成后判定，若需要阻止超预算请求，须另在模型服务设置硬性上限。操作人授权、路由、费率、输入与工作区暂停状态在请求前及记录结果前复查。
4. 可用 `blackbox benchmark-cancel "$JOB"` 停止后续预测。已开始的请求可能已经产生费用，迟到结果会被丢弃。若执行器在发送边界失联，标记 `benchmark.dispatch_unknown`，不自动重复请求。运营人员需按上游账单或日志核对后自行决定是否用新键重测。

在控制台切换到「远程模型」后，需先[核对题面与授权](images/decisions-remote.png)。关闭确认框会清空勾选，复用历史题目时默认切回本地模式。下图来自[浏览器测试](../web/e2e/decisionFlow.ts)中的独立 OIDC 工作区，两个 Responses 兼容服务身份均由本机回环测试进程提供。候选消耗 560 个 Token，估算 1,280 微美元，超过 1,279 微美元的门槛。这里使用协议样例用量与测试单价，没有真实费用。

[![全部答对但费用门槛未通过](images/decisions-prices.png)](images/decisions-prices.png)

## 让报告约束业务会话

管理员可以从通过的远程报告中生成[发布配置提案](runtime-release.md)。在独立部署中强制核对当前模型版本、价格、授权、工具覆盖率、输入数、有效期和报告证据。仅生成提案不会改变远程业务请求的路由。沙箱和本地对照不用于远程发布。

## 离线核验

在已完成报告的「对照依据」中点击「离线核验」。控制台只提供当前报告和核验命令，不会自动下载整个工作区。报告中的 `report_hash` 同时写在最终审计事件中。未完成、取消、失败及早期没有此字段的记录仍可调查，不能用于离线放行。

[![在受控机器上归档后，离线核对报告](images/decisions-proof.png)](images/decisions-proof.png)

在受控目录保存报告和[租户审计归档](audit.md)。以下示例使用演示部署。自托管团队省略 `--demo`，使用具有审计导出权限的人员身份。归档包含全工作区明文事件，访问范围应比普通报告更严格。`JOB` 使用创建时记录的任务 ID，`DATASET_HASH` 使用独立保管的预览数据集摘要。未达标的报告照常输出，查询命令会返回 3。

```sh
blackbox --demo benchmark "$JOB" > "$JOB-report.json"
blackbox --demo audit-export history.ndjson --checkpoint head.json
```

从独立渠道核对 `head.json`，再进入无网络、无 API 凭证的环境。归档必须完整覆盖最终事件且与可信链头精确匹配。若归档和链头均可由同一人改写，仅凭这两个文件无法证明来源。

```sh
blackbox benchmark-check "$JOB-report.json" history.ndjson \
  --checkpoint head.json --id "$JOB" --dataset-hash "$DATASET_HASH"
```

如有独立审核人，[按约定签署链头](audit.md#4-独立签名与完整归档验签)，改用签名命令。签名方、允许的公钥、工作区、最小序号与可选的 `--revocations` 撤销清单由核验方掌握。

```sh
blackbox benchmark-check-signed "$JOB-report.json" history.ndjson \
  --signature head.json.sig --allowed-signers allowed_signers \
  --signer "$BB_AUDITOR" --tenant "$BB_EXPECTED_TENANT" --min-sequence "$MIN_SEQUENCE" \
  --id "$JOB" --dataset-hash "$DATASET_HASH"
```

- 退出码 0 表示证据有效且达到门槛，3 表示证据有效但未达标，2 表示核验失败。用于流水线时只接受 0。
- Python 可调用 `verify_benchmark(report, history, checkpoint=head, benchmark_id=job, dataset_hash=dataset)` 或 `verify_signed_benchmark`。检查返回结果的 `valid` 和 `passed`。未指定 ID 和数据集时，相同工作区内另一份有效报告也可能被接受。
- [核验器](../sdk/python/src/blackbox_sdk/benchmark.py)按事件顺序还原提议时已知的上下文，核对当时菜单、原提议、同意范围、每次领取或重新接管、发送记录和预测结果。按存档费率重算费用、延迟分位数、退步、违规和验收门槛，最后检查完整报告与终态事件的一致性。报告和每条归档记录上限为 1 MiB，每个来源前缀最多 4,096 条事件。
- [验收测试](../tests/test_benchmark_proof.py)包括重新计算摘要的篡改、过早的链头、签名撤销、浏览器数字格式兼容和后续业务事件。核验不会再次询问模型，也不能独立证明供应商实际运行的权重、Token 数或最终账单。

## 接口

| 操作 | REST | Python | TypeScript |
| --- | --- | --- | --- |
| 历史提议 | `GET /v1/runtime/sessions/{id}/decisions` | `session_decisions` | `sessionDecisions` |
| 输入预览 | `POST /v1/runtime/benchmarks/preview` | `preview_benchmark` | `previewBenchmark` |
| 提交 | `POST /v1/runtime/benchmarks` | `start_benchmark` | `startBenchmark` |
| 列表 | `GET /v1/runtime/benchmarks` | `benchmarks` | `benchmarks` |
| 查看与等待 | `GET /v1/runtime/benchmarks/{id}` | `benchmark`、`wait_benchmark` | `benchmark`、`waitBenchmark` |
| 取消 | `POST /v1/runtime/benchmarks/{id}/cancel` | `cancel_benchmark` | `cancelBenchmark` |

```python
preview = bb.preview_benchmark(spec)
assert preview["model_requests"] == 0
job = bb.start_benchmark(spec, preview_hash=preview["preview_hash"], key="decision-1")
report = bb.wait_benchmark(job["id"])
assert report["status"] == "completed" and report["gate"]["passed"]
```

[独立进程 HTTPS 与 MCP 演练](../scripts/runtime_drill.py)使用本地测试服务验证字段、凭证及实际网络请求数。[故障实验](../scripts/compose_drill.py)终止已取得首个租约的本地执行器，再检查接管和去重。[测试](../tests/test_tool_benchmarks.py)覆盖错误版本、边界切换、撤销、未知费用和丢失的远程回应。
