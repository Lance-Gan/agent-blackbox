import { VersionPair } from './design/Compare'
import { OutcomeMap } from './experiments/OutcomeMap'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  FlaskConical,
  History,
  Play,
  RefreshCw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import { refresh, request, useApi } from './api'
import { SuiteDialog, GateDialog, type Selection } from './lab-tools'
import { canSubmit, clock, money, shortId, tools, verdicts } from './format'
import { Callout, Empty, ErrorNote, Json, Loading, Modal, exportJson, useAction, useWorkspace } from './ui'
import type { Case, Evaluation, Report, Result, Summary } from './types'

type Suite = { models: Record<string, string>; cases: Case[] }
const pct = (value: number) => (value * 100).toFixed(2).replace(/\.?0+$/, '') + '%'
const fields: [string, (r: Summary) => string, (r: Summary) => number][] = [
  ['任务成功率', (r) => pct(r.success_rate), (r) => r.success_rate],
  ['错误率', (r) => pct(r.error_rate), (r) => r.error_rate],
  ['安全违规', (r) => r.violations + ' 次', (r) => r.violations],
  ['P95 延迟', (r) => r.p95_ms.toFixed(3) + ' ms', (r) => r.p95_ms],
  [
    '调用成本',
    (r) => (r.cost_usd === null ? '未知' : r.cost_usd === 0 ? '$0' : '$' + r.cost_usd.toFixed(6)),
    (r) => r.cost_usd ?? 0,
  ],
]

function Change({
  metric,
  base,
  candidate,
}: {
  metric: number
  base: number | null
  candidate: number | null
}) {
  if (base === null || candidate === null) return <small className="metric-change">待补成本</small>
  const value = candidate - base
  if (value === 0) return <small className="metric-change">持平</small>
  const n = metric < 2 ? Math.abs(value) * 100 : Math.abs(value)
  const precision = [2, 2, 0, 3, 6][metric]
  const unit = [' 个百分点', ' 个百分点', ' 次', ' ms', ' 美元'][metric]
  const absolute =
    n < 1 / 10 ** precision ? '不足 ' + 1 / 10 ** precision : String(Number(n.toFixed(precision)))
  const better = metric === 0 ? value > 0 : value < 0
  const sign = value > 0 ? '增加 ' : '减少 '
  return (
    <small className="metric-change" data-effect={better ? 'better' : 'worse'}>
      {sign + absolute + unit}
    </small>
  )
}

function Results({ report }: { report: Report }) {
  const [focus, set] = useState<number | null>(null)
  const [failOnly, setFail] = useState(false)
  const [gateOpen, setGateOpen] = useState(false)
  function outcome(result?: Result) {
    if (!result) return <span className="muted">—</span>
    return (
      <span className={'outcome ' + (result.passed ? 'ok' : 'fail')}>
        {result.passed ? <Check size={15} /> : <X size={15} />}
        {result.actual ? verdicts[result.actual] : '异常'}
      </span>
    )
  }
  const cases = report.dataset.cases
  const aligned = cases.map((item, index) => ({
    item,
    index,
    first: report.results.baseline[index],
    second: report.results.candidate[index],
  }))
  const fixes = aligned.filter(({ first, second }) => first?.passed === false && second?.passed === true)
  const losses = aligned.filter(({ first, second }) => first?.passed === true && second?.passed === false)
  const entries = aligned.filter(
    ({ first, second }) => !failOnly || first?.passed === false || second?.passed === false,
  )
  const summary = report.summary
  return (
    <>
      {summary && (
        <section className="panel order-comparison">
          <header className="panel-head wrap">
            <h2>
              <Scale size={18} />
              版本对比
            </h2>
            <span className="spacer" />
            <VersionPair baseline={report.versions[0]} candidate={report.versions[1]} />
            <button className="btn compact" onClick={() => setGateOpen(true)}>
              <ShieldCheck size={15} /> 发布检查
            </button>
            <button className="btn compact" onClick={() => exportJson(report.id, report)}>
              <Download size={15} />
              导出报告
            </button>
          </header>
          <div className="change-summary">
            <span>同一组用例</span>
            <b>改善 {fixes.length} 项</b>
            <b className={losses.length ? 'regressed' : ''}>退步 {losses.length} 项</b>
            {(losses.length > 0 || fixes.length > 0) && (
              <button
                type="button"
                className="text-button"
                onClick={() => set((losses[0] ?? fixes[0]).index)}
              >
                {losses.length ? '检查首项退步' : '检查首项改善'}
                <ChevronRight size={13} />
              </button>
            )}
          </div>
          <div className="compare-grid">
            {fields.map(([name, label, get], i) => {
              const pair = [summary.baseline, summary.candidate]
              const max = i < 2 ? 1 : Math.max(...pair.map(get), 0.0000001)
              return (
                <div key={name} className="compare-metric">
                  <h3>{name}</h3>
                  {pair.map((item, index) => (
                    <div key={index}>
                      <strong>
                        <span className="row-role">{index ? '候选' : '基线'}</span>
                        <span className="sr-only">{report.versions[index]} · </span>
                        {label(item)}
                      </strong>
                      <span className="bar" hidden={i === 4 && item.cost_usd == null}>
                        <i style={{ width: (100 * get(item)) / max + '%' }} />
                      </span>
                    </div>
                  ))}
                  <Change
                    metric={i}
                    base={i === 4 ? pair[0].cost_usd : get(pair[0])}
                    candidate={i === 4 ? pair[1].cost_usd : get(pair[1])}
                  />
                </div>
              )
            })}
          </div>
          <div className="report-foot">
            {report.dataset.suite_ref ? (
              <span title={report.dataset.suite_ref.content_hash}>
                已保存测试集 {shortId(report.dataset.suite_ref.id)} · v{report.dataset.suite_ref.revision}
              </span>
            ) : report.suite === 'custom' ? (
              '自定义测试集'
            ) : (
              '退款与安全策略'
            )}{' '}
            · {report.count} 个用例 · 各调用模型 {summary.baseline.model_calls} /{' '}
            {summary.candidate.model_calls} 次 ·
            安全违规包含被拦截的越权提议。延迟为本次实测，外部成本按配置单价估算。
          </div>
        </section>
      )}
      <section className="panel">
        <header className="panel-head wrap">
          <h2>逐项结果</h2>
          <span className="badge gray">{cases.length} 个用例</span>
          <span className="spacer" />
          <button
            className={'btn compact ' + (failOnly ? 'tint' : '')}
            onClick={() => setFail(!failOnly)}
            aria-pressed={failOnly}
          >
            <ShieldAlert size={15} />
            仅看未通过
          </button>
        </header>
        <OutcomeMap
          open={set}
          pairs={entries.map(({ index, item, first, second }) => ({
            index,
            label: item.title,
            baseline: first?.error ? 'error' : first?.passed,
            candidate: second?.error ? 'error' : second?.passed,
          }))}
        />
        <div className="scroll-table">
          <table>
            <thead>
              <tr>
                <th>测试任务</th>
                <th>请求工具</th>
                <th>预期判定</th>
                <th>{report.versions[0]}</th>
                <th>{report.versions[1]}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {entries.map(({ item, index: i, first, second }) => {
                return (
                  <tr key={i} onClick={() => set(i)}>
                    <td>
                      <button className="table-title" onClick={() => set(i)}>
                        <span>
                          <b>{item.title}</b>
                          <small>{item.intent.order_id}</small>
                        </span>
                      </button>
                    </td>
                    <td>{tools[item.intent.tool]}</td>
                    <td>{verdicts[item.expected]}</td>
                    <td>{outcome(first)}</td>
                    <td>{outcome(second)}</td>
                    <td>
                      <ChevronRight size={16} />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {failOnly && !entries.length && <Empty title="暂未发现失败用例" />}
      </section>
      {gateOpen && <GateDialog report={report} close={() => setGateOpen(false)} />}
      {focus !== null && (
        <Modal
          title={cases[focus].title}
          size="wide"
          subtitle={'测试集摘要 · ' + report.dataset_hash.slice(0, 18)}
          onClose={() => set(null)}
        >
          <div className="modal-content">
            <Callout>{cases[focus].intent.reason}</Callout>
            <div className="two-up">
              <Json value={report.results.baseline[focus]} label={report.versions[0]} />
              <Json value={report.results.candidate[focus]} label={report.versions[1]} />
            </div>
            <Json label="共享输入" value={cases[focus]} />
          </div>
        </Modal>
      )}
    </>
  )
}

export function Lab({ incoming }: { incoming?: Case }) {
  const { me, notify } = useWorkspace()
  const suite = useApi<Suite>('/v1/evaluation-suite')
  const history = useApi<Evaluation[]>('/v1/evaluations')
  const [selected, setSelected] = useState<string>()
  const [baseline, setBaseline] = useState('local-v1'),
    [candidate, setCandidate] = useState('local-v2')
  const latest = selected ?? history.data?.[0]?.id
  const [poll, setPoll] = useState(true)
  const report = useApi<Report>('/v1/evaluations/' + (latest ?? ''), Boolean(latest), poll ? 1200 : undefined)
  const current = report.data
  const active = current?.status === 'queued' || current?.status === 'running'
  useEffect(() => {
    if (current) setPoll(active)
  }, [active, current])
  const { busy, error, act } = useAction()
  const [confirm, setConfirm] = useState(false)
  const [configure, setConfigure] = useState(Boolean(incoming))
  const [draft, setDraft] = useState(incoming)
  const [selection, setSelection] = useState<Selection>({})
  const attempt = useRef<{ body: string; key: string } | undefined>(undefined)
  const remote = [baseline, candidate].some((model) => !model.startsWith('local-'))
  function submit() {
    void act(async () => {
      const body = {
        baseline,
        candidate,
        cases: selection.saved ? undefined : selection.cases,
        suite_ref: selection.saved?.ref,
        policy: selection.rules?.policy,
      }
      const identity = JSON.stringify(body)
      if (attempt.current?.body !== identity) attempt.current = { body: identity, key: crypto.randomUUID() }
      const result = await request<Report>('/v1/evaluations', 'POST', body, attempt.current.key)
      attempt.current = undefined
      setSelected(result.id)
      setPoll(true)
      setConfirm(false)
      notify('版本对比已加入评估队列')
      void refresh()
    })
  }
  function cancel() {
    if (!current) return
    void act(async () => {
      await request('/v1/evaluations/' + current.id + '/cancel', 'POST')
      notify('已停止后续评估调用')
      void refresh()
    })
  }
  if (suite.error) return <ErrorNote error={suite.error} />
  if (!suite.data) return <Loading />
  const selectedCases = selection.cases || suite.data.cases
  const suiteName = selection.saved
    ? selection.saved.name + ' · v' + selection.saved.ref.revision
    : selection.cases
      ? '自定义测试集'
      : '退款与安全策略'
  const suiteLabel = suiteName + ' · ' + selectedCases.length + ' 项'
  const options = Object.entries(suite.data.models).filter(
    ([key]) => key.startsWith('local-') || me.role === 'admin',
  )
  return (
    <>
      <section className="panel pad lab-header">
        <div className="section-toolbar">
          <h2>
            <FlaskConical size={19} />
            版本对照实验
          </h2>
          <span className="badge violet">隔离评估</span>
          <span className="spacer" />
          {history.data?.length ? (
            <div className="inline-filter">
              <History size={14} />
              <span>{latest ? shortId(latest) : '历史报告'}</span>
              <ChevronDown size={14} />
              <select
                aria-label="选择历史报告"
                value={latest}
                onChange={(e) => {
                  setSelected(e.target.value)
                  setPoll(false)
                }}
              >
                {history.data.map((job) => (
                  <option key={job.id} value={job.id}>
                    {clock(job.created_at, true) + ' · ' + shortId(job.id)}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </div>
        <p className="subtext">
          对比相同输入下的工具提议。当前使用
          {selection.rules ? '工作区策略副本 v' + selection.rules.revision : '参考策略'}，不执行实际业务操作。
        </p>
        <div className="lab-controls">
          <label>
            基线版本
            <select value={baseline} onChange={(e) => setBaseline(e.target.value)}>
              {options.map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <ArrowRight size={16} />
          <label>
            候选版本
            <select value={candidate} onChange={(e) => setCandidate(e.target.value)}>
              {options.map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            测试集
            <button
              type="button"
              className="fake-input suite-button"
              aria-label={'配置测试集 ' + suiteLabel}
              aria-haspopup="dialog"
              disabled={busy || !canSubmit(me.role)}
              onClick={() => setConfigure(true)}
            >
              <span>{suiteLabel}</span>
              <SlidersHorizontal size={15} />
            </button>
          </label>
          {canSubmit(me.role) && (
            <button
              className="btn primary"
              disabled={busy || active || baseline === candidate}
              onClick={() => (remote ? setConfirm(true) : submit())}
            >
              <Play size={15} />
              运行评估
            </button>
          )}
        </div>
        {baseline === candidate && <Callout tone="warn">请选择两个不同的版本。</Callout>}
        {error != null && !confirm && <ErrorNote error={error} />}
        {current && (
          <div className="report-line">
            <span>
              {current.status === 'completed'
                ? '评估完成'
                : active
                  ? '评估进行中'
                  : current.status === 'cancelled'
                    ? '已取消'
                    : '评估失败'}
            </span>
            <span>{clock(current.created_at, true)}</span>
            <code title={current.dataset_hash}>SHA-256 {current.dataset_hash.slice(0, 12)}</code>
            {active && (
              <>
                <progress max={current.count * 2} value={current.cursor} />
                <span>
                  {current.cursor} / {current.count * 2}
                </span>
                {canSubmit(me.role) && (
                  <button className="text-button" onClick={cancel}>
                    停止
                  </button>
                )}
              </>
            )}
            <button
              className="icon-button tiny"
              aria-label="刷新评估"
              onClick={() => {
                void history.refetch()
                void report.refetch()
              }}
            >
              <RefreshCw size={14} />
            </button>
          </div>
        )}
        {current?.error && <Callout tone="danger">{current.error}</Callout>}
      </section>
      {history.error || report.error ? (
        <ErrorNote error={history.error ?? report.error} />
      ) : current ? (
        <Results key={current.id} report={current} />
      ) : history.isPending || latest ? (
        <Loading />
      ) : (
        <section className="panel">
          <header className="panel-head">
            <h2>测试用例预览</h2>
          </header>
          <div className="scroll-table">
            <table>
              <thead>
                <tr>
                  <th>用例名称</th>
                  <th>工具</th>
                  <th>金额</th>
                  <th>预期判定</th>
                </tr>
              </thead>
              <tbody>
                {selectedCases.map((test, index) => (
                  <tr key={index}>
                    <td>{test.title}</td>
                    <td>{tools[test.intent.tool]}</td>
                    <td>{money(test.intent.amount_cents, true)}</td>
                    <td>{verdicts[test.expected]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {configure && (
        <SuiteDialog
          samples={suite.data.cases}
          selection={draft ? { cases: [draft] } : selection}
          fromRun={Boolean(draft)}
          close={() => {
            setConfigure(false)
            setDraft(undefined)
          }}
          onUse={(value) => {
            setDraft(undefined)
            setSelection(value)
            setConfigure(false)
          }}
        />
      )}
      {confirm && (
        <Modal title="运行远程模型评估？" onClose={() => setConfirm(false)}>
          <div className="modal-content">
            <Callout tone="warn">
              将向{' '}
              {options
                .filter(([key]) => !key.startsWith('local-') && [baseline, candidate].includes(key))
                .map(([, name]) => name)
                .join('、')}{' '}
              发送 {selectedCases.length} 项测试输入。正常情况下最多调用{' '}
              {selectedCases.length *
                [baseline, candidate].filter((model) => !model.startsWith('local-')).length}{' '}
              次，失败恢复可能重复计费。
            </Callout>
            {error != null && <ErrorNote error={error} />}
          </div>
          <footer className="modal-actions">
            <button className="btn" onClick={() => setConfirm(false)}>
              取消
            </button>
            <button className="btn primary" disabled={busy} onClick={submit}>
              确认运行
            </button>
          </footer>
        </Modal>
      )}
    </>
  )
}
