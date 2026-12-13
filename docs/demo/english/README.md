# From a refund hold to worker recovery

[Watch the 73-second recording](walkthrough.mp4) · [English captions](walkthrough.en.srt) · [中文字幕](walkthrough.zh-CN.srt) · [File digests](SHA256SUMS) · [Live demo instructions](../../../README.md)

This is one recording of the English console at [cb0ec3f](https://github.com/Lance-Gan/agent-blackbox/commit/cb0ec3fef761a1c1847f64cf15d63489645f461a). It uses a disposable demo database, two simulated principals, a local ledger and local planners. The demo completed a ledger write. It contacted no payment provider. The stock experiment and tool-choice comparison left inventory unchanged.

[![The worker is waiting for independent review before writing the refund](walkthrough.png)](walkthrough.mp4)

## Check it without starting a server

Run the following commands from the repository root with Python 3.10 or later. They use the standard library and bundled SDK. No package installation, model key or network is required.

```sh
python3 -I scripts/walkthrough.py
python3 -I scripts/build_review.py
```

Open `dist/review.html` locally and choose any chapter. **View #** moves from the recording to its original event. Use the arrow keys to follow adjacent events, or **Same session** to isolate one branch. **View event index** shows the two endpoints used by the CLI. If you already have a viewer, use `--output` with a new file name when rebuilding.

## Follow the evidence

| Time | Question | Audit reference |
| --- | --- | --- |
| 00:00 | What did the agent request? | #27 requests a ¥5,000 refund. #28 shows an ¥8,500 paid order. |
| 00:05 | Why did execution stop? | #30 requires review at the current limit. #31 projects ¥3,500 remaining with zero writes. |
| 00:13 | Who approved it? | #32 and #33 share one approval ID. The reviewer differs from the submitter. |
| 00:20 | Did the write settle? | #34 has the reviewed fingerprint. #35 confirms the same operation and receipt. |
| 00:23 | Can the inventory capture write? | #42 stops before the fourth step. The [inventory snapshots](inventory.json) agree. |
| 00:31 | Did both strategies see the same data? | #49 links the [experiment](trial.json) to the observations from #42. |
| 00:36 | What did the candidate improve? | It stops on shortage at #79. Across three conditions it uses 23 units, compared with 25 for the baseline. |
| 00:39 | How long until takeover? | #55 and #62 bound a [562 ms interval](range.json). Other branches account for the intervening event numbers. |
| 00:47 | What happened after takeover? | The recovered branch verifies its simulated result at #101. |
| 00:54 | Where did the strategies diverge? | At #67 the candidate checks inventory before paying the cost of a shipping quote. |
| 00:59 | Can we isolate a single model decision? | #102 starts a [comparison on fixed inputs](decisions.json). Four contexts yield eight local predictions. |
| 01:07 | Which choice changed? | For proposal #65, the baseline chooses a quote and the candidate checks stock. #118 records the report digest. |

The time column is the position in the video. Recovery time is computed from server event timestamps. A new execution will have different timings, IDs and potentially a different ordering across branches.

## Verify the interval separately

With the [Python CLI](../../../sdk/python/README.md) installed, run the following from the repository root.

```sh
blackbox replay-check docs/demo/english/range.json docs/demo/english/history.ndjson \
  --checkpoint docs/demo/english/head.json
```

Expect `checked` to be 118, `events_in_range` to be 2, `recoveries` to be 1 and `elapsed_ms` to be 562. The [archive](history.ndjson) and [checkpoint](head.json) ship together. They establish consistency within this example. A separate trust anchor and independently obtained endpoints are needed for an external investigation. See [verification and signatures](../../replay-verification.md).

The other two recordings use [separate inventory](../runtime/README.md) and [refund](../README.md) archives. Their event numbers refer to their own histories.

## 中文说明

这段实录来自一次独立的本地演示。打开离线验收页后选择「中文」，点击章节和「查看 #」定位对应原始记录。第 55 至 62 条之间的同一会话发生了一次租约接管，耗时 562 毫秒。第 101 条是该分支核验结果，第 118 条是固定输入工具选择报告。三份实录各有独立的审计链，事件号不可混用。实录和检查点一起交付，独立调查仍需另行保管可信摘要。
