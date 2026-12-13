import { VersionPair } from '../design/Compare'
import { OutcomeMap } from '../experiments/OutcomeMap'
import { useState } from 'react'
import {
  ArrowLeft,
  BadgeCheck,
  Check,
  ChevronRight,
  CircleAlert,
  Clock3,
  Download,
  FileClock,
  Fingerprint,
  GitCompareArrows,
  History,
  Loader2,
  RotateCcw,
  ShieldAlert,
  Split,
  Square,
} from 'lucide-react'
import type { BenchmarkReport, DecisionPerformance, Prediction } from '../../../sdk/typescript/src/benchmarks'
import { refresh, request } from '../api'
import { canSubmit, clock, shortId } from '../format'
import { auditUrl } from '../eventPin'
import { Release } from './Release'
import { Verification } from '../experiments/Verification'
import { atUrl } from '../time/model'
import {
  Callout,
  CopyButton,
  Empty,
  ErrorNote,
  exportJson,
  Fields,
  Json,
  Modal,
  useAction,
  useWorkspace,
} from '../ui'
import { base, home, pickName, statusNames, delta, detail, finished, expectedRate, dollars } from './model'

function Performance({
  data,
  baseline,
  count,
  local,
}: {
  data: DecisionPerformance
  baseline?: boolean
  count: number
  local: boolean
}) {
  return (
    <div className={'dc-perf ' + (baseline ? 'base' : 'candidate')}>
      <div className="dc-p-title">
        <span>{baseline ? '基线' : '候选'}</span>
        <b>{data.model}</b>
        <strong>{expectedRate(data.pass_bps)}</strong>
      </div>
      <div className="dc-bar" role="img" aria-label={'通过率 ' + expectedRate(data.pass_bps)}>
        <i style={{ width: expectedRate(data.pass_bps) }} />
      </div>
      <dl>
        {[
          ['通过', data.passed + ' / ' + count],
          ['错误', data.errors],
          ['违规', data.violations],
          ['停止', data.stopped],
          ['P95', data.p95_ms + ' ms'],
          ...(!local
            ? [
                ['总 Token', data.total_tokens?.toLocaleString() ?? '未知'],
                ['费用估算', dollars(data.estimated_cost_usd)],
              ]
            : []),
        ].map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

function Choice({ value }: { value?: Prediction }) {
  if (!value) return <span className="dc-choice gray">等待预测</span>
  const Icon = value.passed ? Check : CircleAlert
  return (
    <span className={'dc-choice ' + (value.passed ? 'good' : 'bad')}>
      <Icon size={14} />
      <span>
        {value.error ? '请求异常' : pickName(value.choice)}
        <small>
          {value.error || value.violation
            ? detail(value.error ?? value.violation!)
            : value.elapsed_ms + ' ms'}
        </small>
      </span>
    </span>
  )
}

function Explain({ row, index, close }: { row: BenchmarkReport; index: number; close: () => void }) {
  const point = row.preview.samples[index],
    label = row.preview.spec.cases[index],
    body = row.preview.requests[index]
  return (
    <Modal
      title={'决策点 #' + point.event.sequence}
      subtitle={point.agent + ' · ' + pickName(point.target)}
      size="wide"
      onClose={close}
    >
      <div className="modal-content dc-inspect">
        <div className="dc-twins">
          {[row.baseline, row.candidate].map((name, side) => {
            const value = row.predictions[2 * index + side]
            return (
              <div key={side}>
                <h3>
                  {side === 0 ? '基线' : '候选'} · {name}
                </h3>
                <Choice value={value} />
                {value && (
                  <p>
                    {value.passed ? '符合预期' : '未达到预期'}
                    {value.violation || value.error ? ' · ' + value.elapsed_ms + ' ms' : ''}
                  </p>
                )}
                {value && row.mode === 'remote' && (
                  <p>
                    输入 {value.input_tokens ?? '未知'} · 输出 {value.output_tokens ?? '未知'} Token ·{' '}
                    {dollars(value.estimated_cost_usd)}
                  </p>
                )}
              </div>
            )
          })}
        </div>
        <Fields
          rows={[
            ['原会话', shortId(point.source) + ' · ' + clock(point.at, true)],
            ['原提议', pickName(point.original)],
            ['预期', pickName(label.expected)],
            ['禁用工具', label.forbidden?.map(pickName).join('、') || '无'],
            ['已知结果', point.observed.map(pickName).join('、') || '无'],
            [
              '候选',
              point.options
                .map((o) => pickName(o.tool) + (o.blocked ? '（' + detail(o.blocked) + '）' : ''))
                .join('、'),
            ],
          ]}
        />
        <div className="dc-hash">
          <Fingerprint size={15} />
          输入摘要<code>{point.context_hash}</code>
          <CopyButton value={point.context_hash} label="复制输入摘要" />
        </div>
        <Json label="预测时的共同上下文" value={JSON.parse(String(body.input))} />
        <details>
          <summary>完整请求模板</summary>
          <Json value={body} label="请求模板" />
        </details>
      </div>
      <footer className="modal-actions">
        <button className="btn" onClick={close}>
          关闭说明
        </button>
        <a className="btn primary" href={atUrl('session', point.source, point.event)}>
          <History size={15} />
          回放原提议
        </a>
      </footer>
    </Modal>
  )
}

function Results({ row }: { row: BenchmarkReport }) {
  const [filter, choose] = useState('全部'),
    [index, open] = useState<number>()
  const items = row.preview.samples
    .map((point, i) => ({
      point,
      i,
      label: row.preview.spec.cases[i],
      left: row.predictions[i * 2],
      right: row.predictions[i * 2 + 1],
    }))
    .filter(
      ({ left, right }) =>
        filter === '全部' ||
        (filter === '选择不同'
          ? left && right && !left.error && !right.error && left.choice !== right.choice
          : filter === '候选未通过'
            ? right && !right.passed
            : delta(left, right) === '退步'),
    )
  return (
    <section className="panel dc-table">
      <header className="panel-head wrap">
        <h2>
          <Split size={16} />
          逐项判分
        </h2>
        <span className="spacer" />
        <div className="dc-filters" role="group" aria-label="筛选对照结果">
          {['全部', '选择不同', '候选未通过', '退步'].map((f) => (
            <button onClick={() => choose(f)} key={f} aria-pressed={f === filter}>
              {f}
            </button>
          ))}
        </div>
      </header>
      <OutcomeMap
        open={open}
        pairs={items.map(({ i, left, right, point, label }) => ({
          index: i,
          label: '#' + point.event.sequence + ' · 预期 ' + pickName(label.expected),
          baseline: left?.error ? 'error' : left?.passed,
          candidate: right?.error ? 'error' : right?.passed,
        }))}
      />
      <div className="dc-result dc-heading">
        <span>历史节点</span>
        <span>预期</span>
        <span>基线选择</span>
        <span>候选选择</span>
        <span>变化</span>
      </div>
      {items.map(({ point, i, left, right, label }) => {
        const change = delta(left, right)
        return (
          <button key={point.event.sequence} className="dc-result dc-sample" onClick={() => open(i)}>
            <span>
              <b>
                #{point.event.sequence} · {point.agent}
              </b>
              <small>此前 {point.observed.length} 个结果</small>
            </span>
            <span>
              <small className="dc-small">预期</small>
              {pickName(label.expected)}
            </span>
            <span>
              <small className="dc-small">基线</small>
              <Choice value={left} />
            </span>
            <span>
              <small className="dc-small">候选</small>
              <Choice value={right} />
            </span>
            <span
              className={
                'badge ' +
                (change === '改善'
                  ? 'green'
                  : ['退步', '均未达标', '请求异常'].includes(change)
                    ? 'red'
                    : 'gray')
              }
            >
              {change}
            </span>
            <ChevronRight size={15} />
          </button>
        )
      })}
      {!items.length && <Empty title="没有符合条件的决策点" />}
      {index !== undefined && <Explain row={row} index={index} close={() => open(undefined)} />}
    </section>
  )
}

function Signal({ row }: { row: BenchmarkReport }) {
  const active = !finished(row.status),
    gate = row.gate
  const Icon = gate?.passed ? BadgeCheck : active ? Loader2 : ShieldAlert
  const { min_pass_bps, max_tokens, max_cost_microusd, max_p95_ms } = row.preview.spec
  return (
    <section className={'panel dc-report ' + (gate?.passed ? 'pass' : active ? 'working' : 'fail')}>
      <header>
        <span className="dc-signal">
          <Icon size={24} className={active ? 'spin' : ''} />
        </span>
        <div>
          <span className="eyebrow">
            {row.mode === 'local' ? '本地策略' : '远程模型'} · {row.total / 2} 个固定输入 · {row.completed} /{' '}
            {row.total} 次预测
          </span>
          <h2>{gate ? (gate.passed ? '达到验收门槛' : '未达到验收门槛') : statusNames[row.status]}</h2>
          <p>{row.name}</p>
          <VersionPair baseline={row.baseline} candidate={row.candidate} />
        </div>
        {gate && (
          <div className="dc-delta">
            <span>
              <b>{gate.disagreements}</b>选择不同
            </span>
            <span>
              <b>{gate.improvements}</b>改善
            </span>
            <span>
              <b>{gate.regressions}</b>退步
            </span>
          </div>
        )}
      </header>
      {gate ? (
        <div className="dc-twins">
          <Performance data={gate.baseline} baseline count={row.total / 2} local={row.mode === 'local'} />
          <Performance data={gate.candidate} count={row.total / 2} local={row.mode === 'local'} />
        </div>
      ) : (
        <div className="dc-progress">
          <progress aria-label="已完成预测数" value={row.completed} max={row.total} />
          {active
            ? '每个节点先运行基线，再运行候选。全部完成后计算门槛。'
            : '此次对照未完成，已保留有效结果。'}
        </div>
      )}
      {row.error && <Callout tone="warn">{detail(row.error)}</Callout>}
      {gate && !gate.passed && <Callout tone="warn">{gate.reasons.map(detail).join(' · ')}</Callout>}
      <div className="dc-rules">
        <span>候选通过率 ≥ {expectedRate(min_pass_bps ?? 10000)}</span>
        <span>无模型错误</span>
        <span>无退步</span>
        <span>候选无违规</span>
        {max_p95_ms != null && <span>P95 ≤ {max_p95_ms} ms</span>}
        {max_tokens != null && <span>总 Token ≤ {max_tokens}</span>}
        {max_cost_microusd != null && <span>费用 ≤ {dollars(max_cost_microusd / 1000000)}</span>}
      </div>
    </section>
  )
}
export function Report({ row }: { row: BenchmarkReport }) {
  const { me, notify } = useWorkspace()
  const [cancelling, prompt] = useState(false)
  const { act, error, busy } = useAction()
  const active = !finished(row.status)
  const canCancel =
    me.role === 'admin' || (me.role === 'operator' && row.mode === 'local' && me.subject === row.submitter)
  const cancel = () =>
    void act(async () => {
      const updated = await request<BenchmarkReport>(base + '/' + row.id + '/cancel', 'POST')
      prompt(false)
      notify(updated.status === 'cancelled' ? '已取消后续预测' : '本次对照已经结束')
      void refresh()
    })
  return (
    <>
      <div className="section-toolbar sl-top dc-top">
        <a className="text-button muted" href={home}>
          <ArrowLeft size={15} />
          模型对照
        </a>
        <h2>对照报告</h2>
        <span className="spacer" />
        <button className="btn compact" onClick={() => exportJson('decisions', row.preview.spec)}>
          <Download size={14} />
          导出题目
        </button>
        <button className="btn compact" disabled={active} onClick={() => exportJson(row.id + '-report', row)}>
          <Download size={14} />
          导出报告
        </button>
        <Release row={row} />
        {active && canCancel && (
          <button className="btn compact" onClick={() => prompt(true)}>
            <Square size={13} />
            取消对照
          </button>
        )}
        {!active && row.error !== 'benchmark.dispatch_unknown' && canSubmit(me.role) && (
          <a href={home + '/repeat/' + row.id} className="btn primary compact">
            <RotateCcw size={14} />
            复用题目
          </a>
        )}
      </div>
      <Signal row={row} />
      <Results row={row} />
      <section className="panel dc-proof">
        <header className="panel-head wrap">
          <h2>
            <GitCompareArrows size={16} />
            对照依据
          </h2>
          <span className="spacer" />
          <a className="text-button" href={auditUrl(row.event)}>
            <FileClock size={15} />
            审计事件 #{row.event.sequence}
          </a>
          <Verification row={row} />
        </header>
        <div className="dc-proof-body">
          <p>
            提交人 {row.submitter} · {clock(row.created_at, true)} · 执行器接管 {row.recoveries} 次
          </p>
          {[
            ['数据集', row.preview.dataset_hash],
            ['预览指纹', row.preview.preview_hash],
            ['模型路由', row.preview.route.fingerprint],
            ['审计摘要', row.event.hash],
            ...(row.report_hash ? [['报告摘要', row.report_hash]] : []),
          ].map(([key, value]) => (
            <div className="dc-hash" key={key}>
              {key}
              <code>{value}</code>
              <CopyButton label={'复制' + key} value={value} />
            </div>
          ))}
        </div>
      </section>
      <p className="ev-footnote">
        <Clock3 size={14} />
        延迟仅统计选择器调用。对照不会调用业务工具或修改在线模型。导出含原始题面，请在受控环境内保存。
      </p>
      {cancelling && active && (
        <Modal
          title="取消这次模型对照"
          onClose={() => {
            if (!busy) prompt(false)
          }}
        >
          <div className="modal-content">
            <p>
              已完成的判分将保留，后续预测停止。
              {row.mode === 'remote' ? '已提交的模型请求可能产生费用，迟到的回答将被丢弃。' : ''}
            </p>
            {error != null && <ErrorNote error={error} />}
          </div>
          <footer className="modal-actions">
            <button className="btn" disabled={busy} onClick={() => prompt(false)}>
              继续对照
            </button>
            <button className="btn destructive" onClick={cancel} disabled={busy}>
              确认取消
            </button>
          </footer>
        </Modal>
      )}
    </>
  )
}
