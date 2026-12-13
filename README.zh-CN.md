# Agent Blackbox

**Enterprise Agent Runtime Platform** · 企业 AI 智能体执行、治理与验证平台

让业务系统决定一次 Agent 操作是否可以执行。平台接收结构化请求，检查身份、工具范围与业务状态，保留审批证据，在写入前复核条件，并以可独立查询的回执确认结果。

[快速启动](#快速启动) · [功能与验收清单](docs/acceptance.md) · [Agent Runtime](docs/agent-runtime.md) · [Time Machine 与 Simulation Lab](docs/simulation-lab.md) · [SDK 与 API](docs/api.md) · [自托管](docs/deployment.md) · [离线部署](docs/deployment.md#离线交付) · [验收记录](docs/verification.md) · [English](README.md)

控制台、登录页和离线验收页默认使用英文。在顶部选择 **中文** 切换语言。在线控制台会在当前浏览器保存偏好。切换语言保留已填写的输入、审批依据和原始审计数据。点击演练中的「对比断线与接管」，可从失联事件直接追到接管记录，或[导出区间索引并离线核验](docs/audit.md#核验回放区间)。

[![工作台展示实时工具依赖图、待审批的库存预留与执行预算](docs/images/overview-sessions.png)](docs/agent-runtime.md#总览中的业务会话)

| 实际操作 | 录像与证据 |
| --- | --- |
| 从退款拦截、独立审批和回执核验跟到租约接管，再定位一次工具选择分歧 | **[73 秒英文工作台](docs/demo/english/walkthrough.mp4)** · [核对 118 条事件和接管耗时](docs/demo/english/README.md) |
| 用 3 次读取验证预算拦截，在隔离环境检查故障恢复、工具选择与版本分歧 | **[54 秒库存演练](docs/demo/runtime/blackbox-runtime.mp4)** · [核对 168 条事件与三份报告](docs/demo/runtime/README.md) |
| 一笔 ¥5,000 退款触发审批，批准后核验到账结果，再从旧快照注入超时 | **[47 秒退款实录](docs/demo/blackbox.mp4)** · [核对 43 条事件与本地账本](docs/demo/README.md) |

**没有 Docker 也可以看实录和原始证据。** 用 Python 3.10+ 在源码根目录运行 `python3 -I scripts/build_review.py`，打开 `dist/review.html`。三段实录含中英文字幕和 32 个可跳转章节，支持按事件定位、比较两次预算实验、核对退款回执和账本。详见[离线验收页](docs/demo/runtime/README.md#离线验收页)。运行时版本为 [0.3.2](CHANGELOG.md)。

## 快速启动

需要 Docker 和 Docker Compose v2.24+。首次构建需要下载镜像与锁定的依赖，无需商户账户或模型密钥。

```sh
git clone https://github.com/Lance-Gan/agent-blackbox.git
cd agent-blackbox
docker compose up -d --build --wait
```

也可以[下载当前源码包](https://api.github.com/repos/Lance-Gan/agent-blackbox/tarball/HEAD)，解压后进入包含 `compose.yaml` 的目录，直接执行上面的 `docker compose` 命令。

第一次试用可以直接进入[故障恢复演练](http://127.0.0.1:8787/#simulation/drill)。选择有库存的商品，点击「开始采集」和「运行 3 组对照」。系统会从真实读取和预算拦截事件生成六条沙箱分支，点击恢复事件可回看执行器失联与接管的全过程。参见[演练步骤和预期结果](docs/simulation-lab.md#从空工作区开始演练)。

打开 [本地控制台](http://127.0.0.1:8787)。浏览器允许保存演示标识时，首次进入总览会创建一笔独立的示例订单。任务经由 API、PostgreSQL 队列与 worker 逐步执行。已有的示例任务和对照报告也由同一套运行时代码生成。

1. **观察拦截**。客服 Agent 为已付 ¥8,500 的订单申请退款 ¥5,000。点击「支付记录」查看输入与快照。默认自动额度为每笔订单累计 ¥1,000。
2. **检查证据**。打开「审核操作」，确认模拟后的可退余额为 ¥3,500。此时账本没有写入。批准后网关再次核对权限、策略与订单版本，直到「执行已核验」。
3. **复现异常**。进入「时间回放」，拖动到首次审批。选择「创建模拟分支」，核对[当时的订单快照和事件号](docs/api.md#按历史事件选取订单)，注入首次超时，再检查重试次数与原订单余额。
4. **比较版本**。在「评估实验室」运行同一组 16 个回归用例，筛选未通过项，查看具体工具提议和策略原因。可导入自己的留出集，用「发布检查」验证成功率、退步项、成本和安全指标。
5. **对比工具选择**。从「Agent 运行时」启动 `fulfillment`，进入库存预留审批后点击「时间回放」。拖到末尾，创建模拟分支并选择「模拟缺货」。[对比同一输入下的执行路径与消耗](docs/simulation-lab.md#两个可以复验的实验)。
6. **保留回归用例**。在任务详情或时间回放中选择「制作用例」，重写测试说明、标注预期结果，核对生成的快照后保存到[版本库](docs/evaluations.md#从历史任务建立回归集)。可以合并新样本并按指定旧版本重跑。
7. **检验多步会话**。从库存预留的时间回放创建[会话评估集](docs/session-experiments.md)，成对复测正常、缺货、失联接管三种情形，检查[提议顺序与预算是否达标](docs/images/trial.png)。下载最终报告后可[离线重算判分和验收门槛](docs/session-experiments.md#离线核验)。
8. **定位模型分歧**。在 Time Machine 选中一条工具提议，点击「对比这次选择」。[核对标签与共同输入](docs/model-benchmarks.md)，在发送前检查[工具覆盖缺口](docs/images/decisions-coverage.png)。单次最多选择 16 个决策点。从[逐题报告](docs/images/decisions-report.png)定位版本分歧或退步。只比较下一步选择，不会触发业务调用。用[离线核验](docs/model-benchmarks.md#离线核验)复查当时可见的输入、判分和用量。

默认部署只绑定 `127.0.0.1`，自动使用演示身份，业务写入只影响本地示例账本。请勿将演示模式暴露给其他用户。停止服务使用 `docker compose down`，保留数据与密钥卷。团队使用请按[自托管指南](docs/deployment.md)创建独立环境并启用认证。

## 控制台

在[订单审批队列](docs/images/approval-queue.png)选中申请，核对当时生效的累计额度、预计余额和截至该次送审的事件。进入[审计日志](docs/images/audit-browser.png)后，选中刻度，用方向键定位、回车查看完整记录。

[工作台使用与设计](docs/console-design.md) · [深色总览](docs/images/overview-dark.png) · [查找页面](docs/images/navigation.png) · [审批队列](docs/images/approval-queue.png) · [事件定位](docs/images/time-find.png) · [移动端洞察](docs/images/operations-phone.png)

按 Ctrl + K 或 ⌘ + K 查找运行、会话与页面。打开执行节点的[证据侧栏](docs/images/node-evidence.png)，选择「回到此刻」，再用事件名称、类型或全局序号定位相邻记录。工作区面板可选择浅色、深色或跟随系统。

[![同一批历史读取的三组对照、验收结果与恢复证据](docs/images/drill.png)](docs/simulation-lab.md#从空工作区开始演练)

从[总览 → Agent 会话](http://127.0.0.1:8787/#overview/sessions)可以直接处理待办。选中会话后，点[依赖图上的工具](docs/images/overview-node.png)核对参数和结果，点事件跳到时间回放的相同位置。新任务到达时，正在审查的会话保持选中。

[![运行中的退款工作流，订单、支付、策略、模拟和审批均可查看事件](docs/images/overview.png)](docs/demo/README.md)

「运行洞察」按 1 小时、24 小时或 7 天统计订单任务、[业务会话与沙箱会话](docs/monitoring.md#从会话图表进入单次运行)，点击[时间段](docs/images/operations.png)、目标工具或规划方式即可打开对应明细。队列独立保留跨窗口的待核对交易、待提议会话、审批和重试。跟踪任务时可以在执行拓扑和[事件间隔](docs/images/intervals.png)之间切换，检查等待来自哪一步。

| 实时工具依赖、参数绑定与待办 | 从指定时间点建立对照实验 |
| --- | --- |
| [![Agent Runtime](docs/images/runtime.png)](docs/agent-runtime.md) | [![模拟配置](docs/images/sim-lab.png)](docs/simulation-lab.md) |
| **审批时查看金额、余额和策略版本** | **逐条回放当时可见的事件** |
| [![审批证据](docs/images/approval.png)](docs/images/approval.png) | [![事件时间轴](docs/images/time.png)](docs/simulation-lab.md) |
| **按 Agent 设置只读权限和退款额度** | **比较版本的可靠性、违规、延迟与成本** |
| [![策略管理](docs/images/policies.png)](docs/images/policies.png) | [![评估报告](docs/images/evaluation.png)](docs/images/evaluation.png) |

[策略影响预览](docs/policy-preview.md) · [跨提交人退款去重](docs/refund-references.md) · [跨订单预算与预占](docs/refund-budgets.md) · [手机端审批预览](docs/images/mobile.png) · [重新生成截图](CONTRIBUTING.md#生成界面截图)

## 接入一个 Agent

[通用工具与 Agent 会话](docs/agent-runtime.md)支持已声明依赖的多步工具调用、外部控制器、人工复核、库存预留和默认关闭的[有版本外部记录变更](docs/record-changes.md)。在工作台的[启动前预检](docs/agent-runtime.md#启动前预检)中查看依赖和首轮候选，下载请求后按指纹从 Python、TypeScript 或 CLI 启动。也可以先运行[只读控制器示例](examples/runtime/controller.py)，再按下文验证退款边界。

在独立 Python 环境运行 `python -m pip install ./sdk/python`。以下示例使用本地演示环境。控制台首个自动任务使用单独生成的订单 ID，互不影响。

```python
from blackbox_sdk import Blackbox

runtime = Blackbox("http://127.0.0.1:8787", demo=True)
run = runtime.refund("ORD-7829", 500_000, key="ticket-42:refund", refund_reference="RET-42")
state = runtime.wait(run["id"])
print(state["status"], state["approval_id"])
```

`wait` 在等待审批、需要人工核对或终态返回。由另一位审核人在控制台完成审批，再用 `runtime.get_run(run["id"])` 读取最终回执。重试同一业务请求时必须保留原提交身份、请求内容和幂等键。交接给其他操作员时，用 `runtime.resolve_refund("RET-42")` 查询原任务。

| 接入方式 | 适用场景 |
| --- | --- |
| [Python SDK 和 CLI](sdk/python/README.md) | 发起、跟踪、审批、复测和评估任务 |
| [MCP stdio](docs/mcp.md) | 让兼容 MCP 的宿主使用单 Agent 身份发起受控请求，默认仅开放查询 |
| [TypeScript SDK](sdk/typescript/README.md) | 在服务端通过 Fetch 接入，使用事件流恢复进度 |
| [REST 与 OpenAPI](docs/api.md) | 其他语言、错误处理、工作流状态及幂等语义 |
| [HTTP、MCP、模型与签名 Webhook](docs/integrations.md) | 对接条件写入、业务回执、受约束模型提议与事件接收端 |
| [外部工具变更](docs/record-changes.md) | 受控工单分派、按记录版本更新、响应丢失后只读核对及隔离演练 |
| [会话回归评估](docs/session-experiments.md) | 成对运行多步工具场景，检查具体停止原因、调用顺序、输出字段和执行预算 |
| [自定义评估](docs/evaluations.md) | 用经过授权的留出样本比较本地或远程模型 |
| [工具选择对照](docs/model-benchmarks.md) | 固定历史可见的候选与观察，逐题核对两种规划器的选择、用量、费用和退步项 |
| [通用模型上线检查](docs/runtime-release.md) | 逐个授权范围核对工具覆盖、报告、候选价格和有效期。可单独启用[退款规划器的上线条件](docs/evaluations.md#让评估结果约束远程模型) |

## 执行架构

```mermaid
flowchart LR
    Client["Agent · SDK · CLI"] --> API["API · 身份验证 · RBAC"]
    UI["控制台 · 审批 · 回放"] --> API
    API --> DB[("PostgreSQL<br/>工作流 · 审批 · 事件 · 发件箱")]
    DB -->|"租约与检查点"| Worker["Agent Runtime"]
    Worker --> Plan["本地策略、分类器、SDK 或远程模型"]
    Plan --> Policy["意图约束与策略"]
    Policy --> Sim["只读模拟"]
    Sim -->|"需要审核"| DB
    Sim -->|"可执行"| Gateway["工具网关 · 再次鉴权"]
    Gateway --> Ledger["账本、库存、HTTPS / MCP 服务"]
    Ledger -->|"查询回执"| Verify["结果核验"]
    Verify --> DB
    DB -->|"SSE"| UI
    DB --> Lab["隔离评估"]
    DB --> Hook["签名通知与重试"]
```

- **权限**。模型只提出一个工具调用建议，平台校验其与原始请求的一致性。按租户、角色、Agent、订单累计金额与策略版本控制执行。可为工作区和单个 Agent 设置滚动 24 小时总预算。审批人不能审批自己的请求。写入前复核双方凭据。
- **恢复**。PostgreSQL 持久化任务、租约和检查点。超时 worker 不能继续提交旧结果。本地账本与事件原子写入。外部派发状态先落库，响应丢失后只查询原操作回执。
- **审计**。事件按工作区排序并串接 SHA-256。回放重建已观察到的历史。沙箱复测读取历史输入和快照，在当前策略下重新运行，模型结果可能变化。
- **部署**。Compose 与 [Kubernetes](docs/kubernetes.md) 部署分别为迁移、API 和 worker 配置不同数据库权限。支持 OIDC、短期令牌、PostgreSQL 行级策略、[Prometheus 指标与告警](docs/monitoring.md)和签名回调。SQLite 适合单机开发。

进一步阅读 [持久化执行决策](docs/adr/001-durable-boundary.md)、[审批一致性](docs/adr/002-approval-integrity.md) 与 [安全边界](SECURITY.md)。可将归档交给独立审核人签署，再在离线环境[核验签名、工作区和事件链](docs/audit.md)。

## 验证与边界

[验收记录与复现命令](docs/verification.md) · [并发审批与账本核对](docs/deployment.md#多人并发申请与审批) · [八组外部派发故障实验](docs/integrations.md#外部操作派发时突然退出) · [GitHub Actions](https://github.com/Lance-Gan/agent-blackbox/actions/workflows/verify.yml) · [开发说明](CONTRIBUTING.md)

专用交易路径覆盖订单查询与人民币原路退款。通用会话可组合有明确输入、输出和来源的工具，支持商品、库存和配送查询以及经审批的库存预留。自定义 HTTPS 与 MCP 工具可在同一会话中组合[声明式读取](docs/agent-runtime.md#在同一张图上混用-https-和-mcp)。自托管环境还可为有版本的单记录变更启用受限 HTTPS 接口，逐项授权并独立核对回执。删除记录和导出客户数据属于明确拒绝的测试能力。示例服务用本地双语 TF-IDF 分类器，按需接入兼容 Responses 的远程模型。每个部署支持一组绑定到指定租户的外部业务连接。隔离模拟只使用已记录的订单快照或工具观察，不运行用户提供的代码。

对外部业务系统的保证依赖操作 ID 去重、条件写入与可查回执。无法确认的写入进入人工核对。内置回归集、模拟商户和本机压力实验用于复现工程行为，生产上线仍需在目标环境完成权限、隐私、容量与灾备验收。

本仓库尚未指定开源许可证。
