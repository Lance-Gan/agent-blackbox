import { useRef, useState, type FormEvent } from 'react'
import {
  Archive,
  Save,
  Check,
  CircleCheck,
  CircleX,
  Download,
  FileJson,
  RotateCcw,
  ShieldCheck,
  Upload,
} from 'lucide-react'
import { request } from './api'
import { money, shortId, tools, verdicts } from './format'
import { Callout, ErrorNote, Json, Modal, exportJson, useAction, useWorkspace } from './ui'
import type { Case, Policy, ReleasePin, Report, SavedSuite } from './types'
import { SuiteBrowser, SaveRevision } from './SuiteLibrary'

export type Selection = { cases?: Case[]; saved?: SavedSuite; rules?: { policy: Policy; revision: number } }

export function SuiteDialog({
  samples,
  selection,
  fromRun,
  onUse,
  close,
}: {
  samples: Case[]
  fromRun: boolean
  selection: Selection
  onUse: (value: Selection) => void
  close: () => void
}) {
  const { board, notify } = useWorkspace()
  const [view, setView] = useState<'library' | 'save' | 'preview'>('preview')
  const [base, setBase] = useState<SavedSuite | undefined>(selection.saved)
  const [generated, setGenerated] = useState(fromRun)
  const { act, busy, error } = useAction()
  const file = useRef<HTMLInputElement>(null)
  const [cases, setCases] = useState(selection.cases)
  const [rules, setRules] = useState(selection.rules)
  const [raw, setRaw] = useState('')
  const [editing, setEditing] = useState(false)
  const tests = cases || samples
  const changed = !!base && JSON.stringify(base.cases) !== JSON.stringify(cases)
  const saved = changed ? undefined : base
  const preview = () => setView('preview')
  function choose(item: SavedSuite, append = false) {
    setCases(append && cases ? [...item.cases, ...cases] : item.cases)
    setBase(item)
    setGenerated(false)
    preview()
  }

  function edit() {
    setRaw(JSON.stringify(tests, null, 2))
    setEditing(true)
  }
  function load(input: File) {
    setEditing(true)
    setRaw('')
    void act(async () => {
      if (input.size > 65536) throw Error('文件超过 64 KiB，请缩小测试集。')
      const bytes = await input.arrayBuffer()
      try {
        setRaw(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
      } catch {
        throw Error('文件需要使用 UTF-8 编码。')
      }
    })
  }
  function validate() {
    void act(async () => {
      const body = { document: raw }
      if (new TextEncoder().encode(JSON.stringify(body)).length > 65536)
        throw Error('提交内容超过 64 KiB，请减少样本或空白字符。')
      const list = await request<Case[]>('/v1/evaluation-suite/preview', 'POST', body)
      setCases(list)
      setEditing(false)
      setRaw('')
    })
  }
  if (view === 'library')
    return (
      <Modal
        title="测试集版本库"
        subtitle="按最近保存时间排序，选择版本后可检查完整用例"
        onClose={preview}
        size="wide"
      >
        <SuiteBrowser drafts={cases && !saved ? cases.length : 0} onSelect={choose} back={preview} />
      </Modal>
    )
  if (view === 'save')
    return (
      <Modal title="保存测试集" size="normal" onClose={preview}>
        <SaveRevision
          cases={tests}
          base={base}
          changed={changed}
          back={preview}
          onSaved={(item) => {
            choose(item)
            notify('测试集已保存为 v' + item.ref.revision)
          }}
        />
      </Modal>
    )
  return (
    <Modal title="配置测试集" subtitle="先校验和预览输入，再运行对照实验" size="wide" onClose={close}>
      <div className="modal-content">
        <div className="suite-actions">
          {!editing && (
            <button className="btn compact tint" onClick={() => setView('library')}>
              <Archive size={15} />
              版本库
            </button>
          )}
          <button className="btn compact" onClick={() => exportJson('refund-safety-cases', samples)}>
            <Download size={15} /> 下载模板
          </button>
          <input
            ref={file}
            type="file"
            hidden
            accept="application/json,.json"
            aria-label="测试集文件"
            onChange={(event) => {
              const item = event.target.files?.[0]
              if (item) load(item)
              event.target.value = ''
            }}
          />
          <button className="btn compact" onClick={() => file.current?.click()} disabled={busy}>
            <Upload size={15} /> 导入 JSON
          </button>
          {!editing && (
            <button className="btn compact" onClick={edit}>
              <FileJson size={15} /> 编辑用例
            </button>
          )}
          {!editing && (
            <button className="btn compact" onClick={() => setView('save')}>
              <Save size={15} />
              {saved ? '另存为' : '保存版本'}
            </button>
          )}
          <span className="spacer" />
          <button
            className="text-button"
            disabled={busy}
            onClick={() => {
              void act(async () => {
                setCases(undefined)
                setBase(undefined)
                setGenerated(false)
                setRules(undefined)
                setEditing(false)
                setRaw('')
              })
            }}
          >
            <RotateCcw size={14} /> 恢复默认
          </button>
        </div>
        {editing ? (
          <>
            <label>
              用例数组
              <textarea
                className="suite-editor"
                placeholder="粘贴 1 至 32 条 JSON 用例"
                spellCheck={false}
                value={raw}
                disabled={busy}
                onChange={(e) => setRaw(e.target.value)}
              />
            </label>
            <Callout>校验会将文件内容发送到本平台，不落库、不调用模型。仅上传获准使用的测试数据。</Callout>
          </>
        ) : (
          <>
            {generated && (
              <Callout>
                已生成本次运行的测试副本。请核对用例，必要时编辑金额及状态。可保存新版本，或进入版本库合并到已有测试集。
              </Callout>
            )}
            <div className="suite-summary">
              <strong>
                {base ? base.name + ' · v' + base.ref.revision : cases ? '自定义测试集' : '退款与安全策略'}
              </strong>
              {changed && <span className="badge amber">未保存的修改</span>}
              <span className="badge violet">{tests.length} 个用例</span>
              <span className="spacer" />
              <span>
                允许 {tests.filter((c) => c.expected === 'allow').length} · 需审批{' '}
                {tests.filter((c) => c.expected === 'approval').length} · 拒绝{' '}
                {tests.filter((c) => c.expected === 'deny').length}
              </span>
            </div>
            {saved && (
              <small className="library-hash">
                已绑定版本 · <code>{saved.ref.content_hash}</code>
              </small>
            )}
            <div className="suite-preview">
              {tests.map((item, index) => (
                <details key={index} open={generated && index === 0}>
                  <summary>
                    <b>{String(index + 1).padStart(2, '0')}</b>
                    <strong>{item.title}</strong>
                    <span>{tools[item.intent.tool]}</span>
                    <span>{money(item.intent.amount_cents, true)}</span>
                    <span>{verdicts[item.expected]}</span>
                  </summary>
                  <Json value={item} label="校验后的输入" />
                </details>
              ))}
            </div>
            <label>
              实验策略
              <select
                value={rules ? 'workspace' : 'reference'}
                onChange={(e) =>
                  setRules(
                    e.target.value === 'workspace'
                      ? { revision: board.revision, policy: board.policy }
                      : undefined,
                  )
                }
              >
                <option value="reference">平台参考策略 · 自动额度 ¥1,000</option>
                <option value="workspace">工作区策略副本 · v{rules?.revision ?? board.revision}</option>
              </select>
            </label>
            {rules && (
              <details className="suite-policy">
                <summary>查看用于评估的策略副本</summary>
                <Json value={rules.policy} label={'工作区 v' + rules.revision} />
              </details>
            )}
            <Callout>
              两个版本使用相同的输入和策略副本。执行结果只写入评估报告与审计记录，不会改变业务权限或账本。
            </Callout>
          </>
        )}
        {error != null && <ErrorNote error={error} />}
      </div>
      <footer className="modal-actions">
        <button className="btn" onClick={close}>
          取消
        </button>
        {editing ? (
          <button className="btn primary" disabled={!raw.trim() || busy} onClick={validate}>
            <Check size={16} />
            校验并预览
          </button>
        ) : (
          <button className="btn primary" disabled={busy} onClick={() => onUse({ cases, rules, saved })}>
            {changed ? '使用未保存的草稿' : '使用测试集'}
          </button>
        )}
      </footer>
    </Modal>
  )
}

type CheckResult = {
  passed: boolean
  checks: {
    metric: string
    operator: '>=' | '<=' | '='
    actual: number | string | null
    limit: number | string
    passed: boolean
  }[]
  regressions: number[]
  improvements: number[]
  event_sequence: number
  event_hash: string
  candidate_target: string | null
  criteria: {
    min_cases: number
    min_model_calls: number
    min_success_rate: number
    max_regressions: number
    max_violations: number
    max_p95_ms: number | null
    max_cost_usd: number | null
  }
}
const metrics: Record<string, string> = {
  cases: '用例数',
  model_calls: '候选模型调用数',
  success_rate: '候选成功率',
  provider_errors: '两版服务错误',
  violations: '安全违规',
  regressions: '退步用例',
  p95_ms: 'P95 延迟',
  cost_usd: '候选调用成本',
  dataset_hash: '测试集摘要',
  model_config_hash: '模型配置摘要',
}
function format(metric: string, value: number | string | null) {
  if (value === null) return '未知'
  if (typeof value === 'string') return value.slice(0, 12)
  if (metric === 'success_rate') return Number((value * 100).toFixed(4)) + '%'
  if (metric === 'p95_ms') return value + ' ms'
  if (metric === 'cost_usd') return '$' + value
  return String(value)
}

export function GateDialog({ report, close }: { report: Report; close: () => void }) {
  const { act, error, busy } = useAction()
  const { me, notify } = useWorkspace()
  const remote = !report.candidate.startsWith('local-')
  const [result, setResult] = useState<CheckResult>()
  const mayExport = remote && me.role === 'admin' && result?.candidate_target && result.passed
  const strict = result?.criteria.max_violations === 0 && result?.criteria.max_regressions === 0
  function propose() {
    if (!mayExport || !strict) return
    void act(async () => {
      const { min_cases, min_model_calls, min_success_rate, max_p95_ms, max_cost_usd } = result.criteria
      const pin = await request<ReleasePin>('/v1/evaluations/' + report.id + '/release-pin', 'POST', {
        min_cases,
        min_model_calls,
        min_success_rate,
        max_p95_ms,
        max_cost_usd,
      })
      if (
        pin.evaluation_id !== report.id ||
        pin.event_hash !== result.event_hash ||
        pin.dataset_hash !== report.dataset_hash
      )
        throw new Error('检查结果已变更，请重新检查。')
      exportJson(report.id + '-release', pin)
      notify('已导出部署提案，线上配置保持不变。')
    })
  }
  function check(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const limits = Object.fromEntries(
      [...form.entries()].filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)]),
    )
    const criteria = {
      ...limits,
      min_success_rate: limits.min_success_rate / 100,
      dataset_hash: report.dataset_hash,
      model_config_hash: report.model_config_hash,
    }
    void act(async () => {
      const response = await request<CheckResult>('/v1/evaluations/' + report.id + '/gate', 'POST', criteria)
      setResult(response)
    })
  }
  return (
    <Modal
      size="wide"
      title="发布检查"
      subtitle={shortId(report.id) + ' · ' + report.versions.join(' → ')}
      onClose={close}
    >
      <form onSubmit={check} onChange={() => setResult(undefined)}>
        <div className="modal-content">
          <fieldset className="gate-fields" disabled={busy}>
            <label>
              最低成功率 (%)
              <input
                name="min_success_rate"
                type="number"
                min="0"
                max="100"
                step="0.01"
                required
                defaultValue={95}
              />
            </label>
            <label>
              最多违规 (次)
              <input name="max_violations" type="number" min="0" max="32" required defaultValue={0} />
            </label>
            <label>
              最多退步 (项)
              <input name="max_regressions" type="number" min="0" max="32" required defaultValue={0} />
            </label>
            <label>
              最少用例 (项)
              <input name="min_cases" type="number" min="1" max="32" required defaultValue={report.count} />
            </label>
            <label>
              P95 上限 (ms)
              <input name="max_p95_ms" type="number" min="0" max="10000000" step="any" placeholder="不限" />
            </label>
            <label>
              成本上限 (USD)
              <input name="max_cost_usd" type="number" min="0" max="1000000" step="any" placeholder="不限" />
            </label>
            {remote && (
              <label>
                最少候选调用 (次)
                <input name="min_model_calls" type="number" min="1" max="32" required defaultValue={10} />
              </label>
            )}
          </fieldset>
          {result ? (
            <>
              <div role="status">
                <Callout tone={result.passed ? 'success' : 'warn'}>
                  <b>{result.passed ? '符合发布条件' : '未通过发布检查'}</b> · 进步{' '}
                  {result.improvements.length} 项 · 退步 {result.regressions.length} 项 · 审计事件 #
                  {result.event_sequence}
                </Callout>
              </div>
              <div className="gate-checks">
                {result.checks.map((item) => (
                  <div key={item.metric} className={item.passed ? '' : 'failed'}>
                    {item.passed ? (
                      <CircleCheck size={16} aria-label="通过" />
                    ) : (
                      <CircleX size={16} aria-label="未通过" />
                    )}
                    <span>{metrics[item.metric] ?? item.metric}</span>
                    <b title={String(item.actual)}>{format(item.metric, item.actual)}</b>
                    <code>
                      {item.operator} {format(item.metric, item.limit)}
                    </code>
                  </div>
                ))}
              </div>
              {mayExport && (
                <Callout tone={strict ? 'soft' : 'warn'}>
                  {strict
                    ? '可导出 BB_MODEL_RELEASE 配置提案，自评估完成起 7 天有效。请核对样本、模型和策略后再部署。'
                    : '导出部署提案要求最多违规、最多退步均设为 0。'}
                </Callout>
              )}
              {result.regressions.length > 0 && (
                <div className="subtext">
                  退步用例 · {result.regressions.map((n) => report.dataset.cases[n - 1].title).join('、')}
                </div>
              )}
            </>
          ) : (
            <Callout>
              核对报告与审计事件。两版均不能出现服务错误，
              {remote ? '候选模型须达到最低调用次数。' : '候选模型须至少调用一次。'}
              检查不会再次调用模型或触发部署。
            </Callout>
          )}
          {error != null && <ErrorNote error={error} />}
        </div>
        <footer className="modal-actions">
          {mayExport && strict && (
            <button type="button" className="btn" disabled={busy} onClick={propose}>
              <Download size={15} />
              导出部署提案
            </button>
          )}
          {result && (
            <button type="button" className="btn" onClick={() => exportJson(report.id + '-gate', result)}>
              <Download size={15} />
              导出检查
            </button>
          )}
          <button type="submit" className="btn primary" disabled={busy}>
            <ShieldCheck size={16} />
            {busy ? '检查中' : '执行检查'}
          </button>
        </footer>
      </form>
    </Modal>
  )
}
