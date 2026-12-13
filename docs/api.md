# REST 接入手册

通用 Agent 会话、工具清单、外部控制器、权限及 HTTPS 接入见 [Agent Runtime](agent-runtime.md)。

服务运行后可下载 [OpenAPI JSON](http://127.0.0.1:8787/openapi.json)。本地运行 `make openapi` 或 `uv run --locked python scripts/export_openapi.py` 也会生成 `dist/openapi.json`。GitHub Actions 的 `blackbox-sdk-<commit>` 构建产物包含同一文件、两个 SDK 安装包和 SHA-256 清单。

请求体使用 UTF-8 JSON 对象，最大 64 KiB。重复字段、不可表示的字符、非有限数字或超过 64 层的嵌套会返回 422。重复的身份、来源、内容类型或幂等键请求头会返回 400。

## 1. 确认身份

`GET /auth/config` 返回演示模式与 SSO 开关。自托管请求使用 `Authorization: Bearer <token>`，浏览器会话依赖 HttpOnly Cookie。使用 Cookie 或演示身份进行写入时需带 `X-Blackbox-Client: console`，浏览器的 Origin 必须与部署地址一致。不要在 URL、浏览器持久化存储或日志中保存令牌。

`GET /v1/me` 返回工作区、角色、绑定的 Agent、执行目标与可用远程模型。租户来自已认证身份。建议为每个服务签发单独的、限时且绑定 Agent 的操作员令牌。独立审批人使用独立身份。

管理员可以先用 `POST /v1/policy/preview` 比较候选策略对实际样本与 Agent 授权的影响，再将 `proposed_hash` 作为 `PUT /v1/policy` 的 `expected_hash` 发布。详见[策略影响预览](policy-preview.md)。

`GET /v1/refund-budget` 提供工作区和 Agent 的已核验金额、预占和可用预算，单位为人民币分。管理员通过 `PUT /v1/policy` 更改 `refund_budget`。启用后须保留该字段，停用时传 `null`，详见[滚动 24 小时预算](refund-budgets.md)。

已完成的对照评估可调用 `POST /v1/evaluations/{id}/gate` 进行[发布检查](evaluations.md#在-ci-中设置发布条件)，只读原有证据，无需幂等键。管理员可调用 `POST /v1/evaluations/{id}/release-pin` 导出候选远程模型的[部署证据](evaluations.md#让评估结果约束远程模型)，请求体可为 `{}`。该操作不更改部署。`GET /v1/model-release` 返回本工作区的可用性、检查原因、有效时间和已配置的证据。两个接口均禁止绑定 Agent 的令牌。

### 新建本地演示样例

仅演示租户的管理员可以调用 `POST /v1/demo/start`。首次进入英文总览时带 `?sample_language=en`，会为这笔新样例生成英文理由。传 `zh-CN` 或省略参数时保留旧版中文理由。重试需带相同幂等键与原始语言，修改同一键对应的理由返回 409。切换语言本身不会发起新任务。自托管业务使用以下正式接口。

## 2. 发起任务

以下命令使用默认回环演示服务，不涉及实际资金。它在 `ORD-7829` 上申请退还 ¥5,000。金额单位为人民币分，时间字段为 UTC Unix 毫秒。使用同一命令重试会取回已有任务。

```sh
base=http://127.0.0.1:8787
curl --fail-with-body -sS "$base/v1/runs" \
  -H 'X-Blackbox-Client: console' \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: support-case-42:refund' \
  -d '{"intent":{"order_id":"ORD-7829","amount_cents":500000,"tool":"payments.refund","agent":"refund-assistant","reason":"退货已签收，申请原路退款"}}'
```

响应中保存 `id`。按工作区、提交主体和幂等键去重。首次受理返回 201，重复且内容一致返回 200，键相同但请求不同返回 409。评估任务初次受理返回 202。幂等键只在同一提交人内生效。退款请求可在 `intent` 同级传入 `refund_reference`，换人处理时调用 `POST /v1/refunds/resolve` 查回原任务。详见[跨提交人的退款去重](refund-references.md)。服务不允许传入工具地址或指定租户。

- `GET /v1/runs/{id}` 查询任务，`GET /v1/runs?limit=50&offset=0` 分页列出近期运行。
- `GET /v1/operations?window=24h` 提供工作区业务运行洞察。仅限人员身份，可选 `1h`、`24h`、`7d`。按提交时间分为 24 段，返回各段任务当前状态，排除沙箱。`mean_completion_ms` 取已成功任务从提交到核验的平均耗时，包含排队和人工等待，无完成记录时为 `null`。按数量列出前 12 个 Agent。`open_count` 统计所有时间范围内待核对、待审批、重试中的任务，`attention` 按此优先级及到期时间列出前 12 项。业务数据可能在下钻期间发生状态变更。
- 调用 `client.operations("1h")` 可从 Python 和 TypeScript SDK 获取相同数据。把某一段的 `start` 和 `end` 作为 `created_from` 和 `created_before` 传给 `search_runs` 或 `searchRuns`，设置 `sandbox=false`，可查询对应任务。两个时间边界均为 Unix 毫秒，包含起点，不包含终点。
- `POST /v1/runs/search` 在可见历史中检索。示例请求 `{"q":"ORD-7829","sandbox":false,"tool":"payments.refund","status":"succeeded","limit":25}`。所有字段可省略，单页最多 200 条。`q` 在运行 ID、订单号、Agent、工具、提交人和已脱敏的原因中做字面匹配，最长 128 个字符。`%` 和 `_` 没有通配符含义。客户端把搜索词放进 JSON，避免写入 URL。代理和网关应关闭请求正文日志。
- 服务按 `created_at` 和 `id` 降序返回 `items`。把 `next_cursor` 对象原样放进下一次请求的 `before`，保留原筛选条件，直到游标为 `null`。追加较新的任务不会推移已经读过的页面。状态和权限按查询时刻判断，跨页读取不提供一致性快照。模糊查询可能扫描当前租户的历史，超大数据集应结合时间分区和独立容量测试。
- `GET /v1/events?run_id={id}&after=0&limit=200` 按工作区序号升序读取。记录消费成功的最后一个 `sequence`，下一页传入 `after`。单任务流的序号可以不连续。`through` 可指定包含在内的上限。查看旧事件时使用 `descending=true`，下一页将 `through` 设为本页最小序号减一。`q` 搜索事件类型、主体、运行 ID、哈希或精确序号，`kind` 可重复指定事件类型。提供两者时满足任一条件即匹配，始终受已有工作区和 Agent 范围约束。
- `GET /v1/events/stream` 返回 SSE。使用 `Last-Event-ID` 或 `after` 续传。客户端以租户和序号去重。收到 `revoked` 或 401 时重新认证。代理应关闭流式响应缓冲。控制台使用 `?mode=cursor` 合并多次更新，仅收到最新的 `id` 和 `event: cursor`，正文为 `{}`。仅用户身份能订阅此模式，绑定 Agent 的令牌仍可读其授权范围内的默认 `audit` 流。完整归档应使用事件分页或默认流。
- 通过项目入口启动的 API 在正常停机时会主动关闭 SSE。控制台显示「正在重连」，恢复后从最后的游标继续并刷新当前视图。Python 和 TypeScript SDK 的流正常结束后由调用方使用最后已处理的序号重新订阅。网络异常可能造成连接突然中断，使用相同的续传方式即可。参见[进程重启实验](../scripts/stream_drill.py)。
- `POST /v1/runs/{id}/cancel` 仅在跨越写入边界之前有效。绑定 Agent 的令牌无法查看、取消或复测其他提交人的任务，请求此类运行时返回 404。

### 机器身份的执行轨迹

用绑定 Agent 的凭据读取事件列表或 SSE 时，服务按工作区、提交人和 Agent 一起限定任务。每条返回记录都带 `"projection":"agent"`。机器可以查看自身任务输入、提议、判定、模拟、结果和错误。工作区规则与总预算、其他身份名称、审核意见和部署参数被省略。其他操作人员统一显示为 `user`，按主体搜索只会匹配可见的名称。序号仍属于原工作区，允许有间隔。

`hash` 与 `previous_hash` 是原始审计记录的定位信息，机器收到的字段不足以重新计算原始哈希。需要离线验算时使用有权限的用户身份执行[完整导出](audit.md)。此变更同样适用于读取旧事件，已有业务历史未被改写。

### 把运行整理成回归用例

`POST /v1/evaluation-suite/from-run` 接收 `run_id`、`title`、`reason`、`expected` 和可选的测试 `agent`。返回新用例草稿，不落库。需要有快照的运行及操作员或管理员用户身份。标注人需要独立给出预期判定。详见[版本化测试集](evaluations.md#从历史任务建立回归集)。

## 3. 处理审批和结果

| 状态 | 调用方动作 |
| --- | --- |
| `queued`、`running`、`retrying` | 使用事件流或轮询等待 |
| `awaiting_approval` | 读取 `approval_id`，将操作交给独立审批人 |
| `needs_reconciliation` | 外部写入结果不确定。保留原操作 ID，人工向商户核对，禁止新建一笔替代退款 |
| `succeeded` | 查询任务读取 `output`。退款任务同时核对 `output.verified`、`output.sandbox` 和 `receipt.operation_id` |
| `rejected`、`blocked`、`cancelled`、`failed`、`expired` | 阅读 `error` 和事件，处理原因后决定是否提出新的意图 |

商户提供[永久拒绝证明](integrations.md#已确认未结算)时，结果为 `failed`、`error=refund.declined`、`receipt=null`、`output.settled=false`。具体依据在 `output.decline` 和 `run.failed` 事件中。普通 404、暂时拒绝、请求超时与相互矛盾的回执均不足以确认未结算。

审批人先通过 `GET /v1/approvals/{approval_id}` 获取证据，核对提交主体、订单、支付版本、金额、策略和模拟后的余额。把该次核对过的 `fingerprint` 原样随决定提交至 `POST /v1/approvals/{approval_id}/decision`。请求体格式如下。

```json
{"decision":"approve","fingerprint":"<已核对的 64 位 SHA-256 十六进制值>","comment":"已核对原支付和退货记录"}
```

拒绝时用 `reject`。审批通过后仍需等待网关重检和结果核验。快照或策略变化可能产生新的审批。已要求人工核对的任务在连续放宽策略后仍需审核。审批材料与历史证据不一致会停止批准或执行，详见[一致性决策](adr/002-approval-integrity.md)。已派发而结果不明的请求仅允许审核人通过 `POST /v1/runs/{id}/reconcile` 再次查询回执，不能借此重发写操作。

## 4. 隔离复测与审计

`POST /v1/runs/{id}/replay` 需要新幂等键和 JSON 请求体。原任务必须已有订单快照。传入 `{"fault":"timeout_once"}` 可注入一次超时。新任务使用历史输入、当时快照、当前策略与本地规划器，不调用企业接口。沙箱回执仅代表模拟结果。

### 按历史事件选取订单

`/replay` 和 `POST /v1/evaluation-suite/from-run` 都接受可选的 `snapshot_event`。省略时使用任务最近一次记录的订单。控制台在时间回放中选取当前时点及以前的最后一条有效观察，尚未读取订单时禁用两个操作。

1. 用 `GET /v1/events?run_id=RUN_ID` 读取事件。保留 `order.read`、`evidence.changed` 或带 `data.snapshot` 的 `policy.blocked`。
2. 仅将选中事件的 `sequence` 和 `hash` 传到 `snapshot_event`。例如在 Python 中组装 `{"fault": "timeout_once", "snapshot_event": {k: event[k] for k in ("sequence", "hash")}}`。以机器身份获取的投影也可直接使用返回的哈希。
3. 服务端核对工作区、来源任务、运行时事件类型、原始输入和两个事件的内容摘要，从事件中提取订单。无关事件或错误摘要返回 `409 snapshot_event_invalid`。请求不接受客户端提供的订单内容。该检查不替代全链校验。
4. 相同复测键与相同引用会返回已有分支。相同键更改引用会返回 `409 key_conflict`。分支的 `run.queued.data.snapshot_event` 保存这次选择。制作用例时会重置订单号和版本，不复制来源引用。

复测从观察阶段重新运行，不继承历史审批，也不会回滚账本。即使后续审批或退款改变了业务订单，指定旧事件仍可检验当时的余额。

`GET /v1/audit/verify` 以调用时捕获的工作区链头验证序号、前序哈希和逐条事件哈希。外部保存锚点时记录租户、`checked`、`hash` 与获取时间。请通过单独权限域保管。详见[离线校验与外部摘要](audit.md)。

若需确认某条事件属于本次校验的历史，同时传入 `sequence` 和 `event_hash`。仅当全链有效且事件匹配时才返回 `matched_event: {sequence, hash}`。缺少其中之一、重复或格式错误会返回 422。全链有效但事件不存在或哈希不符时返回 `409 audit.event_mismatch`。全链损坏时读取 `valid=false` 和 `first_invalid`，不能将 HTTP 200 视为校验通过。该接口要求未绑定 Agent 的工作区身份。

## 异常与重试

错误体提供 `code`、`message` 和 `request_id`。字段校验错误通常会附带字段位置和问题类型。响应还带 `X-Request-Id`，用于故障定位。请求体限制为 64 KiB。

| HTTP | 处理方式 |
| --- | --- |
| 401 / 403 | 更新身份，检查角色、Agent 绑定与来源 |
| 404 | 检查资源 ID、工作区和能力开关 |
| 409 | 重新读取状态和证据，检查幂等键或策略版本 |
| 413 / 422 | 修正请求大小和字段类型 |
| 429 | 减少并发并稍后重试 |
| 超时或 5xx | 查询原任务，必要时用同一身份、同一幂等键和完全相同的请求重试提交。审批请求先读取当前审批状态 |

另见 [Python SDK 和 CLI](../sdk/python/README.md)、[TypeScript SDK](../sdk/typescript/README.md)、[模型与业务系统](integrations.md) 和 [评估说明](evaluations.md)。
