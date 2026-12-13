# 复核一次 ¥5,000 的退款

**[播放 47 秒实录](blackbox.mp4)** · [中文字幕](blackbox.zh-CN.srt) · [离线验收页](runtime/README.md#离线验收页) · [完整事件归档](events.ndjson) · [订单和账本快照](ledger.json)

本次录制使用[提交 810e6ca](https://github.com/Lance-Gan/agent-blackbox/commit/810e6ca2b10f7a563c45dd7d5557a7abe328e12c) 构建的 Linux ARM64 离线包，在隔离的 Docker Compose 环境中禁用构建和拉取。订单 `ORD-7FE36ED5` 是自动生成的演示数据。所有退款只写入测试账本。

Playwright 驱动 Chrome 完成界面操作，录屏使用实际画面与时间间隔，额外显示鼠标指针。视频为 1440 × 960 的 H.264，无声音，包含 10 个章节和可选中文字幕。若浏览器无法直接播放，下载 MP4 后用支持章节的播放器打开。

## 一边看，一边核对

| 画面时间 | 归档序号 | 可复核的事实 |
| --- | --- | --- |
| 00:00–00:04 | 27–30 | 订单版本为 1。已付 ¥8,500，申请退 ¥5,000。超过 ¥1,000 的自动额度，策略要求人工审批 |
| 00:04–00:13 | 31–32 | 模拟后剩余可退 ¥3,500。模拟写入次数为 0。随后生成带证据指纹的审批申请 |
| 00:13–00:18 | 33–35 | 独立演示审核人批准同一指纹。网关入账，回执操作号等于原任务 ID。核验后订单版本为 2 |
| 00:18–00:23 | 27–35 | 在 9 条执行事件中拖动时间轴。任务的第 6 步对应工作区第 32 条事件 |
| 00:23–00:34 | 36–43 | 使用第 28 条事件中的原订单快照，注入一次 `order.timeout`。沙箱重试成功，写入结果为 `sandbox.applied`，没有新增网关调用 |
| 00:34–00:44 | 25–26 | 查看初始化时运行的本地对照报告并执行发布检查。内置 16 个用例中，基线通过 12 项，候选通过 16 项。该样本不代表其他业务或模型的生产效果 |
| 00:44–00:47 | 1–43 | 校验工作区哈希链。前 26 条为演示初始化任务及评估事件，剩余 17 条为本次退款和复测 |

时间回放展示记录中的历史。复测会创建新任务，不能据此断言任意模型总能生成相同的输出。画面中两个成功结果分别属于原任务和沙箱。只有原任务的操作号存在于本订单的[账本快照](ledger.json)。

## 不连接服务，独立验算

在仓库根目录使用安装好的 Python SDK，或者用以下命令从源码运行。无需业务令牌，也不需要启动 API。

```sh
(cd docs/demo && shasum -a 256 -c SHA256SUMS)
python3 -m pip install --no-deps ./sdk/python
blackbox audit-check docs/demo/events.ndjson --checkpoint docs/demo/head.json
```

Linux 也可以用 `sha256sum -c SHA256SUMS`。校验应显示 `valid=true`、`checked=43`，链头 SHA-256 应为 `bfa4d6f91bf776938070527ba9d407414e9c7dd85a0c72ceec9e24ce4ceac5ed`。有项目开发环境时，还可执行下列测试比对示例产物和业务含义。

```sh
uv run --locked pytest -q tests/test_recorded_demo.py
```

[事件文件](events.ndjson) 首行是元数据，往后每行对应一个事件。第 35 条事件的回执应与[独立查询结果](ledger.json)中唯一的 `ledger` 记录一致。订单的已退金额是 500000 分，可退金额为 850000 − 500000 = 350000 分。快照由以下只读查询取得，省略了与本单无关的记录。

```sql
SELECT jsonb_pretty(jsonb_build_object(
  'order_id', o.id, 'paid_cents', o.paid_cents,
  'refunded_cents', o.refunded_cents, 'state', o.state, 'version', o.version,
  'ledger', (SELECT jsonb_agg(jsonb_build_object(
    'operation_id', e.run_id, 'amount_cents', e.amount_cents,
    'version', e.version, 'created_at', e.created_at
  ) ORDER BY e.version)
  FROM ledger_entries e WHERE e.tenant = o.tenant AND e.order_id = o.id)
))
FROM orders o WHERE tenant = 'demo' AND id = 'ORD-7FE36ED5';
```

归档、校验摘要、账本快照与视频同属这个仓库。它们能帮助核对记录是否自洽，不能抵御整个仓库连同摘要一起被改写。实际审计请另行配置[独立签署人和可信公钥](../audit.md#4-独立签名与完整归档验签)。切勿将真实客户归档提交到版本库。
