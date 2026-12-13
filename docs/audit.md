# 独立验算与外部摘要

控制台「审计日志」可以按事件类型、操作主体、运行 ID、SHA-256 片段和 `#序号` 搜索工作区历史。查询会发送到平台，避免输入个人信息或令牌。翻页以事件序号为准，新事件追加不会挤掉下一页记录。「导出当前列表」只包含当前页的筛选结果，最多 50 条。若要归档完整工作区历史，使用 [Python SDK 和 CLI](../sdk/python/README.md)。

## 从一个时间点核对原始记录

在时间机的「证据」中选择「在审计日志核对」，或从会话回归、工具选择对照的报告中打开审计事件。链接携带事件序号和完整哈希，接收人仍需登录对应工作区。页面只取这一条记录，展示操作主体、时间、原始数据和前序摘要。可沿「链上前一条」检查上下文，也可返回原报告或在对应事件处继续回放。缺失、重复或与记录不符的参数会停止定位。

![从时间机定位一条事件，再校验整条审计链](images/audit-focus.png)

核对链接时只比较指定事件的标识。点「校验完整性」才会从首条开始重算哈希并在同一次遍历中核对当前事件。成功后显示实际校验到的链头。即使选中事件正确，后续记录损坏也会导致失败。此操作不能证明服务器本身可信，独立保管摘要的流程见下文。

也可搜索 `ses_`、`trial_` 或 `bench_` 加至少四个十六进制字符，查找会话或报告 ID 前缀。只匹配可见的顶层关联字段，不会搜索工具输入输出。单条事件的 JSON 导出适合排查，离线复算报告需要完整归档。

## 1. 预先保存校验摘要

在控制台执行「校验完整性」。结果有效时选择「保存校验摘要」，会下载一个 JSON 文件，包含工作区、末尾序号和 SHA-256。将它复制到运行账号与数据库管理员没有改写权限的存储。每次保存都使用独立的名称并记录可信时间。文件本身不包含签名或外部时间证明。

## 2. 归档完整前缀

在具备工作区读取权限的受信任机器上执行以下命令。演示服务使用 `--demo`，自托管省略该选项并提供 `BB_URL` 和 `BB_TOKEN`。出于隔离要求，绑定 Agent 的令牌不能导出整租户事件。

```sh
umask 077
blackbox --demo audit-export history.ndjson --checkpoint head.json
```

CLI 先记录服务端成功校验的链头，逐页拉取截至该序号的事件，独立检查内容和连续性。并发追加的事件会留到下次导出。写入完成前，最终路径不可见。输出目录需要支持硬链接，已存在的文件不会被覆盖。归档包含审计明文，仅保存在受控的加密存储中。

## 3. 离线复核

在无需连接平台的机器上执行以下命令。只需安装 Python SDK。无需网络和令牌。

```sh
blackbox audit-check history.ndjson --checkpoint head.json
```

`valid=true` 表示所有事件和摘要一致。`checked` 表示导出长度。`independently_pinned_through` 表示传入摘要覆盖到的序号。可使用控制台之前保存的摘要复核更长的导出。之后新增的部分只能验证内部连续性，直到另存更新的可信摘要。若导出比已保存的摘要短、工作区不同或对应事件哈希不符，校验失败，CLI 返回 3。

不提供 `--checkpoint` 时，该字段为 null，验证范围仅包含文件自身的一致性。与数据文件一起被修改的摘要无法提供独立保护。攻击者若能重新计算整条哈希链，单靠内部校验无法发现。应在事件生成期间将摘要定期写入独立权限域，必要时使用外部签名与可信时间戳服务。

## 4. 独立签名与完整归档验签

如果接收人拿到的归档和摘要可能被一同替换，请让另一个权限域的审核人签名。接收人应预先取得**可信公钥、签署身份、预期工作区和已知最低序号**。公钥与撤销清单从独立渠道分发。不要信任随归档一起收到的公钥文件。

此流程使用 [OpenSSH 的文件签名与允许签署人机制](https://man.openbsd.org/ssh-keygen.1#ALLOWED_SIGNERS)。签名端与验证端都需要支持 `ssh-keygen -Y`。运行时和 SDK 均不接收签名私钥。建议使用专用审计密钥，禁止复用登录、部署或业务凭据。

**签署方**应从可信来源取得归档，在受控目录执行普通验算，核对工作区、最新已知摘要、序号和业务记录。确认 `independently_pinned_through` 等于 `checked`。签名的 `head.json` 必须来自同一次 `audit-export`，其字节等于归档第一行，包含末尾 LF。不要使用重新排版的 JSON 或控制台下载的其他摘要文件。

```sh
blackbox audit-check history.ndjson --checkpoint head.json
ssh-keygen -Y sign -n agent-blackbox-audit-v1 -f /trusted/keys/audit_signer head.json
```

签名输出为 `head.json.sig`。将归档与此签名交付给有权读取事件的人。验签机不需要独立持有 `head.json`。专用密钥也可以由签名机的 SSH Agent 保管，具体选项见 [ssh-keygen 手册](https://man.openbsd.org/ssh-keygen.1)。

**接收方**在独立维护的 `/trusted/allowed_signers` 中配置精确的签署人和命名空间。下例中的公钥部分需要替换为审核方真实的公钥类型和 Base64 公钥。

```text
auditor@example.org namespaces="agent-blackbox-audit-v1" ssh-ed25519 <public-key-base64>
```

以下假设在交付之前已从其他渠道确认工作区为 `finance`，应至少含 120 条事件。可以在断开网络、未配置服务地址或令牌的环境验签。

```sh
blackbox audit-check-signed history.ndjson \
  --signature head.json.sig --tenant finance --min-sequence 120 \
  --signer auditor@example.org --allowed-signers /trusted/allowed_signers
```

若维护撤销清单，增加 `--revocations /trusted/revoked_keys`。支持 OpenSSH KRL 或每行一个已撤销公钥。CLI 会调用本机 `ssh-keygen`，请使用受信任的程序路径。只有规范化的归档首行发给该本地进程。验签通过后，SDK 在同一个已打开的归档上逐条重算哈希与事件序号，还会检查末尾是否有多余内容。

- 仅当返回码为 0 且 `signature_verified` 和 `valid` 均为 true 时接受。返回码 3 表示签名、工作区、最低序号或内容检查失败。缺少工具、文件或参数等操作错误也会以非零退出。调用方不得在失败后自动改用普通校验。
- 本命令要求签名覆盖整个归档。旧签名不能用于增加事件后的新导出。若只想验证历史前缀，用先前独立保存的摘要执行第 3 步，另行确认摘要来源。
- `--min-sequence` 默认 0。接收方需独立保存最近确认的序号与摘要，验收新版本前同时核对历史前缀。仅凭一个有效签名不能发现有人重放旧的已签名归档，也不能排除签署方自己签发了相互冲突的记录。
- 签名表示指定密钥认可了这份摘要。它不能提供可信时间、证明商户已入账、加密明文或发现签署前未被记录的事件。签署人应独立核对业务证据。

Python 可直接调用 `blackbox_sdk.verify_signed_export`。参数与 CLI 对应，连字符改为下划线。参见[归档测试](../tests/test_audit_export.py)与[安装后验证](../scripts/check_clients.py)。

## 核验回放区间

在时间机打开一笔订单或工具会话，选择「区间对比」。起点 A 必须早于终点 B。可从「最长间隔」单独查看相邻两条记录，或从恢复演练的「对比断线与接管」直接进入。区间链接包含任务标识及两个事件的序号与完整哈希。接收者仍需工作区读取权限。移动到 A 或更早的事件会退出对比。

选择「导出区间索引」。索引只包含来源类型、任务 ID、时间、事件类型、序号与哈希，不含申请内容、操作人、工具参数或回执。索引同样属于内部数据。完整归档可能含其他任务的业务信息，应单独保管。可用以下三份内置样本复算。

```sh
blackbox replay-check examples/replay/lease.json docs/demo/runtime/history.ndjson --checkpoint docs/demo/runtime/head.json
blackbox replay-check examples/replay/review.json docs/demo/events.ndjson --checkpoint docs/demo/head.json
blackbox replay-check docs/demo/english/range.json docs/demo/english/history.ndjson --checkpoint docs/demo/english/head.json
```

第一份样本在 168 条事件里核对 #46 和 #51，接管耗时 857 毫秒。中间四条记录属于其他任务。第二份在 43 条事件里核对 #32 至 #34，总间隔 10,793 毫秒，其中 10,711 毫秒在等待审批。第三份来自[英文工作台实录](demo/english/README.md)，在 118 条事件里核对 #55 和 #62，接管耗时 562 毫秒。三条历史的事件号各自独立。

间隔包含排队与调度，不能据此单独推算工具延迟。发生时钟倒退时以序号为准，受影响的时长返回 `null`。样本摘要和原文一起存放，只能说明两者匹配。

核对自己的材料时，先执行第 2 节的完整归档，再用独立保存的**相同链头**，或按第 4 节签名并使用 `replay-check-signed`。在「如何离线核验区间」复制命令。如果交付方有权改选区间，请通过另一条可信渠道取得任务 ID 和两个端点摘要，使用 `--id`、`--start-hash` 和 `--end-hash` 一起核对。只检查归档无法证明选取区间符合委托人的原意。

程序会验证整条链和区间内属于同一任务的全部事件。时间、来源、哈希或事件完整性不符时返回退出码 3。验证通过仍需查看业务终态和回执。[英文操作手册与 Python 示例](replay-verification.md)说明签名、数据范围和错误处理。

## 用归档核验会话评估

选择一份已经完成的[会话实验报告](session-experiments.md#离线核验)。使用 `experiment-check` 或 `experiment-check-signed` 结合精确链头，可在没有运行服务和令牌时重算报告。只持有单条会话的导出或审计日志某一页时无法完成此项核验。

## 文件格式

首行为 `agent-blackbox-audit-v1` 格式的元数据。之后每行包含一个事件。UTF-8 编码，逐行以 LF 结束。对事件去除 `hash` 字段后执行以下运算。

```python
import hashlib
import json

raw = json.dumps(event_without_hash, ensure_ascii=False, sort_keys=True,
                 separators=(",", ":"), allow_nan=False).encode("utf-8")
expected_hash = hashlib.sha256(raw).hexdigest()
```

首条事件的 `previous_hash` 为 64 个零。后续每条事件链接到前一条摘要，且 `sequence` 必须逐一递增。完整链包含凭据、策略、评估与任务事件，因此不能用单个任务的筛选结果代替。验证器拒绝重复键、额外字段、非规范编码、截断和尾部多余内容。单条事件上限为 1 MiB。本版本采用 Python 数值序列化规则，其他语言实现需保留浮点数的原始语义。
