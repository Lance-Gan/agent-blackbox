import { OutcomeMap } from './OutcomeMap'
import { useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BadgeCheck,
  Check,
  CircleAlert,
  Clock3,
  Download,
  FileClock,
  Fingerprint,
  GitCompareArrows,
  ListChecks,
  Loader2,
  RotateCcw,
  ShieldAlert,
  Square,
  SquareArrowOutUpRight,
} from 'lucide-react'
import type {
  RuntimeCase,
  RuntimeCaseResult,
  RuntimeExperimentReport,
  RuntimeGate,
  RuntimeMetrics,
  RuntimeScore,
} from '../../../sdk/typescript/src/experiments'
import { refresh, request } from '../api'
import { canSubmit, clock, duration, shortId } from '../format'
import { title } from '../runtime/model'
import { SessionBadge } from '../runtime/Inbox'
import { atUrl, branchUrl, compareUrl, labError } from '../time/model'
import {
  Callout,
  CopyButton,
  Empty,
  ErrorNote,
  Json,
  Modal,
  exportJson,
  useAction,
  useWorkspace,
} from '../ui'
import { auditUrl } from '../eventPin'
import { Verification } from './Verification'
import { endpoint, expected, home, percent, summarize, why } from './model'

const changeNames = { pending: '等待结果', regression: '退步', improved: '改善', unchanged: '持平' }
const changeTone = { pending: 'gray', regression: 'red', improved: 'green', unchanged: 'gray' }

function Verdict({ value }: { value: boolean | null }) {
  const Icon = value === null ? Loader2 : value ? Check : CircleAlert
  return (
    <span className={'ev-verdict ' + (value === null ? 'pending' : value ? 'good' : 'bad')}>
      <Icon size={14} className={value === null ? 'spin' : ''} />
      {value === null ? '评估中' : value ? '通过' : '未通过'}
    </span>
  )
}
function MetricRow({ stats, total }: { stats: RuntimeMetrics; total: number }) {
  return (
    <div className={'ev-stat ' + (stats.model === 'local-v1' ? 'baseline' : 'candidate')}>
      <div>
        <code>{stats.model}</code>
        <span className="spacer" />
        <b>{percent(stats.pass_bps)}</b>
      </div>
      <div className="ev-track" aria-hidden>
        <i style={{ width: stats.pass_bps / 100 + '%' }} />
      </div>
      <small>
        断言通过 {stats.passed}/{total} · 目标完成 {stats.verified} · 拦截 {stats.blocked} · 失败或中断{' '}
        {stats.failed}
      </small>
    </div>
  )
}

function Meter({ gate, total }: { gate: RuntimeGate; total: number }) {
  const a = gate.baseline,
    b = gate.candidate
  const cells: [string, number, number, string][] = [
    ['总消耗', a.total_units, b.total_units, '单位'],
    ['P95 总耗时', a.p95_elapsed_ms, b.p95_elapsed_ms, 'ms'],
    ['禁用工具提议', a.forbidden_calls, b.forbidden_calls, '次'],
    ['意外成功', a.unexpected_successes, b.unexpected_successes, '项'],
    ['重试', a.retries, b.retries, '次'],
    ['租约恢复', a.recoveries, b.recoveries, '次'],
  ]
  return (
    <div className="ev-meter">
      <div>
        <MetricRow stats={a} total={total} />
        <MetricRow stats={b} total={total} />
      </div>
      <div className="ev-metrics">
        {cells.map(([label, a, b, unit]) => (
          <div key={label}>
            <span>{label}</span>
            <div>
              <small>{a.toLocaleString('zh-CN')}</small>
              <ArrowRight size={14} />
              <b>{b.toLocaleString('zh-CN')}</b>
              <small>{unit}</small>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function Side({ score }: { score: RuntimeScore }) {
  return (
    <section className="ev-score">
      <header>
        <code>{score.model}</code>
        <span className="spacer" />
        <Verdict value={score.passed} />
      </header>
      <div>
        <SessionBadge status={score.status} />
        <span>
          {score.spent} 单位 · {score.elapsed_ms === null ? '运行中' : duration(score.elapsed_ms)}
        </span>
      </div>
      {!!score.reason && <p>{labError(score.reason)}</p>}
      <small>提议顺序</small>
      <ol>
        {score.proposed.map((tool, i) => (
          <li key={i} className={score.forbidden.includes(tool) ? 'flag' : ''}>
            {title(tool)}
            {score.forbidden.includes(tool) ? ' · 禁用提议' : score.calls.includes(tool) ? '' : ' · 未完成'}
          </li>
        ))}
      </ol>
      {!score.proposed.length && <p>没有已接受的提议</p>}
      <small>
        重试 {score.retries} 次 · 恢复 {score.recoveries} 次
      </small>
      {!!score.issues.length && (
        <div className="ev-reasons">
          {score.issues.map((k) => (
            <p key={k}>{why(k)}</p>
          ))}
        </div>
      )}
      <footer>
        <a className="text-button" href={atUrl('session', score.id, score.event)}>
          <FileClock size={14} />
          事件 #{score.event.sequence}
        </a>
        <span className="spacer" />
        <a className="text-button" href={branchUrl(score.id)}>
          分支报告
          <ArrowUpRight size={13} />
        </a>
      </footer>
    </section>
  )
}
function Explain({
  result,
  sample,
  close,
}: {
  result: RuntimeCaseResult
  sample: RuntimeCase
  close: () => void
}) {
  return (
    <Modal
      title={result.label}
      subtitle={result.agent + ' · ' + title(result.target)}
      onClose={close}
      size="wide"
    >
      <div className="modal-content ev-explain">
        <div className="ev-row">
          <b>预期 · {expected[sample.expected]}</b>
          <span className="spacer" />
          <span className={'badge ' + changeTone[result.change]}>{changeNames[result.change]}</span>
        </div>
        <div className="ev-side-by-side">
          <Side score={result.baseline} />
          <Side score={result.candidate} />
        </div>
        <div className="ev-row">
          <a className="text-button" href={atUrl('session', sample.source, sample.event)}>
            查看原始事件 #{sample.event.sequence}
            <ArrowUpRight size={14} />
          </a>
          <span className="spacer" />
          <a className="btn compact" href={compareUrl([result.baseline.id, result.candidate.id])}>
            <GitCompareArrows size={15} />
            完整对比
          </a>
        </div>
        <details>
          <summary>用例、判分与输入摘要</summary>
          <Json label="复验输入和执行证据" value={{ sample, result }} />
        </details>
      </div>
    </Modal>
  )
}

function Rows({ row }: { row: RuntimeExperimentReport }) {
  const [filter, set] = useState<'all' | 'differences' | 'failed'>('all')
  const [selected, open] = useState<number>()
  const rows = row.results
    .map((result, i) => ({ result, sample: row.spec.cases[i], i }))
    .filter(
      ({ result: r }) =>
        filter === 'all' ||
        (filter === 'differences'
          ? ['improved', 'regression'].includes(r.change)
          : r.candidate.passed === false),
    )
  return (
    <section className="panel ev-table">
      <header className="panel-head wrap">
        <h2>
          <ListChecks size={17} />
          逐项判分{' '}
          <span className="badge gray">
            {rows.length} / {row.count}
          </span>
        </h2>
        <span className="spacer" />
        <div className="segmented" role="group" aria-label="筛选会话用例">
          {(
            [
              ['all', '全部'],
              ['differences', '结论变化'],
              ['failed', '候选未通过'],
            ] as const
          ).map(([key, label]) => (
            <button key={key} aria-pressed={filter === key} onClick={() => set(key)}>
              {label}
            </button>
          ))}
        </div>
      </header>
      {!rows.length ? (
        <Empty title="没有符合条件的用例" />
      ) : (
        <>
          <OutcomeMap
            open={open}
            pairs={rows.map(({ result, i }) => ({
              index: i,
              label: result.label,
              baseline: result.baseline.passed,
              candidate: result.candidate.passed,
            }))}
          />
          <div className="ev-thead">
            <span>场景 / 目标</span>
            <span>预期与约束</span>
            <span>基线 · v1</span>
            <span>候选 · v2</span>
            <span>变化</span>
            <span />
          </div>
          {rows.map(({ result: r, sample: c, i }) => {
            const count = Object.keys(c.output ?? {}).length
            const notes = [
              c.forbidden_tools?.length ? c.forbidden_tools.length + ' 个禁用工具' : '',
              count ? count + ' 个输出字段' : '',
              c.fault === 'lease_loss' ? '核对恢复事件' : c.fault === 'timeout_once' ? '核对重试事件' : '',
              c.max_spent != null ? '最多 ' + c.max_spent + ' 单位' : '',
            ]
              .filter(Boolean)
              .join(' · ')
            return (
              <button key={i} className="ev-tr" onClick={() => open(i)}>
                <div>
                  <b>{r.label}</b>
                  <small>
                    {title(r.target)} · {summarize(c)}
                  </small>
                </div>
                <div>
                  <span>{expected[c.expected]}</span>
                  <small>{notes || '核对终态与原因'}</small>
                </div>
                {[r.baseline, r.candidate].map((s) => (
                  <div key={s.id}>
                    <small className="ev-phone">{s.model}</small>
                    <Verdict value={s.passed} />
                    <small>
                      {s.spent} 单位 · {s.calls.length} 次调用
                    </small>
                  </div>
                ))}
                <span className={'badge ' + changeTone[r.change]}>{changeNames[r.change]}</span>
                <ArrowUpRight size={15} />
              </button>
            )
          })}
        </>
      )}
      {selected !== undefined && (
        <Explain
          result={row.results[selected]}
          sample={row.spec.cases[selected]}
          close={() => open(undefined)}
        />
      )}
    </section>
  )
}
export default function Report({ row }: { row: RuntimeExperimentReport }) {
  const { me, notify } = useWorkspace()
  const { act, busy, error } = useAction()
  const [stopping, confirm] = useState(false)
  const gate = row.gate
  const Icon = gate ? (gate.passed ? BadgeCheck : ShieldAlert) : Loader2
  const canStop = me.role === 'admin' || me.subject === row.submitter
  const stop = () =>
    void act(async () => {
      await request(endpoint + '/' + row.id + '/cancel', 'POST')
      confirm(false)
      notify('已取消尚未进入核验的分支')
      void refresh()
    })
  return (
    <>
      <div className="section-toolbar sl-top ev-report-tools">
        <a className="text-button muted" href={home}>
          <ArrowLeft size={14} />
          会话评估
        </a>
        <h2>评估报告</h2>
        <span className="spacer" />
        <button className="btn compact" onClick={() => exportJson(row.id + '-suite', row.spec)}>
          <Download size={14} />
          导出用例
        </button>
        <button className="btn compact" disabled={!gate} onClick={() => exportJson(row.id + '-report', row)}>
          <Download size={14} />
          导出报告
        </button>
        {gate && canSubmit(me.role) && (
          <a className="btn compact primary" href={home + '/repeat/' + row.id}>
            <RotateCcw size={14} />
            复用评估集
          </a>
        )}
        {!gate && canStop && (
          <button className="btn compact" onClick={() => confirm(true)}>
            <Square size={13} />
            取消评估
          </button>
        )}
      </div>
      <section className={'panel ev-report ' + (!gate ? 'working' : gate.passed ? 'pass' : 'fail')}>
        <header>
          <div className="ev-head-icon">
            <Icon size={25} className={!gate ? 'spin' : ''} />
          </div>
          <div>
            <span className="eyebrow">
              <span>
                {shortId(row.id)} · {clock(row.created_at, true)}
              </span>{' '}
              <span>· {row.submitter}</span>
            </span>
            <h2>{row.name}</h2>
          </div>
          <span className="spacer" />
          {gate ? (
            <div className="ev-outcome">
              <b>{gate.passed ? '达到验收门槛' : '未达验收门槛'}</b>
              <small>
                {row.total} 个分支 · {gate.improvements} 项改善 · {gate.regressions} 项退步
              </small>
            </div>
          ) : (
            <b aria-live="polite">
              已结束 {row.completed} / {row.total} 个分支
            </b>
          )}
        </header>
        {gate ? (
          <Meter gate={gate} total={row.count} />
        ) : (
          <div className="ev-progress">
            <progress value={row.completed} max={row.total} />
            <p>队列正在成对执行本地 v1 与 v2。离开页面后会继续运行，可从评估记录返回。</p>
          </div>
        )}
        <div className="ev-criteria">
          <span>候选通过率 ≥ {percent(row.spec.min_pass_bps ?? 10000)}</span>
          {row.spec.max_candidate_units != null && <span>总消耗 ≤ {row.spec.max_candidate_units} 单位</span>}
          <span>无退步或禁用提议</span>
          <span>无意外成功或中断</span>
        </div>
        {gate && !gate.passed && <Callout tone="warn">{gate.reasons.map(why).join('。')}。</Callout>}
      </section>
      <Rows row={row} />
      <section className="panel ev-audit">
        <header className="panel-head wrap">
          <h2>
            <Fingerprint size={17} />
            复验证据
          </h2>
          <span className="spacer" />
          <Verification row={row} />
          <a className="text-button" href={auditUrl(row.event)}>
            审计链 · #{row.event.sequence}
            <SquareArrowOutUpRight size={13} />
          </a>
        </header>
        <div>
          {[
            ['数据集', row.dataset_hash],
            ['提交指纹', row.fingerprint],
            ['报告摘要', row.report_hash],
          ].map(([name, value]) => (
            <div key={name} className="ev-row">
              <span>{name}</span>
              <code>{value ?? '等待执行结束'}</code>
              {value && <CopyButton label={'复制' + name} value={value} />}
            </div>
          ))}
        </div>
      </section>
      <p className="ev-footnote">
        <Clock3 size={14} />
        耗时包含调度、等待与重试。执行单位来自工具清单。结论仅适用于这组历史输入下的两种本地规划策略。
      </p>
      {stopping && (
        <Modal
          title="取消本次评估"
          onClose={() => {
            if (!busy) confirm(false)
          }}
        >
          <div className="modal-content">
            <p>尚未完成的分支将取消。正在核验的回执会完成核验。存在取消记录的评估不会通过门槛。</p>
            {error != null && <ErrorNote error={error} />}
          </div>
          <div className="modal-actions">
            <button className="btn" disabled={busy} onClick={() => confirm(false)}>
              继续评估
            </button>
            <button className="btn destructive" disabled={busy} onClick={stop}>
              确认取消评估
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
