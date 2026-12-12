# Agent Blackbox

**Enterprise Agent Runtime Platform** · 企业级 AI 智能体执行、治理与验证平台

第一条端到端验收路径是 ¥5,000 的客户退款。Agent 可以提出请求，执行权限由平台在工具调用边界判定。

## 工程里程碑

| 阶段 | 可验收的结果 |
| --- | --- |
| M1 持久化运行时 | 订单读取、策略决策、隔离模拟、审批、执行与核验。重启后能继续处理，重复请求不重复扣款 |
| M2 控制面 | 多租户身份、受限服务令牌、角色、审批与审计 API、事件流 |
| M3 集成与评估 | 受约束的模型输出、HTTP / MCP 适配、回放、故障实验、版本对照评估 |
| M4 控制台 | 实时执行图、节点输入输出、审批、时间轴、策略管理与评估 |
| M5 接入与交付 | Python / TypeScript SDK、CLI、Docker Compose、CI、验收证据与运维手册 |

参考 [架构决策 001](docs/adr/001-durable-boundary.md)。代码在私有仓库中分阶段交付，公开发布与许可由仓库所有者决定。

## 本地运行 API

需要 Python 3.12+ 和 uv。在项目根目录执行以下命令。

```sh
uv sync --locked
uv run python -m blackbox demo
```

默认 API 位于 http://127.0.0.1:8787 ，协议定义位于 `/openapi.json`。演示身份仅适合本机体验。自托管请使用 `BB_MODE=self-hosted`，先执行 `python -m blackbox init`，再用 `python -m blackbox bootstrap team --name "Example" --example-orders` 签发初始管理员令牌。API 与 worker 分别通过 `python -m blackbox api` 和 `python -m blackbox worker` 启动。

```sh
uv run pytest -q
uv run python scripts/smoke.py
```

第二个命令在临时数据库上启动真实 HTTP 服务，检查事件断线续传、审批、重复决策、回执、故障重试和审计摘要。
