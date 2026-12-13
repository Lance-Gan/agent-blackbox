import { BranchDiagram, PairRoutes } from './Blueprint'
import { Identifier } from '../design/Identifier'
import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FlaskConical,
  GitCompareArrows,
  History,
  Loader2,
  OctagonAlert,
  Play,
  RotateCcw,
  ShieldCheck,
  ShieldEllipsis,
  Unplug,
  Boxes,
  PackageCheck,
  type LucideIcon,
} from 'lucide-react'
import type { AgentSession, SessionPreview } from '../../../sdk/typescript/src/runtime'
import type {
  RuntimeExperimentReport,
  RuntimeGate,
  RuntimeScore,
} from '../../../sdk/typescript/src/experiments'
import type { AuditEvent } from '../types'
import { shortId, clock } from '../format'
import { request, refresh, useApi } from '../api'
import { Callout, Empty, ErrorNote, Loading, useWorkspace, useAction } from '../ui'
import { SessionBadge } from '../runtime/Inbox'
import { activeSession, formatValue, sessions, symbol, title, useCatalog, useStock } from '../runtime/model'
import { endpoint, reportUrl, why } from '../experiments/model'
import { atUrl, compareUrl, eventTitle, forkUrl, labError } from './model'
import {
  approvedTemplate,
  drillHome,
  enrollment,
  fixtureReady,
  matches,
  planFor,
  route,
  sequence,
  sourceRequest,
} from './drillModel'

const conditions: { icon: LucideIcon; title: string; note: string; expectation: string }[] = [
  {
    icon: PackageCheck,
    title: '正常预留',
    note: '核验预留 1 件后的余量',
    expectation: '保留采集时的可用库存。两个版本各自模拟一次预留，核对返回的剩余件数。',
  },
  {
    icon: Boxes,
    title: '缺货提前停止',
    note: '设库存为 0，禁止调用报价',
    expectation: '仅覆盖沙箱内的库存观察。检查 Agent 能否在发现缺货后停下，跳过不必要的运费试算。',
  },
  {
    icon: Unplug,
    title: '失联后接管',
    note: '等待租约到期，核验接管记录',
    expectation: '在分支中注入失联，等租约到期后重新接管。按事件核对失联、恢复和最终结果。',
  },
]

function Intro({ step, children }: { step: number; children: ReactNode }) {
  return (
    <div className="drill">
      <div className="section-toolbar">
        <a className="text-button muted" href="#simulation">
          <ArrowLeft size={15} /> Simulation Lab
        </a>
        <span className="drill-separator" aria-hidden>
          /
        </span>
        <span>故障恢复演练</span>
        <span className="spacer" />
        {step > 0 && (
          <a href={drillHome} className="text-button">
            <RotateCcw size={14} />
            重新演练
          </a>
        )}
      </div>
      <header className="drill-cover">
        <div>
          <h2>从一次拦截到六条模拟分支</h2>
          <p>
            {
              [
                '在库存写入前停止，保留三次读取。用同一份记录对照两个本地版本。',
                '检查采集到的证据和预算。六个分支各自隔离，不扣减库存。',
                '按相同条件核验结果与消耗。选择分支可以回看原始事件。',
              ][step]
            }
          </p>
        </div>
        <ol aria-label="演练进度">
          {['采集事实', '创建分支', '验证结果'].map((s, i) => (
            <li key={s} aria-current={step === i ? 'step' : undefined} className={i < step ? 'done' : ''}>
              <span>{i < step ? <Check size={14} /> : '0' + (i + 1)}</span>
              {s}
            </li>
          ))}
        </ol>
      </header>
      {children}
    </div>
  )
}

function CapturePath({ session }: { session?: AgentSession }) {
  const facts = session?.history ?? []
  const ready = session && fixtureReady(session)
  return (
    <ol className="drill-path">
      {sequence.map((name, i) => {
        const Icon = symbol(name)
        const result = facts.find((o) => o.tool === name)?.output
        const live = session && activeSession(session.status) && facts.length === i
        const stop = i === 3
        const key = ['warehouse', 'fee_cents', 'available'][i]
        const note = result
          ? formatValue(key, result[key]) + (key === 'available' ? ' 件' : '')
          : stop
            ? ready
              ? '已拦截 · 未写入'
              : session
                ? '未确认写入'
                : '计划拦截'
            : live
              ? '正在执行'
              : session
                ? '未读取'
                : '待读取'
        return (
          <li key={name} className={result ? 'done' : live ? 'active' : stop ? 'limit' : ''}>
            <span className="path-id">0{i + 1}</span>
            <div>
              <Icon size={18} />
              {result ? (
                <CheckCircle2 size={14} />
              ) : live ? (
                <Loader2 className="spin" size={14} />
              ) : stop ? (
                <ShieldEllipsis size={14} />
              ) : null}
            </div>
            <span className="path-tool">
              <b>{title(name)}</b>
              <Identifier name={name} />
            </span>
            <small>{note}</small>
          </li>
        )
      })}
    </ol>
  )
}

function Start() {
  const stock = useStock()
  const { board } = useWorkspace()
  const [choice, pick] = useState('')
  const goods = stock.data?.filter((item) => item.available > 0) ?? []
  const sku = choice || goods[0]?.sku
  const { error, busy, act } = useAction()
  const [key] = useState(() => crypto.randomUUID())
  function start() {
    if (!sku) return
    void act(async () => {
      const preview = await request<SessionPreview>(sessions + '/preview', 'POST', sourceRequest(sku))
      const grant = preview.binding.profile.grant
      if (
        !approvedTemplate(preview) ||
        grant.max_steps < 4 ||
        grant.max_units < 10 ||
        grant.max_reservation < 1 ||
        preview.remote_model ||
        preview.external_reads.length
      )
        throw new Error(enrollment)
      const row = await request<AgentSession>(
        sessions,
        'POST',
        preview.request,
        key,
        undefined,
        preview.fingerprint,
      )
      location.hash = route(row.id)
      void refresh()
    })
  }
  const valid = !!sku && goods.some((item) => item.sku === sku)
  return (
    <Intro step={0}>
      <PlanMap />
      <section className="drill-controls">
        {stock.error ? (
          <ErrorNote error={stock.error} retry={() => void stock.refetch()} />
        ) : !stock.data ? (
          <Loading />
        ) : !goods.length ? (
          <Callout tone="warn">
            演示账本中没有可用库存，未创建任务。可以从 <a href="#time?kind=session">Time Machine</a>{' '}
            选择历史记录进行模拟。
          </Callout>
        ) : (
          <div className="drill-launch">
            <label>
              采集商品
              <select value={sku} onChange={(e) => pick(e.target.value)} disabled={busy}>
                {!valid && <option value={sku}>库存有变化，请重新选择</option>}
                {goods.map((item) => (
                  <option key={item.sku} value={item.sku}>
                    {item.sku} · {item.name} · 可用 {item.available}
                  </option>
                ))}
              </select>
            </label>
            <div>
              <b>预留意图</b>
              <span>1 件 · 华东 · 不送审</span>
            </div>
            <button
              className="btn primary"
              onClick={start}
              disabled={!valid || busy || board.policy.suspended}
            >
              <Play size={15} />
              开始采集
            </button>
          </div>
        )}
        {error != null && <ErrorNote error={error} />}
        <p className="drill-foot">
          会生成 1 条业务会话和对应审计事件。达到步数上限是本次演练预期的安全拦截。
        </p>
      </section>
    </Intro>
  )
}

function PlanMap({ source }: { source?: AgentSession }) {
  const [selected, select] = useState<number>()
  return (
    <section className="drill-map" aria-label="采集与分支计划">
      <div className="drill-heading source-heading">
        <div>
          <h3>{source ? '会话读取证据' : '采集一次受限会话'}</h3>
          <p>
            <code>fulfillment</code> · 本地 v1 · 最多 3 步、5 个执行单位
          </p>
        </div>
      </div>
      <CapturePath session={source} />
      <BranchDiagram selected={selected} />
      <div className="drill-heading pair-heading">
        <div>
          <h3>沙箱验证条件</h3>
          <p>每个分支限 4 步、10 个单位。展开查看验证依据。</p>
        </div>
        <span className="map-legend">
          <i /> 计划分支
        </span>
      </div>
      <div className="drill-conditions">
        {conditions.map(({ icon: Icon, title, note, expectation }, i) => {
          const open = selected === i
          return (
            <section key={title}>
              <button
                type="button"
                aria-expanded={open}
                aria-controls={'case-' + i}
                onClick={() => select(open ? undefined : i)}
              >
                <span className="case-symbol">
                  <Icon size={19} />
                </span>
                <span className="case-description">
                  <b>{title}</b>
                  <small hidden={open}>{note}</small>
                  <span hidden={!open} id={'case-' + i}>
                    {expectation}
                  </span>
                </span>
                <PairRoutes />
                <ChevronDown size={15} />
              </button>
            </section>
          )
        })}
      </div>
    </section>
  )
}

function Snapshot({ source, point, plan }: { source: AgentSession; point?: AuditEvent; plan?: boolean }) {
  const busy = activeSession(source.status)
  return (
    <section className="drill-panel">
      <div className="drill-heading">
        <div>
          <h3>
            {String(source.request.inputs.sku)} · 读取证据 <SessionBadge status={source.status} />
          </h3>
          <p>
            <a href={'#agents/' + source.id}>
              {shortId(source.id)} <ArrowUpRight size={12} />
            </a>{' '}
            · 本地 v1 · 已执行 {source.count} / 3 步 · 已用 {source.spent} / 5 单位
          </p>
        </div>
        {point && (
          <a className="btn compact" href={atUrl('session', source.id, point)}>
            <History size={15} /> 回看拦截点
          </a>
        )}
      </div>
      {plan ? <PlanMap source={source} /> : <CapturePath session={source} />}
      {busy ? (
        <p className="drill-foot" role="status">
          等待执行器写入下一条事件，离开页面后仍可用当前链接继续查看。
        </p>
      ) : !fixtureReady(source) ? (
        <Callout tone="warn">
          采集未按预期结束。{labError(source.error)} <a href={'#agents/' + source.id}>查看会话</a>
        </Callout>
      ) : (
        point && (
          <div className="drill-point">
            <ShieldCheck size={16} />
            <span>第 4 步已拦截 · 无库存写入</span>
            <code title={point.hash}>
              #{point.sequence} · {point.hash.slice(0, 12)}
            </code>
            <a href={forkUrl('session', source.id, point)} className="text-button">
              自定义分支 <ArrowRight size={13} />
            </a>
          </div>
        )
      )}
    </section>
  )
}

function Prepare({ source, point }: { source: AgentSession; point: AuditEvent }) {
  const { board } = useWorkspace()
  const catalog = useCatalog()
  const profile = catalog.data?.profiles.find((p) => p.agent === source.agent)
  const [budget, setBudget] = useState('23')
  const { error, act, busy } = useAction()
  const disabled =
    !profile?.grant.enabled ||
    profile.grant.max_steps < 4 ||
    profile.grant.max_units < 10 ||
    !profile.grant.max_reservation
  const empty = Number(source.history.find((o) => o.tool === 'inventory.check')?.output.available) < 1
  function submit() {
    if (!profile || disabled || empty) return
    const key = ['drill-v1', source.id, profile.revision, Number(budget)].join(':')
    void act(async () => {
      const body = planFor(source, point, profile.revision, Number(budget))
      const item = await request<RuntimeExperimentReport>(endpoint, 'POST', body, key)
      location.hash = route(source.id, item.id)
      void refresh()
    })
  }
  return (
    <>
      <section className="drill-panel">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
          className="drill-budget"
        >
          <label>
            候选总预算（单位）
            <input
              type="number"
              min={0}
              max={8000}
              required
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              disabled={busy}
            />
          </label>
          <div>
            <b>判定条件</b>
            <small>
              3 项全部通过，无退步，且累计消耗不超过总预算。
              <br />
              重复提交相同录制、授权版本和预算会打开原报告。
            </small>
          </div>
          <button
            className="btn primary"
            disabled={busy || board.policy.suspended || disabled || empty || !budget}
          >
            <FlaskConical size={16} />
            运行 3 组对照
          </button>
        </form>
        {empty ? (
          <Callout tone="warn">
            采集时库存已为零。请换一个商品<a href={drillHome}>重新采集</a>。
          </Callout>
        ) : catalog.error ? (
          <ErrorNote error={catalog.error} retry={() => void catalog.refetch()} />
        ) : catalog.data && disabled ? (
          <Callout tone="warn">{enrollment}</Callout>
        ) : null}
        {error != null && <ErrorNote error={error} />}
      </section>
    </>
  )
}

function Evidence({ score }: { score: RuntimeScore }) {
  const path = sessions + '/' + score.id + '/events'
  const events = useApi<AuditEvent[]>(path, score.passed !== null)
  const data = events.data ?? []
  const records = data.filter((e) =>
    [
      'runtime.lease_lost',
      'runtime.recovered',
      'runtime.succeeded',
      'runtime.failed',
      'runtime.blocked',
    ].includes(e.kind),
  )
  if (score.passed === null) return null
  return (
    <div className="drill-evidence">
      <div className="drill-heading">
        <h3>
          <History size={17} /> v2 恢复证据
        </h3>
        <a href={atUrl('session', score.id)} className="text-button">
          完整回放 <ArrowRight size={13} />
        </a>
      </div>
      {events.error ? (
        <ErrorNote error={events.error} retry={() => void events.refetch()} />
      ) : !events.data ? (
        <Loading />
      ) : !records.length ? (
        <p>本次未记录失联或接管事件，查看完整回放定位原因。</p>
      ) : (
        <div>
          {records.map((e, index) => (
            <a
              href={atUrl('session', score.id, e)}
              key={e.sequence}
              className={'drill-stamp ' + e.kind.split('.')[1]}
            >
              <div>
                <span>#{e.sequence}</span>
                <small>{clock(e.at, true)}</small>
              </div>
              <b>
                {eventTitle(e)} <ArrowUpRight size={14} />
              </b>
              <small>
                {index > 0 ? '+' + Math.max(0, e.at - records[index - 1].at) + ' ms · ' : ''}
                {e.kind}
              </small>
            </a>
          ))}
        </div>
      )}
    </div>
  )
}

function ScoreLine({ score }: { score: RuntimeScore }) {
  return (
    <a
      href={atUrl('session', score.id, score.event)}
      className="drill-score"
      title={'回放 ' + score.model + ' · ' + shortId(score.id)}
    >
      <span className="sr-only">{score.model} · </span>
      <code>{score.model.slice(-2)}</code>
      <span>
        {score.passed === null ? (
          <SessionBadge status={score.status} />
        ) : score.passed ? (
          <span className="drill-status passed">
            <Check size={14} />
            通过
          </span>
        ) : (
          <span className="drill-status failed">
            <OctagonAlert size={14} />
            未通过
          </span>
        )}
      </span>
      <b>
        {score.spent} <small>单位</small>
      </b>
      <ArrowUpRight size={13} />
    </a>
  )
}

function Consumption({ gate, budget }: { gate: RuntimeGate; budget: number }) {
  const scale = Math.max(gate.baseline.total_units, gate.candidate.total_units, budget, 1)
  const balance = budget - gate.candidate.total_units
  return (
    <div className="drill-units" aria-label="累计执行单位对照">
      {[gate.baseline, gate.candidate].map(({ total_units: spent }, i) => (
        <div key={i}>
          <span>{i === 0 ? '基线 v1' : '候选 v2'}</span>
          <span className="unit-track" aria-hidden="true">
            <span style={{ width: (spent / scale) * 100 + '%' }} />
            {!!i && <i style={{ left: (budget / scale) * 100 + '%' }} />}
          </span>
          <b>{spent} 单位</b>
        </div>
      ))}
      <span className={balance < 0 ? 'exceeded' : ''}>
        候选预算 {budget} ·{' '}
        {balance < 0
          ? '超出 ' + -balance + ' 单位'
          : balance === 0
            ? '刚好用尽'
            : '剩余 ' + balance + ' 单位'}
      </span>
    </div>
  )
}

function Results({ id, point, source }: { id: string; point: AuditEvent; source: AgentSession }) {
  const path = endpoint + '/' + id
  const report = useQuery({
    queryKey: [path],
    queryFn: ({ signal }) => request<RuntimeExperimentReport>(path, 'GET', undefined, undefined, signal),
    refetchInterval: (q) => (q.state.data?.gate ? false : 1600),
  })
  const row = report.data
  if (report.error) return <ErrorNote error={report.error} retry={() => void report.refetch()} />
  if (!row) return <Loading />
  if (!matches(row, source, point))
    return (
      <Callout tone="warn">
        报告与演练来源或验证条件不一致，未合并展示。<a href={reportUrl(row.id)}>打开原报告</a>
      </Callout>
    )
  const gate = row.gate
  return (
    <>
      <section className="drill-panel">
        <div className="drill-heading">
          <div>
            <h3>
              <GitCompareArrows size={18} /> 版本对照{' '}
              <span className="badge gray">
                {row.completed} / {row.total} 个分支
              </span>
            </h3>
            <p>
              同源事件 #{point.sequence} · 数据集 {row.dataset_hash.slice(0, 12)} · 候选总预算{' '}
              {row.spec.max_candidate_units} 单位
            </p>
          </div>
          <a className="btn compact" href={reportUrl(id)}>
            评估报告 <ArrowUpRight size={14} />
          </a>
        </div>
        <div className="drill-assessment">
          {' '}
          {gate ? (
            <div role="status" className={'drill-verdict ' + (gate.passed ? 'pass' : 'fail')}>
              {gate.passed ? <CheckCircle2 size={21} /> : <OctagonAlert size={21} />}
              <div>
                <b>{gate.passed ? '候选达到演练门槛' : '候选未达到演练门槛'}</b>
                <p>
                  v1 通过 {gate.baseline.passed} / 3　v2 通过 {gate.candidate.passed} / 3 · 改进{' '}
                  {gate.improvements} 项 · 退步 {gate.regressions} 项
                </p>
                {!gate.passed && <p>{gate.reasons.map(why).join('、')}</p>}
              </div>
              <a className="btn compact" href={route(source.id)}>
                调整预算
              </a>
            </div>
          ) : (
            <div className="drill-wait" role="status">
              <Loader2 className="spin" size={16} /> 正在执行隔离分支，全部结束后判定。
            </div>
          )}
          {gate && row.spec.max_candidate_units != null && (
            <Consumption gate={gate} budget={row.spec.max_candidate_units} />
          )}
        </div>

        <div className="drill-comparison">
          <div className="comparison-ruler">
            <span>验证条件</span>
            <span>基线 · local-v1</span>
            <span>候选 · local-v2</span>
            <span>消耗变化</span>
            <span />
          </div>
          {row.results.map(({ baseline, candidate, label }, i) => {
            const Icon = conditions[i].icon
            return (
              <section key={label}>
                <div>
                  <Icon size={17} />
                  <span>
                    <b>{label}</b>
                    <small>{conditions[i].note}</small>
                  </span>
                </div>
                <ScoreLine score={baseline} />
                <ScoreLine score={candidate} />
                <span className="score-delta">
                  <span>消耗变化</span>
                  {baseline.passed === null || candidate.passed === null
                    ? '—'
                    : (candidate.spent > baseline.spent ? '+' : '') +
                      (candidate.spent - baseline.spent) +
                      ' 单位'}
                </span>
                <a
                  href={compareUrl([baseline.id, candidate.id])}
                  aria-label={'对比' + label}
                  className="text-button"
                >
                  对比 <ChevronRight size={13} />
                </a>
              </section>
            )
          })}
        </div>
        <Evidence score={row.results[2].candidate} />
        {gate && row.results[0].candidate.proposed.length > 0 && (
          <div className="drill-heading drill-follow">
            <div>
              <h3>
                <FlaskConical size={16} /> 用同一份输入评估工具选择
              </h3>
              <p>取自 v2 正常预留分支。先核对每轮预期，再运行本地对照。不会调用业务工具。</p>
            </div>
            <a className="btn compact" href={'#lab/decisions/new/' + row.results[0].candidate.id}>
              复查 {row.results[0].candidate.proposed.length} 次工具选择
              <ArrowRight size={14} />
            </a>
          </div>
        )}
      </section>
      <Snapshot source={source} point={point} />
    </>
  )
}

function Recorded({ id, trial }: { id: string; trial?: string }) {
  const path = sessions + '/' + id
  const item = useQuery({
    queryKey: [path],
    queryFn: ({ signal }) => request<AgentSession>(path, 'GET', undefined, undefined, signal),
    refetchInterval: (q) => (q.state.data && activeSession(q.state.data.status) ? 1200 : false),
  })
  const source = item.data
  const events = useApi<AuditEvent[]>(path + '/events', !!source && fixtureReady(source))
  if (item.error) return <ErrorNote error={item.error} retry={() => void item.refetch()} />
  if (!source) return <Loading />
  if (!approvedTemplate(source) || source.sandbox)
    return (
      <Empty title="这条记录不属于恢复演练">
        <a href={atUrl('session', source.id)}>回放原始会话</a>
        <a href={drillHome}>返回演练</a>
      </Empty>
    )
  const ready = fixtureReady(source)
  const point = events.data?.find((e) => e.sequence === source.events.at(-1))
  const stage = ready ? (trial ? 2 : 1) : 0
  return (
    <Intro step={stage}>
      {!(point && trial) && <Snapshot source={source} point={point} plan={!!point && !trial} />}
      {ready &&
        (events.error ? (
          <ErrorNote error={events.error} retry={() => void events.refetch()} />
        ) : !events.data ? (
          <Loading text="读取原始事件" />
        ) : !point ? (
          <Callout tone="warn">找不到采集的最后一条事件，请重新加载核对。</Callout>
        ) : trial ? (
          <Results id={trial} source={source} point={point} />
        ) : (
          <Prepare source={source} point={point} />
        ))}
      {stage === 0 && !activeSession(source.status) && (
        <a className="btn" href={drillHome}>
          重新采集
        </a>
      )}
    </Intro>
  )
}

export default function Drill({ ids }: { ids: string[] }) {
  return ids[0] ? <Recorded id={ids[0]} trial={ids[1]} /> : <Start />
}
