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

## 业务系统契约

设置 `BB_CONNECTOR=http`、`BB_CONNECTOR_URL=https://merchant.example/v1` 和 `BB_CONNECTOR_TOKEN`。请求使用 Bearer 认证。服务端固定目标、方法与路径。连接器拒绝重定向，不跟随系统代理。目标应在网络出口白名单内。金额始终使用 CNY 分。

业务、模型和 OIDC 客户端要求服务端支持 `Accept-Encoding: identity`。单次 JSON 或 MCP 事件流读取上限为 256 KiB，按接收的字节计数。读取期间逐块检查 20 秒预算，底层套接字另有超时。分片中文和跨分片 CRLF 在同一预算内解析。重复字段、非法 UTF-8、非有限数字，以及缺少完整帧的事件流会被拒绝。

| 方法 | HTTP 路径 | MCP 工具 | 结果 |
| --- | --- | --- | --- |
| GET | /orders/{order_id} | orders.lookup | 当前订单与支付快照 |
| POST | /refunds | payments.refund | 已结算回执 |
| GET | /refunds/{operation_id} | refunds.receipt | 已结算回执，未查到时 HTTP 404 或 MCP 空对象 |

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

## MCP

如果要把平台作为外部 Agent 可发现的工具服务，请使用 [MCP stdio 接入](mcp.md)。下方描述的是 worker 调用业务工具的方向。

设置 `BB_CONNECTOR=mcp` 和完整 HTTPS MCP 端点。适配器采用 [MCP 2025-11-25 生命周期](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)与 [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)。每次调用协商独立会话，仅使用上表中固定的三个 [工具](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)。读请求参数只传订单 ID 或操作 ID，写请求参数与 HTTP 相同。结果支持 structuredContent 或单段 JSON 文本。此适配器不执行服务器发起的操作，也不动态接受工具清单。

## 模型

设置 `BB_MODEL_URL` 为兼容 Responses 的完整端点、`BB_MODEL_KEY` 和 `BB_MODEL_NAME`。提交时指定 `"model":"remote"`。模型只接收请求与订单快照，返回一个 [严格模式函数调用](https://developers.openai.com/api/docs/guides/function-calling)。平台检查工具、订单 ID、整数分金额是否与最初请求一致。拒绝多次调用或无效返回。记录简短的业务说明，不记录私有推理过程。

迁移 `0006` 后，平台在排队时冻结租户、端点和模型名的摘要。读取订单及请求模型前，worker 检查摘要是否一致。路由变化或旧版未绑定的排队请求会以 `model.changed` 停止。核对目标后可使用新幂等键重新提交。仅轮换密钥不会改变摘要。已生成的提议不会在恢复时再次调用模型。

若开启远程模型，订单 ID、金额及清洗后的原因会发送给模型服务商。上线前评估数据处理条款与脱敏规则。默认沙箱复测只使用本地规划器。模型服务不接收业务连接器凭据，不直接执行写入。

## Webhook

配置 `BB_WEBHOOK_URL` 和至少 32 个字符的独立 `BB_WEBHOOK_SECRET`。每条非沙箱工作流事件与投递任务原子提交。接收方校验原始请求体，拒绝时间戳偏差过大的请求，例如超过五分钟。使用常量时间比较签名，再以投递 ID 持久化去重。仅在接收方已可靠保存后返回 2xx。

```python
import hashlib
import hmac

def verify(headers, body, secret, now):
    stamp = headers["X-Blackbox-Timestamp"]
    delivery = headers["X-Blackbox-Delivery"]
    if abs(now - int(stamp)) > 300:
        return False
    signed = f"{stamp}.{delivery}.".encode() + body
    expected = "v1=" + hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, headers["X-Blackbox-Signature"])
```

失败后指数退避，六次机会耗尽后进入死信。发送进程崩溃、租约到期也会消耗一次机会。管理员用 `GET /v1/deliveries` 查询，用 `POST /v1/deliveries/{id}/retry` 重新入队。修改 URL 不会把积压消息发送到新目标。按事件序号处理乱序投递。
