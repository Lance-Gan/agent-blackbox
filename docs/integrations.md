# 业务系统与模型接入

集成仅在 `BB_MODE=self-hosted` 中启用。用 `BB_INTEGRATION_TENANT` 指定唯一可使用外部连接的租户。其他租户使用本地账本。每个部署目前支持一组外部连接。API 与 worker 必须使用一致的配置。令牌通过部署环境注入，禁止提交到版本库。

## 用本机 HTTPS 服务联调

```sh
uv sync --locked
uv run --locked python scripts/connector_drill.py
```

脚本生成临时 CA 与本机证书，分别启动 API、worker 和独立 HTTPS 商户。Python SDK 使用两个短期身份完成工单与审批。HTTP 与 MCP 分别执行以下校验，所有数据都在临时目录，测试结束后释放。

1. 兼容 Responses 的测试服务把金额改大一分，平台拦截越权提议。
2. 合规提议先等待审批，审批通过后以版本条件写入商户自己的 SQLite 账本。
3. 商户提交事务后主动断开连接。第一次回执查询模拟读延迟，第二次确认结算。核对商户账本与请求次数，确认只发起一次写入。
4. 接收端验证签名，保存后故意让首次通知失败一次，重试使用同一投递 ID。对比接收端事件与平台事件。
5. 基于历史订单快照进行故障复测。对比前后 API 次数，确认没有调用模型、商户或回调地址。

这验证了上述协议和本地实现。测试服务不会调用真实模型、商户或支付网关，实际接入仍须核对商户的条件写入、去重和清算语义。内部 CA 可通过 `BB_OUTBOUND_CA_FILE` 指向只读挂载到 worker 的 PEM 信任包。该包作用于 worker 的全部 HTTPS 客户端，需包含这些服务所需的所有签发链。生产环境不得关闭证书与主机名校验。

### 外部操作派发时突然退出

运行 `make dispatch` 或 `uv run --locked python scripts/dispatch_drill.py`。脚本对 HTTPS REST 与 MCP 分别模拟四种故障与恢复组合，主机需要支持 Unix 进程信号。每组使用不同的临时数据库。第一个 worker 退出后重启 API，两个替代 worker 同时竞争过期租约。验证者使用原身份与幂等键重新提交相同请求，并独立查询商户数据库。

| 故障点 | 退款写请求 | 回执查询 | 最终商户账目 | 平台结果 |
| --- | ---: | ---: | ---: | --- |
| 已提交派发标记，尚未发送请求 | 0 | 6 | ¥0 | 自动与人工核对各三次仍无回执，保留待核对 |
| 派发前退出，商户核查后永久关闭此操作 | 0 | 4 | ¥0 | 三次查不到，第四次查询获得关闭证明并确认为失败 |
| 商户已提交，未回包时 worker 被终止 | 1 | 2 | ¥5,000 | 初次读延迟，恢复后读到完整回执并成功 |
| 商户已提交，但自动核对期间一直读不到回执 | 1 | 4 | ¥5,000 | 三次查询后进入待核对，审批人重新核对时读到回执 |

写请求次数和回执读取次数分别计算。测试退出点只存在于[独立脚本](../scripts/dispatch_drill.py)中，服务端没有开放崩溃开关。未获回执不能证明没有退款。平台无法区分网络中断和商户结算延迟，因此派发标记之后只允许查原回执，不支持用取消、再次派发或手工标记成功来跳过核验。测试观察者能查明第一组没有出款，运行时不会据此猜测真实商户状态。

若持续缺少回执，保留原操作 ID、审批材料、商户流水和请求时间段，联系商户核对。检查连接配置与回执查询权限，修复后使用审批人身份执行 `blackbox reconcile "$RUN_ID"`。在结果确定之前不要生成新的付款操作。只有原业务系统确认已结算且回执字段完全符合预期时，平台才将任务标为成功。

## 业务系统契约

设置 `BB_CONNECTOR=http`、`BB_CONNECTOR_URL=https://merchant.example/v1` 和 `BB_CONNECTOR_TOKEN`。请求使用 Bearer 认证。服务端固定目标、方法与路径。连接器拒绝重定向，不跟随系统代理。目标应在网络出口白名单内。金额始终使用 CNY 分。

业务、模型和 OIDC 客户端要求服务端支持 `Accept-Encoding: identity`。单次 JSON 或 MCP 事件流读取上限为 256 KiB，按接收的字节计数。读取期间逐块检查 20 秒预算，底层套接字另有超时。分片中文和跨分片 CRLF 在同一预算内解析。重复字段、非法 UTF-8、非有限数字，以及缺少完整帧的事件流会被拒绝。

| 方法 | HTTP 路径 | MCP 工具 | 结果 |
| --- | --- | --- | --- |
| GET | /orders/{order_id} | orders.lookup | 当前订单与支付快照 |
| POST | /refunds | payments.refund | 已结算回执 |
| GET | /refunds/{operation_id} | refunds.receipt | 已结算回执或永久拒绝证明，未查到时 HTTP 404 或 MCP 空对象 |

订单快照示例

```json
{"order_id":"ORD-7829","version":1,"currency":"CNY","paid_cents":850000,"refunded_cents":0,"state":"paid"}
```

业务系统必须在同一事务中通过 `expected_version` 与订单当前版本进行条件写入，以 `operation_id` 去重并永久保留可查询回执。HTTP 同时发送 `Idempotency-Key: run_123`、`If-Match: "1"`。处理成功后订单版本加一。同一 ID 和不同参数必须拒绝。所有影响授权的变化都应更新订单版本。外部订单必须显式声明 `currency` 与 `state`，回执必须显式声明 `currency` 与 `status`。系统不支持异步清算或货币转换。

```json
{"order_id":"ORD-7829","operation_id":"run_123","expected_version":1,"amount_cents":500000,"currency":"CNY"}
```

回执示例

```json
{"order_id":"ORD-7829","operation_id":"run_123","version":2,"amount_cents":500000,"currency":"CNY","status":"settled"}
```

平台先持久化派发状态。签发后即使网络断开，也只会查询回执。若在保存派发状态和发出请求之间崩溃，可能没有执行。达到查询重试上限后进入 `needs_reconciliation`。审核人可通过 `POST /v1/runs/{id}/reconcile` 重新查询。目标无法提供这些条件时，请保持只读接入。

### 已确认未结算

商户可能已确定某一操作不能结算，例如版本条件被拒绝，或人工核账后在商户系统永久关闭了原操作 ID。支持这一契约的商户可在 `GET /refunds/{operation_id}` 或 MCP `refunds.receipt` 查询时返回以下结果。此能力可选。

```json
{
  "status": "declined",
  "finality": "permanently_closed",
  "decision_id": "decision_892",
  "reason": "operation_closed",
  "order_id": "ORD-7829",
  "operation_id": "run_123",
  "expected_version": 1,
  "amount_cents": 500000,
  "currency": "CNY"
}
```

- 商户必须核对付款记录，在与原派发幂等约束相同的事务边界内排除已入账记录，永久冻结该操作 ID。迟到的原请求和任何重试均不得产生账目。原因限定为 `version_conflict`、`merchant_rejected` 或 `operation_closed`。此决定由业务系统作出，平台只读查询，审批页面无权代替商户确认。
- 只有明确声明永久终止的查询结果、业务参数逐项相符、无既有成功响应时，任务才能以 `failed` 和 `refund.declined` 结束。账本回执为空，`output.decline` 和审计事件保留依据。`reconcile` 不能重启已结束的操作。
- 单凭写请求的 HTTP 状态码、响应体、超时、空对象、404、重复查不到或非最终状态，均不能认定款项未付。出现不一致时保留 `needs_reconciliation`。证明依赖经 TLS 验证的商户和实际业务承诺，无法独立保证商户履行约定。不能满足上述条件时不要返回此结构。

## MCP

如果要把平台作为外部 Agent 可发现的工具服务，请使用 [MCP stdio 接入](mcp.md)。下方描述的是 worker 调用业务工具的方向。

设置 `BB_CONNECTOR=mcp` 和完整 HTTPS MCP 端点。适配器采用 [MCP 2025-11-25 生命周期](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)与 [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)。每次调用协商独立会话，仅使用上表中固定的三个 [工具](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)。读请求参数只传订单 ID 或操作 ID，写请求参数与 HTTP 相同。结果支持 structuredContent 或单段 JSON 文本。此适配器不执行服务器发起的操作，也不动态接受工具清单。

## 模型

设置 `BB_MODEL_URL` 为兼容 Responses 的完整端点、`BB_MODEL_KEY` 和 `BB_MODEL_NAME`。提交时指定 `"model":"remote"`。模型只接收请求与订单快照，返回一个 [严格模式函数调用](https://developers.openai.com/api/docs/guides/function-calling)。平台检查工具、订单 ID、整数分金额是否与最初请求一致。拒绝多次调用或无效返回。记录简短的业务说明，不记录私有推理过程。

迁移 `0006` 后，平台在排队时冻结租户、端点和模型名的摘要。读取订单及请求模型前，worker 检查摘要是否一致。路由变化或旧版未绑定的排队请求会以 `model.changed` 停止。核对目标后可使用新幂等键重新提交。仅轮换密钥不会改变摘要。已生成的提议不会在恢复时再次调用模型。迁移 `0009` 引入[可选的在线评估约束](evaluations.md#让评估结果约束远程模型)。启用后，业务请求必须匹配经部署者审核的证据和工作区策略。所有远程规划任务在执行写入前也会检查路由是否变化。

若开启远程模型，订单 ID、金额及清洗后的原因会发送给模型服务商。上线前评估数据处理条款与脱敏规则。默认沙箱复测只使用本地规划器。模型服务不接收业务连接器凭据，不直接执行写入。

## Webhook

配置 `BB_WEBHOOK_URL` 和至少 32 个字符的独立 `BB_WEBHOOK_SECRET`。每条非沙箱工作流事件与投递任务原子提交。签名输入为 ASCII 时间戳、英文句点、投递 ID、英文句点和原始 JSON 字节的拼接。使用共享密钥的 UTF-8 字节计算 [HMAC-SHA256](https://www.rfc-editor.org/rfc/rfc2104)，以 `v1=` 加小写十六进制摘要传入 `X-Blackbox-Signature`。另两个头为 `X-Blackbox-Timestamp`（Unix 秒）和 `X-Blackbox-Delivery`。

推荐用 SDK 在**服务端**验证原始请求体。Python 使用 [compare_digest](https://docs.python.org/3/library/hmac.html#hmac.compare_digest)，TypeScript 使用 [Web Crypto 验签](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/verify)。接收端仅从可信配置注入预期租户和共享秘密。SDK 检查时间偏差不超过 300 秒、投递头、签名、事件外层结构和租户。输入限制为 1 MiB。反向代理也需限制请求体大小，拒绝重复签名头。请勿在验证前解析、再序列化或修改原始字节。

```python
import os
from blackbox_sdk import verify_webhook

delivery = verify_webhook(
    request.headers, await request.body(),
    secret=os.environ["BB_WEBHOOK_SECRET"], tenant="team",
)
# 在应用自己的事务中以 (tenant, delivery.delivery_id) 唯一保存 delivery.event。
```

```ts
import { verifyWebhook } from '@agent-blackbox/sdk'

const delivery = await verifyWebhook({
  headers: request.headers,
  body: new Uint8Array(await request.arrayBuffer()),
  secret: process.env.BB_WEBHOOK_SECRET!,
  tenant: 'team',
})
// 按 (tenant, delivery.deliveryId) 唯一保存 delivery.event。
```

验签失败返回 4xx，不处理事件。成功验签不代表首次投递。建议在收件箱上对 `(tenant, delivery_id)` 加唯一约束。确认已可靠入库后返回 2xx，重复的相同事件直接返回 2xx。若同一 ID 的事件内容发生变化，保留历史并报警。业务消费还需要可恢复的事务处理。事件可能乱序，工作区序号包含未投递的管理事件，序号有间隔时可查询审计 API。完整链校验见[离线审计](audit.md)。

### 查找与恢复失败投递

失败后指数退避，六次机会耗尽后进入死信。发送进程崩溃、租约到期也会消耗一次机会。管理员使用 `GET /v1/deliveries?state=dead&limit=50` 读取失败项。列表按事件序号从新到旧排列，下一页传 `before=<本页最后的 sequence>`，不包含游标本身。可以按 `pending`、`sending`、`delivered` 或 `dead` 筛选。投递状态会变化，重新检查时从第一页读取。

```sh
blackbox deliveries --state dead --limit 50
blackbox deliveries --state dead --before 281 --limit 50
blackbox retry-delivery "$DELIVERY_ID"
```

修复接收端后用 `POST /v1/deliveries/{id}/retry` 将死信重新入队，投递 ID 和事件不变。目的地址已变化或已停用时返回 409，应先核实配置。worker 在发送之前再次验证地址摘要。切勿把积压的历史事件直接转发到新目标。

[HTTPS 商户演练](../scripts/merchant_fixture.py)演示接收方如何在本地数据库去重，以及写入后第一次故意返回 503 的恢复路径。
