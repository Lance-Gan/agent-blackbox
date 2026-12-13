# 将模型对照结果用于远程规划的发布检查

适用于使用 `model=remote` 的通用 Agent 会话。部署方可要求 API 和每个执行器使用同一组审核过的报告。范围由工作区、Agent、目标工具与有序的附加观察列表决定。自托管环境默认不开启远程规划，也不自动启用此项检查。

## 先限制，再评估

1. 按[远程模型对照](model-benchmarks.md#显式启用远程版本对照)配置两种明确的模型版本、单价、固定 HTTPS 地址与执行器密钥。不要把模型密钥放入 API 或前端。
2. 在 API 与所有执行器打开 `BB_RUNTIME_RELEASE_REQUIRED=true`，保留 `BB_RUNTIME_RELEASES=[]`。这会拒绝远程业务会话。管理员仍能通过显式同意执行远程对照，可能产生费用。用已授权的本地或 SDK 业务会话采集输入，沙箱来源不能发往模型。
3. 退款与通用工具共用部署的模型配置，各自独立验收。若启用了 `BB_MODEL_RELEASE_REQUIRED=true`，必须同时启用通用发布检查才能开启通用远程规划。若两项都启用而 `BB_MODEL_RELEASE` 为空，退款远程规划仍关闭。通用工具凭据不授权退款。
4. 管理员核对用例标签、禁用选择、预期的每个工具、费用上限和输入范围后提交对照。将候选版本的通过率设为 100%。核对[离线验算结果](model-benchmarks.md#离线核验)和原始事件，按内部流程复核数据与供应商配置。

## 生成配置提案

在「评估实验室 → 模型对照」中打开一份通过的远程报告，选择「发布检查」。可设定最少的不同输入数和报告有效期。不同输入按完整 `context_hash` 去重。有效期以完成事件时间为起点，重新导出不会续期。

[![核对版本、工作范围和报告有效期](images/release-review.png)](images/release-review.png)

- 系统只接受完整的远程报告。重算判分，核对完成事件、报告摘要、数据集、当前授权、目标、读取网关和候选价格。旧报告缺少 `report_hash` 时需要重新评估。
- 候选必须全部答对，用量和费用可核算。即使放宽了评估通过率，发布检查仍要求满分。通过的预期选择必须覆盖图中所有工具，包括写入目标。从 0.3.2 起，单份报告可包含 16 个决策点，能覆盖最大允许的工具图。用[预期工具覆盖](model-benchmarks.md#提交前找出缺少的工具)检查标签缺口。图有 16 个工具时，每个工具均需对应一道不同的正确提议，没有多余题位重复测试。
- 允许同范围内业务参数、订单和会话目标文本不同。发布检查无法保证新输入的模型表现，也不取代每轮参数校验、预算检查、独立审批和业务版本复核。

[![生成只包含摘要和审核条件的配置片段](images/release-proposal.png)](images/release-proposal.png)

也可使用具备管理员身份的客户端。以下命令里的 `JOB` 指报告 ID。CLI 输出单个对象，控制台下载的是包含一个对象的数组。

```sh
umask 077
blackbox --compact benchmark-release-pin "$JOB" --min-cases 4 --max-age-seconds 86400 > reviewed-pin.json
blackbox runtime-releases
```

| 使用方式 | 生成提案 | 读取状态 |
| --- | --- | --- |
| HTTP | `POST /v1/runtime/benchmarks/{id}/release-pin`，正文可用 `{"min_cases":4,"max_age_seconds":86400}` | `GET /v1/runtime/releases` |
| Python | `bb.benchmark_release_pin(job, min_cases=4, max_age_seconds=86400)` | `bb.runtime_releases()` |
| TypeScript | `await bb.benchmarkReleasePin(id, {minCases:4, maxAgeSeconds:86400})` | `await bb.runtimeReleases()` |

生成提案没有启用效果，不执行模型或工具。API 默认要求至少 1 个不同输入、有效期 7 天。允许 1–16 个不同输入、60 秒至 90 天。服务不向单 Agent 身份提供全工作区发布清单。

## 部署与复核

1. 在独立权限域审核提案和原始报告。配置文件及评估数据都在同一个信任域时，校验只能说明内部一致。需要第三方证明时请[独立签名和验签](audit.md#4-独立签名与完整归档验签)。通用发布凭据没有签名私钥，也不能作为登录令牌。
2. 在变更窗口停止接收新任务并处理在途审批。保留原部署配置用于回退。将候选 ID 及两项候选价格分别设置为 `BB_MODEL_NAME`、`BB_INPUT_PRICE_PER_MILLION`、`BB_OUTPUT_PRICE_PER_MILLION`。保持同一个模型地址。已结束评估时可关闭 `BB_RUNTIME_REMOTE_BENCHMARKS` 并清除候选名称。
3. 将审核过的对象合并进 `BB_RUNTIME_RELEASES` 的 JSON 数组。最多 32 项，每个范围只允许一份。所有项都要匹配当前使用的模型。单独改动凭据中的时间、范围或哈希会导致核对失败。保留 `BB_RUNTIME_RELEASE_REQUIRED=true`。同步更新 API 和全部执行器，密钥可独立轮换。
4. 运行 `blackbox runtime-releases` 或打开「模型对照」核对各范围。`approved` 表示清单中每项证据均有效，清单外的范围仍将被拒绝。强制检查开启后，缺少凭据为 `pending`，部分有效为 `partial`，全部失效为 `blocked`，这三种情况 CLI 返回 3。`open` 表示此项检查未强制执行，`unconfigured` 表示没有可用模型。工作区暂停和个人权限另行生效。
5. 在预检、提交、每轮模型请求和工具调用、审批、写入前重检当前条件。版本、价格、工具清单、授权或凭据变化可能使在途任务停止。原生写入事务内再次验证，失败时连同回执回滚。已提交的写入仍需读取回执，不能因凭据过期而放弃核对或重发变更。

## 可复验的边界

[本机 TLS 演练](../scripts/runtime_drill.py)在同一临时数据库上启动三次服务。先对比两个协议测试版本，再验证缺凭据时 0 个外部请求，最后部署通过检查的候选。此时 CRM 与 MCP 各读取一次，模型协议服务选择两次，独立的退款检查仍阻止远程退款规划。演练没有连接付费模型。可执行 `uv run --locked python scripts/runtime_drill.py`。

[16 步工具图测试](../tests/test_full_graph_review.py)在独立 HTTP 协议夹具上串联 16 个带类型的读取，比较两个模型的 32 次预测，确认评分期间无业务读取，导出重算后提交候选配置。首次在新配置下运行时仍逐步读取和核对。第 17 步、未授权的远程请求、预览后删减题目、超过 16 个不同输入的条件均被拒绝。

[数据库测试](../tests/test_runtime_release.py)覆盖配置篡改、过期、重建原始工具范围、隔离、回滚和提交后核验。[浏览器验收](../web/e2e/decisionFlow.ts)对照 1,279 与 1,280 微美元的费用门槛，随后检查导出、焦点返回以及当前部署不变。
