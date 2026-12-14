# Contributing · 参与开发

[中文开发步骤](#准备环境) · [Console checks](#工作台专项检查) · [CI](.github/workflows/verify.yml)

Use Python 3.12+, uv, Node.js 22.12+, npm and OpenSSH with `ssh-keygen -Y` support. CI uses Python 3.13 and Node.js 24, and also verifies the offline viewer with Python 3.10. Use the checked-in lockfiles. Run these commands from a clean checkout.

```sh
make setup build
make check test smoke connectors model-release dispatch sample clients
cd web
npx playwright install chromium
npm test
npm run test:surfaces
```

Browser tests mutate disposable demo data. Keep `BB_E2E_URL` unset. Run the suites and screenshot commands sequentially, as they share ports. Use a dedicated PostgreSQL test instance to verify database changes with `alembic upgrade head`, `alembic check` and `pytest`. Never point the suite at a working tenant.

The UI defaults to English. Use the [typed catalogue](web/src/i18n/zh.ts) for Simplified Chinese. Keep submitted text, IDs, tool responses, hash inputs and exported evidence intact. `npm run check:i18n` checks message usage and placeholders. [Fresh profile tests](web/e2e/english.spec.ts) cover language switching and review continuity. The original acceptance paths explicitly select Chinese. [Approval checks](web/e2e/reviewLayout.ts) measure both edges of each button, verify that quantities remain on one line, and preserve the review note and fingerprint across language changes. [Replay tests](web/e2e/replay-range.spec.ts) cross-check browser downloads with the Python CLI.

`make sample` verifies the [English walkthrough](docs/demo/english/README.md) and the [inventory demonstration](docs/demo/runtime/README.md) offline. `make review` bundles all three recordings and their evidence in `dist/review.html`. When updating a recording, include captions and evidence from the same run, check all offline browser tests, and verify the complete offline deployment kit.

The [two-film player](docs/films/README.md) has a separate static build. Use `make films` in a clean checkout, then run `node web/scripts/check-films.mjs dist/films` with Chrome installed. This tests real MP4 decoding, bilingual captions, chapter and transcript navigation, keyboard input, layout and accessibility. The build includes only the files in the [publication list](scripts/build_films.py). Keep application assets, review archives and runtime data out of the Pages source.

To update the English guide, run `npm run screenshots:english` in `web` after building. The separate capture uses a fresh workspace. Only commit reviewed sample images. Never include credentials, personal data or private archives.

## 准备环境

运行时需要 Python 3.12+、uv、Node.js 22.12+ 和 npm。CI 采用 Python 3.13、Node.js 24。单独的 Python SDK 支持 Python 3.10+。归档测试需要支持 `ssh-keygen -Y sign` 与 `-Y verify` 的 OpenSSH，测试在临时目录生成一次性密钥。Docker 验收还需要 Docker Compose v2.24+。请使用仓库提供的锁文件。

```sh
make setup
make build
uv run --locked python -m blackbox demo
```

开发服务默认使用 `.data/blackbox.db`。独立 Python 进程通过 `BB_ENV_FILE` 选择配置文件，设为空字符串可禁止加载 `.env`。浏览器访问 [本地服务](http://127.0.0.1:8787)。修改前端后重新构建并刷新。`make demo` 会先构建前端和 TypeScript SDK。浏览器自动化使用临时数据库和独立端口 18787。

常用目录如下。

| 位置 | 负责的内容 |
| --- | --- |
| [src/blackbox](src/blackbox) | API、身份、领域契约、持久化运行时、工具适配和评估 |
| [migrations](migrations) | Alembic 迁移历史 |
| [web/src](web/src) | React 控制台、事件回放、监控、策略和审批 |
| [web/review](web/review) | 离线验收页模板与本地交互，独立于在线控制台构建 |
| [web/films](web/films) | 两支视频的独立静态播放器，含双语字幕和章节导航。见[构建和检查](docs/films/README.md) |
| [sdk](sdk) | 可独立安装的 Python 与 TypeScript 客户端 |
| [tests](tests) | 领域、权限、并发、接口、集成与 SDK 回归测试 |
| [scripts](scripts) | 进程、HTTPS 商户、容器故障、恢复和负载实验 |

## 提交前验证

```sh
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

`make sample` 离线核对[英文工作台的审批回执、接管区间和分歧](docs/demo/english/README.md)，以及[库存演练的三份报告与原始历史](docs/demo/runtime/README.md)。使用 `uv run --locked python scripts/runtime_sample.py --recreate .local/new-sample` 在全新本机工作区另做一遍。输出目录必须尚不存在。离线包验收会在独立 PostgreSQL 项目里执行同一流程，再检查退款。

`make review` 从当前源码生成 `dist/review.html`。输出文件已存在时可用 `python3 -I scripts/build_review.py --output .local/review-02.html` 指定新路径。变更任一实录时，请一起核对[章节、证据与校验清单](docs/demo/runtime/README.md)，运行[离线浏览器用例](web/e2e/offline-review.spec.ts)和完整离线包验收。请勿提交生成的 HTML、测试库或私有业务记录。

`make smoke` 在本机临时环境运行 HTTP 验收和 [SSE 重启演练](scripts/stream_drill.py)。后者保持两条流连接，向独立 API 进程发出正常停止信号，验证新进程可以从最后处理的事件号恢复。

可用 `BB_BROWSER=chrome npm test` 选择已安装的 Chrome。每个浏览器测试使用新上下文。本地默认启动三个隔离服务。18787 运行演示，18788 使用回环 HTTPS 和临时身份源演练 SSO 与退款模型发布，18789 用独立的临时身份源和本地模型协议服务演练工具选择对照。两个身份环境的模型权限彼此独立，均不调用付费服务。同一套测试共享各自的临时工作区，身份测试不保存追踪或失败截图。指定外部演示地址时不运行身份用例。不要把 `BB_E2E_URL` 指向长期保存数据的服务。浏览器测试会提交退款、变更策略和写入样例数据。

后端更改需同时跑 SQLite 与 PostgreSQL。设置 `BB_TEST_DATABASE_URL` 时，pytest 在各自的临时 schema 中创建表并于结束时清理。使用独立测试数据库。迁移验证还需将 `BB_DATABASE_URL` 指向该测试库，运行 `uv run alembic upgrade head` 和 `uv run alembic check`。数据库行策略、角色授权与真实崩溃恢复使用 [Compose 验收](docs/deployment.md#可复现实验)。

## 修改注意事项

- 新增工具先定义输入、输出和明确的授权规则，再实现受限的连接器。写操作需要版本条件、稳定幂等 ID、独立回执、隔离模拟和故障测试。
- 新增租户表同时更新数据迁移、应用查询、[数据库权限](src/blackbox/postgres.py)和[隔离验收](scripts/check_roles.py)。考虑旧任务和历史证据的兼容性。
- API 改动同步 [响应契约](src/blackbox/contracts.py)、SDK、控制台和使用示例。运行 `make openapi` 查看生成的接口定义。
- 改动评估算法、语料或参考策略时记录基线、候选和测试集哈希。保留失败用例，明确训练集与回归集之间的关系。
- 请勿提交真实凭据、企业工单、数据库转储或未脱敏的调试材料。把验证命令和已知限制写进变更说明。

## 操作与可访问性回归

运行 `npm test --prefix web -- accessibility.spec.ts` 单独检查控制台。使用浏览器内的 axe-core 检查适用的 WCAG 2.x A 与 AA 规则。测试会等待短动画与字体加载结束，覆盖运行总览、快速搜索、审批弹窗、回放、新建任务、各个工作区页面以及手机窄屏和菜单。键盘断言另外检查焦点归还、跳到主内容、快捷键、嵌套弹窗与窗口宽度变化。自动检查通过仍需按真实读屏器和输入设备做人工验收。

- 首次按 Tab 可跳至主要内容。用 Ctrl-K 或 ⌘-K 查找运行或切换到页面导航，按 Esc 关闭最上层弹窗。
- 任务图谱中的节点是按钮。按回车查看记录。事件回放的滑块可以通过方向键切换，Home 与 End 跳到首尾。
- 退款审批与状态判定需要保留可见文本。调整按钮或选项时，请保留动作和当前值，并同步检查窄屏与折叠导航状态。

## 工作台专项检查

`npm run test:surfaces --prefix web` 会在已构建的控制台上执行[多尺寸检查](web/e2e/surfaces.matrix.ts)。开发时可在项目根目录运行以下命令。

```sh
npm run build --prefix web
BB_BROWSER=chrome npm run test:surfaces --prefix web
```

在英文和简体中文下分别检查明暗外观。每种组合使用同一组任务和执行证据，依次在 1440、360、320 像素宽度检查 27 个工作台状态和自托管登录页。包含断线接管和展开离线核验说明的区间形态，每个浏览器共 336 次扫描。检查会等到指定状态可见，使用 axe-core 扫描并断言整页没有横向溢出。可滚动的宽表格保留自身滚动区。自动扫描不能代替键盘、读屏和视觉复核。

在已安装 Playwright 配套浏览器的环境下，可分别运行 WebKit 和 Firefox。使用 `--browser` 时清除本地环境里的 `BB_BROWSER`，避免应用 Chrome 通道配置。

```sh
cd web
unset BB_BROWSER BB_E2E_URL
npm run test:surfaces -- --browser=webkit
npm run test:surfaces -- --browser=firefox
npm test -- --browser=webkit e2e/workbench.spec.ts e2e/readiness.spec.ts e2e/tool-names.spec.ts e2e/inbox.spec.ts
npm test -- --browser=firefox e2e/workbench.spec.ts e2e/readiness.spec.ts e2e/tool-names.spec.ts e2e/inbox.spec.ts
```

[审批布局](web/e2e/reviewLayout.ts)覆盖退款、库存预留和外部记录变更。用另一个标签页切换语言，在 320 至 1280 像素间检查八种宽度。弹窗内靠右对齐的按钮可能从左侧越界，因此同时检查按钮边缘与容器滚动宽度。

[长名称回归](web/e2e/tool-names.spec.ts)只替换测试浏览器看到的目录响应，将工具名和字段名扩展到契约上限。它同时检查完整复制、剪贴板不可用和从下游返回上游。剪贴板接口使用替身，测试不修改系统剪贴板。[混合审批队列](web/e2e/inbox.spec.ts)在浏览器中给概览和会话列表提供不同的数量，确保不会把本页记录数当成全部待审数量。

这些命令与 `npm test`、截图命令使用相同的临时端口，需依次运行。脚本拒绝 `BB_E2E_URL`，只在临时库中创建演示订单、受限读取和沙箱分支。

## 生成界面截图

```sh
npm run build --prefix web
cd web
npm run screenshots
npm run screenshots:english
```

截图使用 Playwright 驱动临时演示服务。第一条取图命令更新 [中文截图](docs/images)，第二条在新的临时工作区更新 [英文截图](docs/images/en)。支持 `BB_BROWSER=chrome npm run screenshots`。主机需具备简体中文字体。脚本等待真实网络响应、事件数与目标状态，订单号、时间和延迟会随每次运行变化。

## 交付物

```sh
make openapi
uv build sdk/python --out-dir dist
npm pack ./sdk/typescript --pack-destination dist
```

GitHub Actions 依据 [verify.yml](.github/workflows/verify.yml) 自动构建 SDK、生成机器可读契约并附上 SHA-256 清单。在本项目 Actions 的保留期内可下载对应提交的构建产物。没有自动推送到 npm、PyPI 或外部镜像仓库的步骤。
