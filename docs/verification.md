# 可复核的验收记录

本页记录具体提交上的实验。最新代码是否通过可查看 [Actions 运行列表](https://github.com/Lance-Gan/agent-blackbox/actions/workflows/verify.yml)。历史结果对应表内注明的提交。下载构建产物时请检查其保留期限。

## 2026-12-14 · 公开检出与离线交付复验

[`7f336e3` 的工作流](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49165095681)完成了运行时、控制台与客户端、Compose 和 Kubernetes 四项验收。该次 Compose 验收的平台为 Linux AMD64。匿名 HTTPS 克隆与[该提交的源码归档](https://api.github.com/repos/Lance-Gan/agent-blackbox/tarball/7f336e3d99462b301b0f6353f70986109c7d00a4)各核对 559 个文件。两份干净副本都重建了与客户端产物一致的离线页。Python 3.10.22 也通过了样本与重建检查。

本机 Chrome、WebKit 和 Firefox 分别通过 80 个流程及 336 次界面扫描，覆盖英文与简体中文、深浅主题和三档宽度。三套临时服务分配独立端口，前端构建产物逐文件一致。额外的审批检查见下节。

同一提交的本机 Linux ARM64 归档通过了清单、三份 Docker 镜像导入及内容核对。镜像中的 75 个运行时文件和 23 个前端文件与当次检出及构建一致。本机 Docker Desktop 在清理临时构建标签时长时间等待，另一次验收中 5 个新容器都停在 `Created`。停止等待后确认该临时项目的容器、网络和卷已经回收。该次本机实验没有验证容器启动。

由此补充的验收在[工作流](../.github/workflows/verify.yml)中为公开仓库单独运行原生 ARM64 安装测试。两种架构都检查 [API 镜像里的全部前端文件与实际 HTTP 响应](../scripts/check_offline.py)，并在日志中打印按相对路径排序的文件摘要清单的 SHA-256。镜像包只在各自的执行环境内构建。不同运行的完整镜像层或压缩包摘要不要求相同。

## 2026-12-14 · 窄屏审批复查

[`f09ae60` 的四项远端检查](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49162870322)通过。额外运行 Firefox 全量用例时，独立审核员打开外部变更弹窗，长提交人标识挤出了关闭按钮。继续检查英文库存审批，320 像素宽度下，拒绝按钮左侧越界 43 像素，弹窗的滚动宽度与可见宽度却相同。数字还可能在行内断开。

在该提交之上扩展[共享回归](../web/e2e/reviewLayout.ts)。使用隔离服务和测试身份，在打开弹窗后切换英文、简体中文，逐次检查 320、340、375、393、540、541、768 和 1280 像素宽度。检查范围包括按钮左右边界、金额与库存的行高、审批意见和指纹。可从已构建的 `web` 目录单独运行。

```sh
unset BB_BROWSER BB_E2E_URL
npm test -- --browser=firefox --grep 'English first visit|phone graph and approval|separate principals authorize'
```

独立测试副本上的 Chrome、Firefox、WebKit 各检查 48 种组合，三个流程、两种语言、八种宽度都没有水平越界。另在 320 像素视口临时替换渲染文字，确认两笔接近一千万元且含分位的余额、七位库存均能完整显示。临时数值仅用于量取浏览器排版，未向业务端提交。

三个流程分别批准一笔[演示退款](../web/e2e/english.spec.ts)、拒绝一笔[库存预留](../web/e2e/runtime.spec.ts)、由独立身份批准并核对一张[模拟工单](../web/e2e/recordFlow.ts)。这些检查覆盖浏览器布局和决策路径。真实设备上的软键盘与读屏体验仍需单独检查。

## 2026-12-14 · 公开检出与键盘操作

[`9c2338d` 的 GitHub Actions](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49160607347) 已完成运行时、控制台与客户端、Compose 和 Kubernetes 四项验收。下载客户端制品、校验外层摘要及内部五份文件后，`review.html` 与下节所列本机摘要一致。未登录请求的 [默认源码包](https://api.github.com/repos/Lance-Gan/agent-blackbox/tarball/HEAD) 在验收时指向该提交。逐一核对 558 个文件后，从解压副本复算三份实录并生成相同的离线页。此链接会随默认分支更新。复验历史提交请用[固定版本](https://api.github.com/repos/Lance-Gan/agent-blackbox/tarball/9c2338dc74cda10c4198633b40ed8ea952bdf49d)。

在该提交之上扩展跨浏览器检查时，WebKit 默认跳过了第一个按钮，且鼠标打开发布检查后按 Esc 没有回到原按钮。Firefox 有一次在等待动画结束时超时。以下修复在独立构建中分别用 Chrome、Firefox 和 WebKit 复验，每个内核通过 9 个针对性流程。补充的 WebKit 完整回归 80 项通过。构建产物与实际工作区重新构建的版本逐文件一致。

- [首次 Tab](../web/e2e/english.spec.ts) 可跳至主要内容，保留当前调查链接。开关导航菜单不会创建任务。打开审批、按 Esc 退出、从原按钮按 Enter 再打开，不提交决定。随后切换语言，批准一次只发送一笔写请求。
- [模型发布](../web/e2e/decisionFlow.ts)和[评估报告](../web/e2e/console.spec.ts)关闭时将焦点还给入口。重新打开远程发布检查后，必须重新生成配置。
- [无障碍检查](../web/e2e/scan.ts)等候字体与短暂过渡稳定，不无限等待已暂停的动画。超时仍报错，axe 扫描照常执行。此项不代替人工读屏测试。
- 独立安装 Python 和 TypeScript 客户端。先核对临时服务中的审批，再关停服务，用[安装后的 CLI](../scripts/check_clients.py)分别复核 118、168、43 条事件中的指定区间。另在临时端口运行英文首页的 Python 示例，两次提交定位到同一条审批，按退款业务号查询到同一任务。

## 2026-12-14 · 英文工作台实录与离线核验

录制时的提交为 [`cb0ec3f`](https://github.com/Lance-Gan/agent-blackbox/commit/cb0ec3fef761a1c1847f64cf15d63489645f461a)。其 [GitHub Actions](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49158117140) 的运行时、控制台与客户端、Compose、Kubernetes 四项通过，覆盖 PostgreSQL、多执行器、备份恢复、离线包复现及集群扩缩容。该次上传的客户端包包含此前的双实录页面，摘要与下节一致。

本节记录新增[英文实录和证据](demo/english/README.md)后的本机复验。应用服务和在线控制台逻辑仍为录制时的版本。若要验证新离线页对应的集群和构建结果，请按提交查看上方工作流。

| 核对分项 | 结果 |
| --- | --- |
| [录制样本](../scripts/walkthrough.py) | `python3 -I scripts/walkthrough.py` 离线核对 118 条事件。退款审批、派发与回执的关联成立，库存实验前后数量与版本相同。第 55 到 62 条中，目标分支含失联和接管两条事件，相差 562 毫秒。三个场景中基线通过 2 个，候选通过 3 个。另有四组固定输入的工具选择，一组决策发生变化 |
| [离线页](../web/e2e/offline-review.spec.ts) | Chrome、WebKit 和 Firefox 各通过 3 项，包括新实录 12 个章节逐一定位、语言切换和文件替换拒绝。三份独立历史共 329 条事件、32 个章节。`make review` 产出 12,686,054 字节，SHA-256 为 `a2c3b3e6726cfef2c4b6e84e226b47a003e35c2ef07e034cd938d8339a89e28d` |
| 服务与客户端 | SQLite 通过 654 项，跳过 1 项 PostgreSQL 专用测试。PostgreSQL 18.7 迁移后通过全部 655 项。TypeScript SDK 通过 18 项。`make check test smoke connectors model-release dispatch sample clients` 通过 |
| 浏览器 | Chrome 完整流程 78 项通过。英文、简体中文、明暗外观和多尺寸扫描沿用下节相同的在线控制台。独立离线环境另检查 1440、390、320 像素宽度的英文实录首屏 |

实录使用本地账本、模拟身份和确定性规划策略。演示结果不代表外部支付、线上模型或集群的实测性能。随包附带的检查点只用于一致性验证。独立审计另需[可信的链头或验签材料](replay-verification.md)。

## 2026-12-14 · 英文入口、区间复核与双语实录

[工作台语言](https://github.com/Lance-Gan/agent-blackbox/commit/e144fc9ac9dae07e3f5c4987f2123afe4d91d515) · [时间机与离线核验](https://github.com/Lance-Gan/agent-blackbox/commit/edf3c8aac8310967efc43415db56bf5d9ca489e0) · [样例与客户端复现](https://github.com/Lance-Gan/agent-blackbox/commit/44c79d2e9feec017aa9a93df406d1e45d769ee5f) · [英文操作手册](replay-verification.md) · [重跑步骤](../CONTRIBUTING.md)

以下记录来自本机临时环境。对应服务、客户端及前端代码止于 `44c79d2`。工作流结果需按各自提交查看。

| 核对分项 | 结果 |
| --- | --- |
| 运行时与数据库 | SQLite 通过 650 项，跳过 1 项 PostgreSQL 专用的租户锁用例。PostgreSQL 18.7 使用临时目录和私有 Unix 套接字，迁移后无待生成的新操作，651 项全部通过。TypeScript 客户端 18 项通过 |
| [浏览器流程](../web/e2e/english.spec.ts) | Chrome 全套 77 项通过。WebKit 与 Firefox 分别通过 8 项英文及区间专项。新用户即使浏览器偏好中文也先显示英文。双标签页切换语言保留待批申请、审核备注与摘要。两种语言创建的恢复演练保持原有数据集与任务标识。关停存储时仍可手动操作 |
| [多尺寸扫描](../web/e2e/surfaces.matrix.ts) | 两种语言 × 两套外观 × 3 种宽度 × 28 个状态，每个浏览器 336 次 axe 规则及页面宽度检查。Chrome、WebKit、Firefox 首轮共 1,008 次通过。扫描不等同于完整读屏或人工可用性验收 |
| [时间机](../web/e2e/replay-range.spec.ts) | 从页面分别导出退款与会话区间，调用 CLI 核对归档。覆盖失效链接、错配来源、顺序错误、非法端点和倒退时间。Python 测试另覆盖截断、遗漏、替换索引和独立签名 |
| [实录复核](../scripts/check_clients.py) | 独立安装的 CLI 复算两份录制样例。失联到接管为 857 毫秒。退款审批等待 10,711 毫秒，区间总时长 10,793 毫秒。这些观测只适用于这两份样本 |
| 离线页与取图 | Chrome、WebKit、Firefox 分别通过 2 项离线检查，含篡改拒绝。`make review` 生成一个 6,134,926 字节文件，SHA-256 为 `2079f6d372319479bf2cd2a601dc7b39f591ab3d22139a96d711e437027f370c`。原视频、归档与清单未重写。独立取图流程生成 11 张[英文产品画面](images/en/) |
| 工程检查 | Ruff、mypy、Prettier、TypeScript、2,664 条双语消息检查及 Vite 构建通过。HTTP、SSE、连接器、派发崩溃、模型准入、离线样例和客户端安装检查通过。生成的 OpenAPI 含 69 条路径与 140 份结构定义 |

[自托管英文配置](self-hosting.md)使用 Compose 的配置解析结果检查独立项目名、API 和 worker 模式、账本、数据库端口与应用回环地址。本机新建的测试容器停在创建阶段，已清理。上表的 PostgreSQL 结果来自另外编译并运行的 18.7 实例。容器部署和集群测试另看对应提交的 CI。

演练涉及的支付、模型与业务接口均为本机服务或测试环境。此批没有把业务请求发送到真实商户，也未验证外部模型提供商的线上可用性。

## 2026-12-14 · 企业控制台预览

[前端与测试提交 406297b62097](https://github.com/Lance-Gan/agent-blackbox/commit/406297b62097169a9bdf58ebb7d82bd6fa2a024b) · [界面说明与读图方法](console-design.md) · [重跑步骤](../CONTRIBUTING.md#工作台专项检查)

此批次在 `codex/enterprise-console` 验收，沿用 0.3.2 的服务、数据库结构与 SDK。下表记录本机实测。预览分支推送不触发仅面向 `main` 的推送工作流。

| 核对分项 | 实际结果 |
| --- | --- |
| [浏览器全流程](../web/e2e) | Chrome 158.0.8127.109 通过 68 项。覆盖审批及再次送审、恢复后接管、模型比较、权限分工、事件回放、离线验收及窄屏交互 |
| 首次进入总览 | 6 个全新 Chrome 上下文，执行图节点出现用时 115–169 ms，待审批状态、超额条与第六条记录齐备用时 1,707–1,751 ms。每个上下文生成独立演示订单 |
| [跨浏览器与外观](../web/e2e/surfaces.matrix.ts) | Chrome、WebKit 27.2、Firefox 162.0 各通过 4 项组合测试。每个引擎覆盖 25 个工作台状态与登录页，分别检查两种外观和 1440、360、320 像素宽度，共 468 次 axe 规则扫描与整页横向溢出检查 |
| [工作区交互](../web/e2e/workbench.spec.ts)、[读取异常](../web/e2e/readiness.spec.ts)、[混合队列](../web/e2e/inbox.spec.ts)和[长名称](../web/e2e/tool-names.spec.ts) | 从上述 68 项中选 12 项，WebKit 和 Firefox 各重跑 12 项通过。检查事件跳转、主题跟随、禁用存储、HTTP 429 等待与恢复、403 隐藏已有统计、复制文本不变及剪贴板受限提示 |
| [审批依据](../web/e2e/console.spec.ts) | 同一订单先后两次送审。第一份申请依据中的可退余额为 ¥8,500，订单变化后原授权失效。第二份依据为 ¥8,376.55。两个回放入口分别指向对应的申请事件 |
| [混合审批队列](images/approval-queue.png) | 浏览器测试给出 14 条待审工具申请和最多 10 条的单页响应。初始展示 3 条，展开后展示 10 条，收起后返回原按钮。320 像素宽度可以直接看到第一笔退款的入口 |
| [失联与分支](../web/e2e/drill.spec.ts) | 本地策略用同一批固定输入运行三组条件的六条分支，基线通过 2 项、消耗 25 单位，候选通过 3 项、消耗 23 单位。预算降到 22 后候选未通过。四道固定输入工具题中，基线和候选分别答对 3 题、4 题 |
| [文档取图](../web/capture) | 14 个临时工作区取图流程通过。90 张截图全部更新，含 74 张 1440 像素宽的桌面图和 16 张 393 像素宽的手机图。既有归档录像与签名材料未改动 |
| 服务与契约 | 本批次 SQLite 642 项通过，跳过 1 项 PostgreSQL 专用锁测试。独立 PostgreSQL 18.7 通过 643 项，迁移至 `0017` 后无待生成的迁移。TypeScript SDK 18 项通过 |
| 自托管镜像 | 按源码提交构建本机独立 Docker 镜像，使用只读文件系统和无外部网络的临时容器通过 HTTP 冒烟测试。镜像内的全部 22 个前端文件与本机验收构建逐个核对 SHA-256，内容相同 |
| 工程与集成 | Ruff、mypy、Prettier、TypeScript、Vite 构建通过。HTTP、SSE 恢复、HTTPS 与 MCP 测试连接器、远程模型协议模拟、派发故障、离线样本和客户端安装验收均通过 |

首次使用的读数来自同一台机器上的已启动演示服务与临时 SQLite 库，`BB_TICK_MS=40`，`BB_STEP_DELAY_MS=360`。以页面导航为起点，每个动画帧检查可见节点和尺寸。1440 × 925 与 390 × 844 两种视口各 3 次，审批证据齐备的中位数分别为 1,723 ms 和 1,711 ms。此处用于核对演示节奏，未测服务冷启动、真实网络延迟或线上并发吞吐。

跨浏览器复测使用 Playwright 1.66.0。窄屏检查使用浏览器视口模拟。自动扫描的规则范围见[扫描实现](../web/e2e/scan.ts)，尚未进行读屏器与真实移动设备验证。身份源、商户与远程模型使用隔离测试服务，未使用生产身份、真实支付或付费模型。演练中的执行单位用于预算比较，无法换算为服务商账单。

## 2026-12-13 · 0.3.2 版本验收

[完整能力清单](acceptance.md) · [标签覆盖缺口](images/decisions-coverage.png) · [16 步工具图](../tests/test_full_graph_review.py) · [部署与回退](../CHANGELOG.md)

| 核对分项 | 本机结果 |
| --- | --- |
| 原始限制 | 一条包含 16 个有类型依赖的读取链可完成业务执行，0.3.1 的模型对照预览返回 HTTP 422。修复后同一输入可提交，17 步的工具图仍被拒绝 |
| 16 步逐项检查 | 两个协议模拟模型分别作答 16 次。逐题核对共同输入与历史读取前缀，32 次预测期间没有额外业务读取。报告离线复算通过，候选配置覆盖 16 个工具，在新配置下另行运行 16 步成功。缺少远程确认、题目与预览不匹配、最少输入设为 17 时均拒绝 |
| 工作台 | [浏览器验收](../web/e2e/benchmarks.spec.ts)从四次不同件数的申请选取 16 道题。基线答对 12 题，候选答对 16 题。覆盖标签变更与缺口定位、键盘、窄屏、导出和复用。检查覆盖只使用会话起点的工具图，[输入范围测试](../tests/test_tool_benchmarks.py)确认不把后续结果或提示发给模型 |
| 全量回归 | PostgreSQL 643 项通过，迁移至 `0017` 后 `alembic check` 无差异。SQLite 642 项通过，跳过 1 项 PostgreSQL 专用锁测试。后端行覆盖率 93%。Chrome 53 项、TypeScript SDK 18 项通过。接口契约 69 条路径、78 个操作、140 个结构定义 |
| 工程与安装 | Ruff、mypy、Prettier、TypeScript 构建与 OpenAPI 导出通过。从 wheel 与 npm 包实际安装，验证 SDK 与 CLI 的会话、固定输入、审批、回执、离线与签名验证。Python 3.10.22 和 3.13 分别构建的 `review.html` 字节一致 |
| 故障与协议 | 停机演练 0.589 秒结束两个活动事件流，重启后读取两条事件且无重复。HTTPS 与 MCP 分别覆盖外部派发的四种故障。工单变更 2 次成功、1 次冲突，4 条模拟分支没有外部调用。通用与退款的模型发布检查均在本机模拟服务验证 |

以上是回归数据，使用本机夹具与隔离环境。16 步链只验证机制，不能借此判断真实模型的成功率或费用。远程对照的费用门槛在预测完成后计算。

## 2026-12-13 · 0.3.1 实时重连、迁移与可复核演练

[功能与验收清单](acceptance.md) · [54 秒实录及原始证据](demo/runtime/README.md) · [版本说明](../CHANGELOG.md)

### 数据和实际部署

本机 `127.0.0.1:8787` 原有工作区由 0.2.0 升级到 0.3.0，再更新至 [0.3.1](https://github.com/Lance-Gan/agent-blackbox/commit/8499141016393a862f5bdecccca5322a0d60e832)。在独立 PostgreSQL 实例上以新凭据从备份恢复，先演练 `0015 → 0017`。核对没有在途任务后切换本机服务，保留原持久卷。第二次只替换 API 和执行器。

两次切换后均逐一比对原有 5 个任务、状态、33 条事件序号和哈希、审批状态、账本条目数、3 个 SKU 的库存与版本。审计全链及指定事件验证通过，API、worker 和数据库均健康。浏览器检查了演练入口，未向原工作区提交新业务。下列故障、负载、审批和库存实验都在独立环境完成。

### 本机试验

| 项目 | 方法和实际结果 |
| --- | --- |
| 真实进程重启 | [重启实测](../scripts/stream_drill.py)同时保留审计流与游标流。0.3.0 收到停止信号后 8 秒未退出。修复后两次为 0.588 秒和 0.640 秒。重启后读回两条审计事件、一次合并游标，同键重试无重复。该时间只代表空闲连接和本次本机条件 |
| 控制台恢复 | [浏览器回归](../web/e2e/recovery.spec.ts)模拟过期游标、末尾截断和代理 HTML 响应，确认断流重连后仍保留草稿与输入焦点，不触发写入。0.3.1 的 50 项 Chrome 测试和 17 项 TypeScript SDK 测试全部通过 |
| Docker 故障 | [Compose 验收](../scripts/compose_drill.py)在提交租约后、记账与验证之间退出执行器。保留一个控制台流重启 API，流正常结束。退款有一次接管、一次 ¥5,000 入账及一次验证。库存由 120 变为 118，仅有一次预留。订单和会话的历史分支都经历接管并验证模拟回执 |
| 负载与去重 | 同一 [100 项沙箱任务](../scripts/load_check.py)，12 个客户端和 3 个 worker，提交 120 次。两次均为 100 个独立成功结果和 20 个幂等命中，业务订单无变化。0.3.0 一轮耗时 3.444 秒，0.3.1 一轮耗时 10.695 秒。期间还有其他本机测试，未经单变量控制，不能据此比较两版本性能或计算生产容量 |
| 角色与恢复 | 0.3.0 自托管独立环境校验了[表权限和行策略](../scripts/check_roles.py)。[恢复到新集群](../scripts/self_hosted_check.py)后待审任务继续，原任务、账本、版本与审计状态相符。6 名提交者申请同一业务号只有一次被受理。3 人同时审核两项申请产生 2 次决定，另 4 次重复决定被拒绝 |
| 远程工具选择 | [TLS、MCP 与发布演练](../scripts/runtime_drill.py)用本机协议服务验证。缺少凭据时没有远程请求，部署经过评估的候选后产生 2 次模型提议、1 次会员查询和 1 次 MCP 折扣查询。固定输入对照没有业务调用，4 个历史分支未发出外部请求 |
| 外部记录与交易 | [带版本的工单变更](../scripts/action_drill.py)派发 3 次，2 次生效，1 次版本冲突。独立回执查询 6 次，4 个沙箱分支没有新增业务调用。[退款派发实验](../scripts/dispatch_drill.py)分别在 HTTPS、MCP 上验证派发前退出、提交后退出、回执迟到和终态拒绝 |
| 离线交付 | 从 `8499141` 的源码归档构建本机 Linux ARM64 镜像包。在新的 Compose 项目禁止构建和拉取，核对镜像、页面和 OpenAPI。增强版[验收脚本](../scripts/check_offline.py)复算 12 条分支、预算对照和 8 次预测，确认库存不变，再验证退款审批、重试、回执与审计。打包输入与验收脚本分属两个步骤，后者随实录提交 |
| 工作区回归 | 加入实录的 9 项验收后，SQLite 通过 633 项，另 1 项仅适用于 PostgreSQL。PostgreSQL 通过 634 项，迁移后 `alembic check` 没有结构差异。Python 后端行覆盖率 93%，OpenAPI 导出 69 条路径、78 个操作和 139 个结构定义 |
| 实录与离线复算 | [录像](demo/runtime/blackbox-runtime.mp4)来自 `73ed1cd`。全片 1,611 帧、10 个章节、14 段可选中文字幕，长度 53.7 秒。核对 168 条事件、同数据集两份预算实验及一份逐题报告。`make sample` 可复核，`--recreate` 可独立生成新的测试工作区和报告 |

### 随包离线验收页

[6084113 对应的 GitHub 作业](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49126110429)四项通过。本机从同一提交生成 ARM64 离线包，在临时 Compose 项目中通过核对。包内源文件逐件比对 458 项，离线页面重建结果一致。

- 在加入[离线验收页](demo/runtime/README.md#离线验收页)及安装清单检查的阶段，SQLite 通过 638 项并跳过 1 个 PostgreSQL 专用检查，PostgreSQL 通过 639 项。TypeScript SDK 通过 17 项，Chrome 通过 52 项。
- 本机 Chrome 禁用网络后，依次播放两个视频的全部 20 个章节。浏览器分别复算 168 和 43 条事件，核对 13 份文件，逐个切换章节定位。320–1440 像素的 9 个宽度中没有页面横向溢出。
- [断网浏览器用例](../web/e2e/offline-review.spec.ts)覆盖键盘、检索、预算切换、账本下载和摘要匹配。替换账本且同时更新随文件记录的摘要后，浏览器拒绝展示。此检查不能防御完整 HTML 及其中的校验代码一起被替换。

### GitHub 上的阶段验收

- [模型报告核验](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49116265766)、[事件定位](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49117362329)、[分歧比较](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49118412444)及[工具图发布检查](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49120533554)分别通过四项作业。
- [0.3.0](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49121472657)通过运行时、控制台与 SDK、Compose 和 Kubernetes 作业。[0.3.1](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49122929191) 与[实录验收](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49125084661)同样通过四项作业。当前版本应以[最近提交的状态](https://github.com/Lance-Gan/agent-blackbox/actions/workflows/verify.yml)为准。

上述结果来自模拟业务、临时身份源、本机协议端点或 CI 隔离环境。它们不代表任何特定商户、计费模型、企业 IdP 或生产集群的验收。

## 2026-12-13 · 从工具目录到可核对的历史分支

本地演示从 `0.1.0` 升级至 `0.2.0` 时，先将原库的 PostgreSQL 自定义格式备份恢复到独立容器，以新凭据运行 `0012 → 0015` 迁移。正式切换本机演示服务后再次核对，原有 5 个任务 ID 和 33 条事件哈希逐条一致，完整审计校验通过，API、worker 与数据库均健康。备份与凭据留在本机，仓库不包含演示库转储。

| 核查范围 | 结果及证据 |
| --- | --- |
| HTTPS 与 MCP 读工具 | [7b823cd 的 CI](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49072694075) 四项通过。[集成演练](../scripts/runtime_drill.py)在本机临时 TLS 服务中用两轮模型协议响应选择 CRM 查询和折扣工具。模拟分支没有外部调用 |
| 会话运营 | [2c268fa 的 CI](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49073271532) 四项通过。业务和模拟会话分别汇总，明细按相同的半开时间范围检索 |
| 预检和跨语言提交 | [f35cc74 的 CI](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49073788489) 四项通过。使用安装后的 SDK 和 CLI 复核同一份预检，携带同一指纹和幂等键仅创建一个任务 |
| 失效授权和历史回放 | [5bfed60 的 CI](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49074561177) 四项通过。覆盖脱敏输入、预检后授权变更、恢复编辑，以及写入前后不同的审批状态 |
| 引导演练 | [1bc7b75 的本地验收](../web/e2e/drill.spec.ts)包含在 40 项 Chrome 测试内。两个本地调度策略各执行 3 个沙箱任务，分别消耗 25 和 23 个单位。候选通过 3 项，预算从 23 降至 22 只触发 `total_units`。源会话、原审批和库存未改变 |

[产品操作步骤](simulation-lab.md#从空工作区开始演练) · [浏览器实测](images/drill.png) · [回到失联恢复事件](images/drill-recovery.png)。上面的结果覆盖本地示例业务、隔离协议服务和一次迁移，不代表真实服务商可用性或生产部署承诺。

## 2026-12-13 · 可复核的控制台实录

[提交 810e6ca](https://github.com/Lance-Gan/agent-blackbox/commit/810e6ca2b10f7a563c45dd7d5557a7abe328e12c) 的 [Actions 运行 49028925314](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49028925314) 四项作业通过。[运行时](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49028925314/job/150807992205) 在两种数据库各通过 358 项测试。[控制台和 SDK](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49028925314/job/150807992203) 通过 21 项浏览器验收，新增桌面与手机界面自动可访问性检查和键盘交互测试。

同一提交的本地 ARM64 离线镜像用于[录制完整退款演示](demo/README.md)。验证人可在没有服务和数据库的情况下复算这次演示的事件、核对独立账本快照，再与实际操作画面比较。

## 2026-12-13 · 独立离线审计签名

[提交 0a9dad1](https://github.com/Lance-Gan/agent-blackbox/commit/0a9dad149bf5a1f86bd6bb4190e1da37e3d0200b) 的 [Actions 运行 49028117083](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49028117083) 四项作业通过。[运行时](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49028117083/job/150805395788) 在 SQLite 和 PostgreSQL 上各执行同一套 358 项测试，SQLite 下 Python 后端行覆盖率 91%。[客户端验收](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49028117083/job/150805395958)安装 wheel 后停止 HTTP 服务，以一次性 Ed25519 密钥在平台外签名。CLI 不带服务令牌成功复核归档，将同一公钥列入撤销清单后验签失败。

[负向测试](../tests/test_audit_export.py)还会改写事件并重算整条链与配套摘要。仅做内部一致性校验时，新文件仍可自洽。按[外部签名流程](audit.md#4-独立签名与完整归档验签)验算后，旧签名不能通过。此实验证明指定校验流程的行为。实际审核方仍需独立保管可信密钥、最低序号与历史摘要。

## 2026-12-13 · 业务号交接与并发审批

[提交 eb5561e](https://github.com/Lance-Gan/agent-blackbox/commit/eb5561e91cf862f128b3cf2c5fdd82d3e097325d) 的 [Actions 运行 49027603882](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49027603882) 四项作业通过。以下是 [Compose 作业](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49027603882/job/150803741880) 在三个执行器、自托管认证与 PostgreSQL 本地账本上的结果。

| 验收内容 | 独立核对结果 |
| --- | --- |
| 6 位不同提交人同时申请同一业务号 | 1 次受理，5 次冲突，受理人重试取回原任务。恢复备份后仍可查回原任务，其他人重复申请继续被拒绝 |
| 工作区 ¥150 的总额度 | 含首笔共 13 个不同业务号，5 笔入账、8 笔被拦截，合计 ¥150。逐笔账本、订单版本和审计链检查通过，未决预占为零 |
| 2 笔各 ¥5,000 的申请共享 ¥5,000 额度，3 名审核人同时操作 | 共 2 个有效决定和 4 次冲突。最终 1 笔核验成功，另一笔因预算不足被拦截。账本为 ¥5,000，未决预占为零 |

复现方式见[多人并发申请与审批](deployment.md#多人并发申请与审批)。这些结果只涉及受控测试工作区。提交人必须从上游系统取得同一笔业务的统一编号。

前一版 [aa9c152 的进程中断实验](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49027035249/job/150801893233) 中，HTTP 与 MCP 两条路径分别在派发前、商户提交后、回执延迟及永久拒付条件下恢复，8 次均记录 `reference_reuse_blocked=true`。同次[客户端验收](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49027035249/job/150801893275)验证 Python 和 TypeScript 查得原回执，18 项浏览器测试通过。

## 2026-12-13 · 事件快照、外部派发与离线安装

[提交 91d6874](https://github.com/Lance-Gan/agent-blackbox/commit/91d6874aeb5f443616d134a9e450e7e7414f3e09) 在 [Actions 运行 49025005824](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49025005824) 的四个作业全部通过。

- [运行时](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49025005824/job/150795368467)在两种数据库上各通过 313 项相同的测试。SQLite 下 Python 服务包行覆盖率 91%。REST 和 MCP 两种协议各演练 4 个强制退出场景，由两个替代 worker 接管。收到延迟回执时均只有 1 次退款请求。已明确永久拒绝的操作写入 0 次。一直没有回执的操作保持待核对。
- [控制台和客户端](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49025005824/job/150795368488)通过 15 项浏览器验收。让另一笔 ¥123.45 的订单退款先完成，原申请触发第二次审批。首个快照仍可复测 ¥8,500 的余额，第二个显示 ¥8,376.55。Python、TypeScript 和 CLI 对同一历史事件及幂等键取得同一分支。
- [Compose](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49025005824/job/150795368224) 在 Linux AMD64 上完成镜像打包、导入、禁用拉取与构建的独立启动、OpenAPI 比对和端到端退款验证。新集群恢复时重放旧版测试集、恢复审批和预算，核验两条账本记录共 ¥7,000，下一笔 ¥0.01 被拒绝。原集群状态未改变。
- [Kubernetes](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49025005824/job/150795368546) 的临时集群通过双服务滚动重启、worker 扩容与数据库授权检查。审批仍可继续，直接查询账本只有 1 笔 ¥5,000。

同次 Compose 作业在 3 个 worker 和 12 个并发客户端下发出 120 次沙箱提交。20 次重试命中幂等，100 个唯一任务均成功。提交 P95 为 172.44 毫秒，工作流 P95 为 3,189 毫秒，整批完成用时 4.214 秒，折合每秒 23.73 个任务。该数据只描述本次共享 runner 的沙箱负载。

## 2026-12-13 · 多副本部署、恢复与审批证据

[提交 17c583a](https://github.com/Lance-Gan/agent-blackbox/commit/17c583a5e574e138c00e919d99f6a674c646d4c8) 的[四项验收](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49016049955)均已通过。

| 环境 | 本次结果 |
| --- | --- |
| [Kubernetes](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49016049955/job/150766302084) | 在 kind 临时集群启用 Restricted 准入，迁移完成后各启动 2 个 API 和 worker。审批等待期间把 worker 扩至 3 个并滚动重启两种服务。幂等重试返回同一任务，原审批指纹仍有效，网关执行一次。直接查询账本仅 1 笔 500000 分 |
| [运行时](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49016049955/job/150766301863) | SQLite 和 PostgreSQL 各通过同一套 179 项测试，SQLite 下服务包行覆盖率 88%。两个 HTTPS 商户实验均在丢失写入响应后核验成功 |
| [客户端与控制台](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49016049955/job/150766302128) | Chromium 7 项通过。由已安装的 SDK 和 CLI 复核同一回执，评估门禁负例按预期返回退出码 3。关闭 API 后离线审计校验通过 |
| [Compose](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49016049955/job/150766302110) | 验证强制退出恢复、MCP stdio、管理员轮换、跨集群恢复及重新审批。同一批 120 次沙箱提交对应 100 个唯一任务，全部成功，提交 P95 为 163.34 毫秒。独立恢复库的 2 笔账目合计 700000 分 |

Kind 使用单个临时节点，验证对象、角色和滚动更新行为。此演练没有测量跨节点故障转移、真实企业网关和网络策略插件。负载数字来自单次共享 runner，不能用于生产容量承诺。

## 2026-12-13 · 工作区与单 Agent 授权

[提交 299ea1f](https://github.com/Lance-Gan/agent-blackbox/commit/299ea1fcb8c799d6fbeecc0495b21bc9a7668c27) 的 [GitHub Actions 验收](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49011308491) 三个作业全部通过。以下为该次 Ubuntu 24.04 托管 runner 的输出摘要。

| 检查 | 观测结果 | 证据 |
| --- | --- | --- |
| 运行时 | SQLite 87 项、PostgreSQL 87 项均通过，SQLite 下后端行覆盖率 84% | [runtime](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49011308491/job/150751033780) |
| 连接器 | HTTPS REST 与 MCP 各执行一次退款。提交后主动断开响应，每条链路读两次回执，核验 ¥5,000。16 次签名投递去重后为 15 件，复测外部调用为 0 | [商户实验](../scripts/connector_drill.py) 与 [运行日志](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49011308491/job/150751033780) |
| 客户端 | 安装实际构建的 wheel 和 npm 包，Python 提交、TypeScript 带相同键重试、CLI 审批，三方读取同一笔已核验回执 | [console-and-clients](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49011308491/job/150751033804) |
| 浏览器 | Chromium 5 条验收全部通过，覆盖审批与拒绝、回放与注错、策略与评估、移动端和单 Agent 限额 | [Playwright 用例](../web/e2e/console.spec.ts) |
| 容器与恢复 | 两处 worker 强制退出、API 重启、角色与行级隔离、收回令牌、备份还原通过 | [compose](https://github.com/Lance-Gan/agent-blackbox/actions/runs/49011308491/job/150751033510) |

SQLite 与 PostgreSQL 运行的是同一套测试，不能把两次执行相加当作独立测试数。覆盖率针对 Python 服务包，不包含浏览器与 SDK。

### 故障恢复

[故障脚本](../scripts/compose_drill.py) 在领取任务后强制结束一个 worker 进程。在另一个执行点，worker 完成本地账本事务后、核验回执前再次退出。重启 API 和 worker 后，日志中任务 `run_2ddb36031cdd42b6bf319e2c004761d9` 的事件顺序如下。

```text
run.queued → lease.recovered → order.read → plan.created
→ policy.checked → simulation.completed → approval.requested
→ approval.approved → gateway.executed → run.succeeded
```

该任务只出现一次 `gateway.executed`，最终核验 500000 分，整个工作区的事件链有效。这里验证的是本地账本事务恢复。外部服务丢失响应由另一套 HTTPS 实验验证，详情见[业务契约](integrations.md)。

### 并发与故障边界

本次 [负载实验](../scripts/load_check.py) 使用 3 个 worker、12 个并发客户端和默认演示策略，关闭步骤展示延迟，以 PostgreSQL 18.7 作为队列与存储。全部任务在沙箱内运行。120 个 POST 对应 100 个唯一任务，20 次幂等命中。100 个任务全部核验成功，业务订单前后保持一致。

| 提交 P95 | 任务耗时 P95 | 整批用时 | 完成吞吐 |
| --- | --- | --- | --- |
| 258.21 ms | 5,036 ms | 6.045 s | 16.54 任务/秒 |

提交延迟从客户端发请求至收到响应。任务耗时包含排队与所有步骤。整批用时包含轮询等待。这是一次共享 CI 资源上的小规模验收，不能外推高峰容量、可用性或真实支付吞吐。独立容量测试需采用目标业务流量、部署资源、模拟依赖延迟和长期运行窗口。

### 身份与数据边界

[自托管验收](../scripts/self_hosted_check.py) 在单独的 Compose 项目创建两个随机租户。未认证请求返回 401，跨租户任务和审批查询返回 404，绑定 Agent 的令牌无法访问工作区监控或审批，撤销后不能再次读取任务。数据库直接检查见 [check_roles.py](../scripts/check_roles.py)。

[回归集恢复演练](../scripts/self_hosted_check.py)先从一笔已完成的任务生成重新标注的用例，保存 v1 与 v2，确认另一工作区无法读取。新集群保持 v2 为最新版本，并以 v1 的引用和摘要运行评估。独立 worker 通过冻结的任务副本完成对照，对版本库没有数据库读取权限。

数据库备份采用 `pg_dump -Fc`，在同一测试集群的全新空库执行 `pg_restore`。校验项包括事件数、链头摘要和目标工作区账本合计 ¥5,000。

使用 `--fresh-cluster` 会继续执行[跨集群恢复](../scripts/restore_check.py)。源库在第二笔 ¥2,000 退款等待审批时备份。全新 PostgreSQL 项目使用新的凭据卷和随机回环端口，不加载原项目的 `.env` 或外部连接。脚本先建立角色、在单个事务中恢复，核对独立保存的链头和账本后再启动服务。接下来重验行级策略、撤销状态、原回执、审批指纹和重试幂等性。恢复副本独立批准第二笔退款并核实仅有两条账本记录，合计 ¥7,000。在启用了滚动预算的版本中，恢复端还会拦截另一个订单的 1 分请求。源库仍停在待审批且审计链未变。最后取消源库的测试任务并清理本次创建的恢复项目及其卷。

这验证了逻辑备份在不同数据库集群之间的可用性。两者位于同一 Docker 宿主机，不覆盖机房丢失、外部清算系统对账和真实生产数据量下的恢复时长。

## 复现实验

```sh
make setup
make build
make check
make test
make smoke
make connectors
make model-release
make dispatch
make sample
make clients
cd web
npx playwright install chromium
npm test
```

Compose 的双退出实验与三 worker 负载命令见[部署指南](deployment.md#可复现实验)。验收自托管角色和恢复时使用独立项目。不要在已有业务数据库上运行以下脚本。

```sh
export COMPOSE_PROJECT_NAME=blackbox-secure-verification BB_MODE=self-hosted BB_PORT=18881
export BB_PUBLIC_URL=http://127.0.0.1:18881 BB_STEP_DELAY_MS=0 BB_TICK_MS=70
docker compose up -d --build --wait
uv run --locked python scripts/self_hosted_check.py --fresh-cluster
uv run --locked python scripts/mcp_bridge_check.py
docker compose down
```

[OIDC 浏览器验收](../web/e2e/identity.spec.ts)在两个独立浏览器上下文操作，使用[回环 HTTPS 身份源](../scripts/identity_server.py)、临时 CA 和 RSA 签名密钥。身份源验证精确回调、客户端认证和 S256，后端校验签名、nonce 与角色映射。用例检查无映射、多重角色、操作员提交、审批人批准、独立退出、管理员撤销观察员会话、令牌时效和历史死信恢复。管理员还可在未启用线上调用的情况下评估本机候选模型。浏览器验收会下载部署提案、比对审计哈希并确认导出后线上仍处于待配置状态。浏览器上下文仅对该临时测试放宽证书信任，后端仍校验测试 CA。模型适配使用本地协议夹具，默认对照实验运行两个实际的离线分类器。没有连接企业生产环境、支付账户、真实企业 IdP 或计费模型。进入试点前请核对[部署检查表](../SECURITY.md)。
