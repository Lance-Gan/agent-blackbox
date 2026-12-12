# 独立验算与外部摘要

控制台「审计日志」可以按事件类型、操作主体、运行 ID、SHA-256 片段和 `#序号` 搜索工作区历史。查询会发送到平台，避免输入个人信息或令牌。翻页以事件序号为准，新事件追加不会挤掉下一页记录。「导出当前列表」只包含当前页的筛选结果，最多 50 条。若要归档完整工作区历史，使用 [Python SDK 和 CLI](../sdk/python/README.md)。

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
