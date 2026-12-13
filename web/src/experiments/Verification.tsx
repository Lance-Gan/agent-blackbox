import { useState } from 'react'
import { CheckCircle2, Download, FileBadge, KeyRound, ShieldCheck, Terminal } from 'lucide-react'
import type { BenchmarkReport } from '../../../sdk/typescript/src/benchmarks'
import type { RuntimeExperimentReport } from '../../../sdk/typescript/src/experiments'
import { Callout, CopyButton, exportJson, Modal, useWorkspace } from '../ui'

function Command({ value, label }: { value: string; label: string }) {
  return (
    <div className="ev-command">
      <code>{value}</code>
      <CopyButton value={value} label={label} />
    </div>
  )
}

export function Verification({ row }: { row: RuntimeExperimentReport | BenchmarkReport }) {
  const [open, show] = useState(false)
  const [signed, sign] = useState(false)
  const { me } = useWorkspace()
  if (!row.gate || !row.report_hash) return null
  // No user-authored names, objectives, case values or credential strings enter a shell snippet.
  const decision = 'preview' in row
  const dataset = decision ? row.preview.dataset_hash : row.dataset_hash
  const idPattern = decision ? /^bench_[0-9a-f]{32}$/ : /^trial_[0-9a-f]{32}$/
  if (!idPattern.test(row.id) || !/^[0-9a-f]{64}$/.test(dataset)) return null
  const name = row.id + '-report'
  const download = () => exportJson(name, row)
  const collect =
    'blackbox ' + (me.mode === 'demo' ? '--demo ' : '') + 'audit-export history.ndjson --checkpoint head.json'
  const minimum = decision
    ? row.event.sequence
    : Math.max(
        row.event.sequence,
        ...row.results.flatMap((pair) => [pair.baseline.event.sequence, pair.candidate.event.sequence]),
      )
  if (!Number.isSafeInteger(minimum) || minimum < 1) return null
  const auth = signed
    ? '--signature head.json.sig --allowed-signers allowed_signers --signer "$BB_AUDITOR" --tenant "$BB_EXPECTED_TENANT" --min-sequence ' +
      minimum
    : '--checkpoint head.json'
  const verify =
    (decision ? 'blackbox benchmark-check' : 'blackbox experiment-check') +
    (signed ? '-signed' : '') +
    ' ' +
    name +
    '.json history.ndjson ' +
    auth +
    ' --id ' +
    row.id +
    ' --dataset-hash ' +
    dataset
  return (
    <>
      <button className="btn compact" onClick={() => show(true)}>
        <ShieldCheck size={15} /> 离线核验
      </button>
      {open && (
        <Modal
          title={decision ? '离线核验模型对照' : '离线核验评估报告'}
          subtitle={
            decision ? '核对历史题面、逐次预测、用量和验收结论' : '从审计记录重算判分、预算和验收结论'
          }
          size="wide"
          onClose={() => show(false)}
        >
          <div className="modal-content ev-proof">
            <div className="ev-proof-info">
              <FileBadge size={23} />
              <div>
                <b>{row.name}</b>
                <small>
                  工作区 {me.tenant} · {decision ? row.preview.samples.length : row.count} 组对照 ·
                  证据至少覆盖到 #{minimum}
                </small>
              </div>
              <button className="btn compact" onClick={download}>
                <Download size={14} />
                下载报告
              </button>
            </div>
            <section>
              <h3>
                <span>1</span> 在受信任的机器上归档
              </h3>
              <p>
                安装 Python SDK，进入新的受控目录，放入下载的报告。
                {me.mode === 'demo'
                  ? '演示环境默认连接本机 8787 端口。'
                  : '用 BB_URL 和 BB_TOKEN 指定工作区和有权导出完整历史的身份。'}
              </p>
              <Command label="复制归档命令" value={collect} />
              <Callout tone="warn">
                归档含整个工作区的明文事件，请留在受控环境内。单独保管并核对链头
                head.json，防止它和归档一起被替换。
              </Callout>
            </section>
            <section>
              <h3>
                <span>2</span> 在离线环境中核验
              </h3>
              <div className="ev-proof-switch" role="group" aria-label="可信依据">
                <button className="btn compact" aria-pressed={!signed} onClick={() => sign(false)}>
                  <Terminal size={14} />
                  独立链头
                </button>
                <button className="btn compact" aria-pressed={signed} onClick={() => sign(true)}>
                  <KeyRound size={14} />
                  独立签名
                </button>
              </div>
              <p>
                {signed
                  ? '使用独立审核人签发的 OpenSSH 签名与受信任的 allowed_signers。按审核约定设置 BB_AUDITOR 和 BB_EXPECTED_TENANT。若有撤销清单，追加 --revocations 与文件路径。'
                  : '使用与本次归档完全匹配的可信链头。先用独立记录确认报告 ID 和数据集摘要。核验过程无需令牌或网络。'}
              </p>
              <Command label="复制核验命令" value={verify} />
            </section>
            <section>
              <h3>
                <span>3</span> 读取退出码
              </h3>
              <div className="ev-proof-codes">
                <span>
                  <CheckCircle2 size={15} />0 · 证据有效且达标
                </span>
                <span>3 · 证据有效，未达标</span>
                <span>2 · 核验失败，停止发布</span>
              </div>
            </section>
          </div>
          <footer className="modal-actions">
            <button className="btn" onClick={() => show(false)}>
              关闭说明
            </button>
          </footer>
        </Modal>
      )}
    </>
  )
}
