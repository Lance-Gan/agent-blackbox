# Agent Blackbox 离线启动

本包包含原生 Linux Docker 镜像、Compose 文件、当前提交的源代码快照、接口契约和两种 SDK。只应在获得授权的主机上导入。平台会自动生成数据库密码，包内没有现有业务数据和密钥。

## 检查与导入

解压前先从可信渠道独立核对外层压缩包的 SHA-256。随包校验文件可检测传输损坏，无法证明来源。打开解压目录，在有 Docker Engine、Compose、Python 3.10+ 的主机上执行以下操作。Docker API 至少需 1.48，并支持按平台导入镜像。Docker 守护进程须与 `release.json` 中的架构一致。

```sh
python3 offline.py check
python3 offline.py load
```

第二条命令校验所有文件，检查平台和已有标签，导入本地镜像并复核文件层、入口命令与执行配置。若报告同名镜像冲突，停止导入并核对本地安装清单。无需安装 Python 第三方依赖。

## 启动一次独立演示

以下命令只在回环地址启动。首次进入控制台会启动 ¥5,000 退款审批演示。不要对外开放演示身份。

```sh
docker compose -f compose.yaml -p blackbox-offline-demo up -d --no-build --pull never --wait
```

打开 [本机控制台](http://127.0.0.1:8787)。若端口已占用，提前设置 `BB_PORT` 和对应的 `BB_PUBLIC_URL`。停止时用 `docker compose -f compose.yaml -p blackbox-offline-demo down`，默认保留数据卷。

### 先试一次不写库存的演练

打开[恢复演练](http://127.0.0.1:8787/#simulation/drill)。选择可用商品后点「开始采集」「运行 3 组对照」。源会话在第 4 步前被拦截。两版规划策略应各产生 3 个沙箱分支，候选使用 23 个执行单位。复查恢复事件，或点「复查 4 次工具选择」进入固定输入评估。实验记录会保存在演示库中。

### 离线查看带证据的实录

在可信渠道确认外层压缩包来源、运行 `python3 offline.py check` 后，可直接用 Chrome 打开包根目录的 `review.html`。它内嵌三段实录、字幕、实验报告、账本和事件，可断网检索。在英文工作台实录中查看 #55 至 #62 的接管区间。切换到库存预留实录，从章节跳到这一份历史的接管事件 #51，再切换预算 23 和 22 两份报告。切换至退款后，从另一条独立历史的 #35 查看交易回执。页面只读取演示资料，无需运行容器或执行 `load`。

也可将已核验的源代码解压到新目录。在包目录运行下列命令，使用 Python 3.10+ 和内附 SDK 验证英文实录中的交易、接管区间与实验，另行检查库存预留实录的三份报告。全过程不需要启动容器。视频位于 `sample-src/docs/demo/runtime/blackbox-runtime.mp4`，同目录含简体中文字幕和按画面时间核对事件的说明。

```sh
mkdir sample-src && tar -xzf source.tar.gz -C sample-src
python3 -I sample-src/scripts/walkthrough.py
python3 -I sample-src/scripts/runtime_sample.py
```

## 自托管

示例使用另一个项目名与端口。请保存好首次输出的短期管理员凭据。

```sh
export BB_MODE=self-hosted BB_PORT=8788 BB_PUBLIC_URL=http://127.0.0.1:8788
export BB_STEP_DELAY_MS=0
docker compose -f compose.yaml -p blackbox-offline-team up -d --no-build --pull never --wait
docker compose -f compose.yaml -p blackbox-offline-team exec -T api python -m blackbox bootstrap team --name "Team"
```

后续更新或重启务必沿用项目名和部署配置。修改部署前备份数据库。可将 `source.tar.gz` 解压到新目录，查看其中的 `docs/deployment.md` 和 `SECURITY.md`。离线场景默认使用本地分类器和本地订单账本，外部模型、SSO 与业务系统需要单独授权和配置网络。

## 离线安装客户端

```sh
python3 -m pip install --no-index --no-deps ./agent_blackbox_sdk-*.whl
npm install --offline --ignore-scripts --no-audit --no-fund ./agent-blackbox-sdk-*.tgz
```

在各自的客户端项目环境中安装。Python CLI 与 TypeScript SDK 本身无运行时第三方依赖。可选的 MCP stdio 扩展需要另行准备依赖。`openapi.json` 为随包 REST 接口契约。
