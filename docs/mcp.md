# 从 MCP 客户端接入 Agent Blackbox

本页用于 Agent 宿主连接平台。执行器调用外部 MCP 工具时，可使用[通用会话的结构化读取](agent-runtime.md#在同一张图上混用-https-和-mcp)或[专用商户连接器](integrations.md#mcp)。两个方向可以独立使用。桥接程序使用[官方 Python SDK](https://py.sdk.modelcontextprotocol.io/servers/) 与 [stdio 传输](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#stdio)。宿主启动本地子进程。桥接进程仅调用指定平台的 REST API，不持有业务连接器密钥，也不直接连接数据库。

## 安装和授权

从项目根目录安装可选组件。推荐使用独立虚拟环境。

```sh
python -m venv .venv-bridge
.venv-bridge/bin/python -m pip install './sdk/python[mcp]'
.venv-bridge/bin/blackbox-mcp --help
```

1. 创建[自托管工作区](deployment.md#自托管)，在「安全策略」配置独立的 Agent。只读接入请同时关闭该 Agent 的退款权限。
2. 在「接入设置」创建操作员令牌，绑定上述 Agent。一个服务使用一个独立主体。匿名演示、未绑定令牌、管理员、审批人和观察员均不能启动桥接。
3. 在宿主的机密配置中给子进程注入 `BB_URL` 和 `BB_TOKEN`。仅允许回环 HTTP 或不带路径的 HTTPS 地址。不要把令牌填入提示、工具参数、命令行或提交到版本库。
4. 将实际可执行文件的绝对路径登记到宿主。以下为常见配置结构，按所用宿主调整。若宿主不继承环境变量，使用该宿主的凭据存储或由凭据管理器启动子进程。

```json
{
  "mcpServers": {
    "blackbox": {
      "command": "/absolute/path/to/.venv-bridge/bin/blackbox-mcp",
      "args": []
    }
  }
}
```

默认只注册前两个工具。需要发起真实退款时由部署人员单独设置 `BB_MCP_ALLOW_REFUNDS=1`，重启桥接进程。它只控制桥接提供的工具，持有令牌的程序也可直接调用 API。因此必须在平台侧设置 Agent 授权并隔离宿主密钥。订单级的累计自动额度可以设为零以要求每次人工审批。

## 工具契约

| 工具 | 输入示例 | 行为 |
| --- | --- | --- |
| `blackbox_lookup_order` | `{"order_id":"ORD-7829","case_id":"ticket-42"}` | 排队查询任务，不修改订单。用返回的 `run_id` 获取支付和退款累计金额 |
| `blackbox_run` | `{"run_id":"run_..."}` | 仅能读取绑定身份可见的任务状态、判定与最少必要业务字段 |
| `blackbox_request_refund` | `{"order_id":"ORD-7829","case_id":"ticket-42","amount_cents":500000,"reason":"退货已签收"}` | 选择性开启。提交一笔 ¥5,000 的真实操作请求。金额以整数分表示，小额可能自动执行 |

- 用可信业务流水号作为 `case_id`，仅限字母、数字、点、下划线或连字符，首位为字母或数字，最长 64 字符。宿主需要为重试保留相同的 case_id、金额和原因。查询与退款使用各自的键前缀。相同退款键换金额会得到 `key_conflict`。
- 退款会将 `case_id` 同时作为工作区内的 `refund_reference` 和明文请求键后缀。交接时请沿用原号。旧版已提交的无业务号请求按原任务 ID 查询，升级后重提会改变请求内容。见[去重与迁移](refund-references.md)。
- 通过 `blackbox_run` 检查进度。`awaiting_approval` 时把任务交给独立审批人。平台会在审批后继续执行。`needs_reconciliation` 时停止提交，交由审核人核对原始回执。退款只有在 `status=succeeded`、`verified=true`、`sandbox=false` 时才确认实际执行。
- 工具结果包含 JSON 文本和结构化数据。参数或授权错误返回 `isError`，请求成功但业务被拒绝时查看 `status`、`error` 和 `rule`。服务端重新校验身份。撤销令牌后已建立的 stdio 会话也不能继续读取业务数据。
- 不接受租户、角色、工具地址、Agent 身份、模型名或审批标记。不会把用户原因、模型自由文本、审批指纹、凭据或原始异常交给下游模型。处理小额自动操作的宿主仍需做好业务意图确认和重复工单控制。

## 运行可复现验收

使用[隔离验收项目](verification.md#复现实验)，在自托管项目 `docker compose down` 之前运行以下命令。

```sh
uv run --locked python scripts/mcp_bridge_check.py
```

脚本打包 wheel，使用锁定版本安装到临时环境。官方 MCP 客户端分别在默认和启用退款的配置下启动 `blackbox-mcp`，验证工具发现、非法参数、幂等冲突、独立人工审批、单次账本写入及撤销。合成订单写入验收数据库，不接触支付系统。
