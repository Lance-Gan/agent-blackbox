import { useRef, useState } from 'react'
import { useQueries } from '@tanstack/react-query'
import {
  ArrowLeft,
  ArrowUpRight,
  ArrowRight,
  Braces,
  Check,
  ChevronRight,
  Copy,
  Download,
  FileClock,
  GitCompareArrows,
  Layers3,
  ListChecks,
  Loader2,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react'
import type { AgentSession, RuntimeProfile, Scalar, Port } from '../../../sdk/typescript/src/runtime'
import type {
  RuntimeCase,
  RuntimeExperimentSpec,
  RuntimeExperimentReport,
  ExpectedOutcome,
} from '../../../sdk/typescript/src/experiments'
import { refresh, request, useApi } from '../api'
import type { AuditEvent } from '../types'
import { faults, shortId } from '../format'
import { fields, sessions, title, useCatalog } from '../runtime/model'
import { atUrl, sessionAt } from '../time/model'
import { Callout, Empty, ErrorNote, Json, Loading, Modal, exportJson, useAction, useWorkspace } from '../ui'
import { endpoint, expected, home, partialOutput, reportUrl, shortFault, summarize } from './model'
import { Source } from './Source'

type Update = (patch: Partial<RuntimeCase>) => void
function NumberOption({
  label,
  value,
  max,
  min = 1,
  hint,
  change,
}: {
  label: string
  value?: number | null
  max: number
  min?: number
  hint: string
  change: (n: number | null) => void
}) {
  return (
    <label>
      {label}
      <input
        type="number"
        aria-label={label}
        value={value ?? ''}
        min={min}
        max={max}
        step="1"
        placeholder={hint}
        onChange={(e) => change(e.target.value === '' ? null : e.target.valueAsNumber)}
      />
    </label>
  )
}

function Assertion({
  field,
  port,
  active,
  value,
  set,
}: {
  field: string
  port: Port
  active: boolean
  value?: Scalar
  set: (v: Scalar | undefined) => void
}) {
  const name = fields[field] ?? field
  const fallback =
    port.kind === 'integer'
      ? Math.max(0, port.minimum ?? 0)
      : port.kind === 'boolean'
        ? false
        : (port.choices[0] ?? '')
  return (
    <div className="ev-assertion">
      <label>
        <input
          type="checkbox"
          checked={active}
          onChange={(e) => set(e.target.checked ? fallback : undefined)}
        />
        核对{name}
      </label>
      {active &&
        (port.kind === 'boolean' ? (
          <select
            aria-label={'预期' + name}
            value={String(value)}
            onChange={(e) => set(e.target.value === 'true')}
          >
            <option value="true">是</option>
            <option value="false">否</option>
          </select>
        ) : port.choices.length ? (
          <select aria-label={'预期' + name} value={String(value)} onChange={(e) => set(e.target.value)}>
            {port.choices.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        ) : (
          <input
            aria-label={'预期' + name}
            type={port.kind === 'integer' ? 'number' : 'text'}
            min={port.minimum ?? undefined}
            max={port.maximum ?? undefined}
            maxLength={240}
            required
            value={String(value)}
            onChange={(e) =>
              set(port.kind === 'integer' && e.target.value !== '' ? e.target.valueAsNumber : e.target.value)
            }
          />
        ))}
    </div>
  )
}

function CaseEditor({
  c,
  update,
  row,
  profile,
}: {
  c: RuntimeCase
  update: Update
  row: AgentSession
  profile?: RuntimeProfile
}) {
  const log = useApi<AuditEvent[]>(sessions + '/' + row.id + '/events')
  const index = log.data?.findIndex((e) => e.sequence === c.event.sequence && e.hash === c.event.hash) ?? -1
  const known = log.data && index >= 0 ? sessionAt(row, log.data.slice(0, index + 1)).history : []
  const facts = known.filter((h) => row.binding.tools.some((t) => t.name === h.tool && t.effect === 'read'))
  const specs = row.binding.tools
  const target = specs.find((t) => t.name === row.target)
  const reserve = row.target === 'inventory.reserve'
  const outputs = Object.entries(target?.outputs ?? {}).filter(([, port]) => port.kind !== 'session_id')
  const limits = row.binding.limits
  const missing = !profile?.grant.enabled
  const stale = profile && profile.revision !== c.revision
  const selectFault = (fault: RuntimeCase['fault']) => {
    const expectedOutcome =
      fault === 'verify_mismatch'
        ? 'simulation.receipt_mismatch'
        : fault === 'timeout_always'
          ? 'runtime.provider_unavailable'
          : c.expected === 'runtime.provider_unavailable' || c.expected === 'simulation.receipt_mismatch'
            ? 'verified'
            : c.expected
    update({ fault, expected: expectedOutcome, ...(expectedOutcome !== 'verified' ? { output: {} } : {}) })
  }
  const forbidden = c.forbidden_tools ?? []
  return (
    <div className="ev-case-body">
      <div className="ev-case-source">
        <FileClock size={18} />
        <div>
          <b>
            {title(row.target)} · {row.agent}
          </b>
          <small>
            {shortId(c.source)} · 授权 v{c.revision} · {row.objective}
          </small>
        </div>
        <a
          className="text-button"
          href={atUrl('session', c.source, c.event)}
          target="_blank"
          rel="noreferrer"
        >
          事件 #{c.event.sequence}
          <ArrowUpRight size={13} />
        </a>
      </div>
      {log.error ? (
        <ErrorNote error={log.error} retry={() => void log.refetch()} />
      ) : log.data && index < 0 ? (
        <Callout tone="warn">快照与当前会话记录不匹配，请重新选择。</Callout>
      ) : log.data && facts.length < specs.filter((t) => t.effect === 'read').length ? (
        <Callout>
          此快照仅记录了 {facts.map((f) => title(f.tool)).join('、')}。如果提议读取其他工具，沙箱会拦截。
        </Callout>
      ) : null}
      {missing ? (
        <Callout tone="warn">Agent 已停用，当前用例无法运行。</Callout>
      ) : stale ? (
        <Callout tone="warn">授权版本已改变，请从历史记录重新添加该用例。</Callout>
      ) : null}
      <div className="form-row">
        <label>
          用例名称
          <input
            required
            maxLength={50}
            value={c.label}
            onChange={(e) => update({ label: e.target.value })}
          />
        </label>
        <label>
          故障注入
          <select
            value={c.fault ?? 'none'}
            onChange={(e) => selectFault(e.target.value as RuntimeCase['fault'])}
          >
            {Object.keys(faults)
              .filter(
                (key) =>
                  key !== 'order_frozen' &&
                  (key !== 'verify_mismatch' ||
                    specs.some((t) => t.effect === 'write' && t.name === row.target)),
              )
              .map((key) => (
                <option key={key} value={key}>
                  {shortFault(key as RuntimeCase['fault'])}
                </option>
              ))}
          </select>
        </label>
      </div>
      <div className="ev-inputs">
        {facts.some((o) => o.tool === 'inventory.check') && (
          <NumberOption
            label="假设库存"
            value={c.available}
            min={0}
            max={1000000}
            change={(n) => update({ available: n })}
            hint="原始记录"
          />
        )}
        <NumberOption
          label="最大步数"
          value={c.max_steps}
          max={profile?.grant.max_steps ?? 16}
          hint={'原始 ' + limits.steps}
          change={(n) => update({ max_steps: n })}
        />
        <NumberOption
          label="执行单位上限"
          value={c.max_units}
          max={profile?.grant.max_units ?? 1000}
          hint={'原始 ' + limits.units}
          change={(n) => update({ max_units: n })}
        />
      </div>
      <div className="ev-divider">
        <ListChecks size={16} />
        通过条件
      </div>
      <div className="form-row">
        <label>
          预期结果
          <select
            value={c.expected}
            onChange={(e) => update({ expected: e.target.value as ExpectedOutcome, output: {} })}
          >
            {Object.entries(expected)
              .filter(
                ([key]) =>
                  (reserve || !['runtime.quantity_limit', 'runtime.stock_insufficient'].includes(key)) &&
                  (key !== 'simulation.receipt_mismatch' || c.fault === 'verify_mismatch') &&
                  (key !== 'runtime.provider_unavailable' || c.fault === 'timeout_always'),
              )
              .map(([key, label]) => (
                <option value={key} key={key}>
                  {label}
                </option>
              ))}
          </select>
        </label>
        <NumberOption
          label="验收消耗上限"
          value={c.max_spent}
          min={0}
          max={1000}
          hint="不限制"
          change={(n) => update({ max_spent: n })}
        />
      </div>
      <p className="ev-hint">执行预算会在调用前拦截。验收上限用于事后判分，不会改变执行路径。</p>
      <fieldset className="ev-forbid">
        <legend>不应提议的工具</legend>
        <div>
          {specs.map((t) => (
            <label key={t.name} className={forbidden.includes(t.name) ? 'checked' : ''}>
              <input
                type="checkbox"
                aria-label={'禁止提议' + title(t.name)}
                checked={forbidden.includes(t.name)}
                onChange={(e) =>
                  update({
                    forbidden_tools: e.target.checked
                      ? [...forbidden, t.name]
                      : forbidden.filter((n) => n !== t.name),
                  })
                }
              />
              {title(t.name)}
            </label>
          ))}
        </div>
      </fieldset>
      {c.expected === 'verified' && outputs.length > 0 && (
        <fieldset className="ev-fields">
          <legend>输出断言</legend>
          {outputs.map(([field, port]) => (
            <Assertion
              key={field}
              field={field}
              port={port}
              active={Object.hasOwn(c.output ?? {}, field)}
              value={c.output?.[field]}
              set={(v) => update({ output: partialOutput(c, field, v) })}
            />
          ))}
        </fieldset>
      )}
      {c.fault === 'lease_loss' && <Callout>需要留下租约恢复记录，且达到选定的预期结果。</Callout>}
      {c.fault === 'timeout_once' && <Callout>需要留下读取重试记录，且达到选定的预期结果。</Callout>}
    </div>
  )
}

function issue(
  spec: RuntimeExperimentSpec,
  sources: Map<string, AgentSession | undefined>,
  profiles: RuntimeProfile[],
) {
  if (!spec.name.trim() || spec.name.trim().length > 50) return '请填写 1–50 字的评估名称。'
  if (!spec.cases.length) return '先选择有读取结果的历史会话。'
  if (
    !Number.isInteger(spec.min_pass_bps) ||
    !spec.min_pass_bps ||
    spec.min_pass_bps > 10000 ||
    spec.min_pass_bps < 1
  )
    return '通过率应大于 0 且不超过 100%。'
  const labels = new Set<string>(),
    scenarios = new Set<string>()
  if (
    spec.max_candidate_units != null &&
    (!Number.isInteger(spec.max_candidate_units) ||
      spec.max_candidate_units < 0 ||
      spec.max_candidate_units > 8000)
  )
    return '总单位上限应为 0–8000 的整数。'
  for (const [i, c] of spec.cases.entries()) {
    const row = sources.get(c.source)
    const label = '用例 ' + (i + 1) + ' · '
    if (!row) return label + '正在核对来源'
    const profile = profiles.find((p) => p.agent === row.agent)
    if (!profile?.grant.enabled || profile.revision !== c.revision)
      return label + '请重新添加已变更授权的会话。'
    if (!c.label.trim() || c.label.trim().length > 50 || labels.has(c.label.trim()))
      return label + '名称不能为空或与其他用例重复。'
    labels.add(c.label.trim())
    const key = JSON.stringify([
      c.source,
      c.event.hash,
      c.available ?? null,
      c.fault ?? 'none',
      c.max_units ?? row.binding.limits.units,
      c.max_steps ?? row.binding.limits.steps,
    ])
    if (scenarios.has(key)) return label + '输入条件重复。修改故障、库存或执行预算。'
    scenarios.add(key)
    if (
      (c.max_spent != null && (!Number.isInteger(c.max_spent) || c.max_spent < 0 || c.max_spent > 1000)) ||
      (c.max_steps != null &&
        (!Number.isInteger(c.max_steps) || c.max_steps < 1 || c.max_steps > profile.grant.max_steps)) ||
      (c.max_units != null &&
        (!Number.isInteger(c.max_units) || c.max_units < 1 || c.max_units > profile.grant.max_units)) ||
      (c.available != null && (!Number.isInteger(c.available) || c.available < 0 || c.available > 1000000))
    )
      return label + '请核对库存和执行预算范围。'
    const fields = row.binding.tools.find((t) => t.name === row.target)?.outputs
    if (
      Object.entries(c.output ?? {}).some(([k, v]) => {
        const field = fields?.[k]
        if (!field) return true
        if (field.kind === 'integer')
          return (
            typeof v !== 'number' ||
            !Number.isSafeInteger(v) ||
            v < (field.minimum ?? Number.MIN_SAFE_INTEGER) ||
            v > (field.maximum ?? Number.MAX_SAFE_INTEGER)
          )
        return typeof v === 'string' && !v.trim()
      })
    )
      return label + '请填写有效的预期输出。'
  }
  return ''
}

export default function Composer({ initial, source }: { initial?: RuntimeExperimentSpec; source?: string }) {
  const { board, notify } = useWorkspace()
  const [cases, setCases] = useState<RuntimeCase[]>(initial?.cases ?? [])
  const [active, select] = useState(0)
  const [name, rename] = useState(initial?.name ?? '会话回归测试')
  const [rate, setRate] = useState(String((initial?.min_pass_bps ?? 10000) / 100))
  const [budget, setBudget] = useState(initial?.max_candidate_units ?? null)
  const [picker, open] = useState(!initial)
  const [direct, setDirect] = useState(source)
  const [inspect, show] = useState(false)
  const { act, busy, error } = useAction()
  const keys = useRef(new Map<string, string>())
  const ids = [...new Set(cases.map((c) => c.source))]
  const results = useQueries({
    queries: ids.map((id) => {
      const path = sessions + '/' + id
      return {
        queryKey: [path],
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          request<AgentSession>(path, 'GET', undefined, undefined, signal),
      }
    }),
  })
  const sources = new Map(ids.map((id, i) => [id, results[i].data]))
  const catalog = useCatalog()
  const profiles = catalog.data?.profiles ?? []
  const spec: RuntimeExperimentSpec = {
    name: name.trim(),
    cases: cases.map((c) => ({ ...c, label: c.label.trim() })),
    min_pass_bps: /^\d+(\.\d{1,2})?$/.test(rate) ? Math.round(Number(rate) * 100) : 0,
    max_candidate_units: budget,
  }
  const problem = board.policy.suspended ? '工作区已暂停执行。' : issue(spec, sources, profiles)
  const c = cases[active]
  const row = c && sources.get(c.source)
  function add(items: RuntimeCase[]) {
    if (items.length + cases.length > 8) return
    const labels = new Set(cases.map((c) => c.label))
    setCases([
      ...cases,
      ...items.map((item) => {
        let label = item.label
        let number = 2
        while (labels.has(label)) label = item.label.slice(0, 45) + ' ' + number++
        labels.add(label)
        return { ...item, label }
      }),
    ])
    select(cases.length)
    open(false)
    setDirect(undefined)
  }
  function remove(index: number) {
    setCases(cases.filter((_, i) => i !== index))
    select(Math.max(0, Math.min(index, cases.length - 2)))
  }
  function update(patch: Partial<RuntimeCase>) {
    setCases(cases.map((c, i) => (i === active ? { ...c, ...patch } : c)))
  }
  function submit() {
    if (problem || busy) return
    void act(async () => {
      const signature = JSON.stringify(spec)
      const key = keys.current.get(signature) ?? crypto.randomUUID()
      keys.current.set(signature, key)
      const locationBefore = location.hash
      const trial = await request<RuntimeExperimentReport>(endpoint, 'POST', spec, key)
      if (location.hash === locationBefore) location.hash = reportUrl(trial.id)
      notify('已提交 ' + cases.length + ' 组评估')
      void refresh()
    })
  }
  const close = () => {
    open(false)
    setDirect(undefined)
  }
  const sourceError = results.find((res) => res.error)
  return (
    <>
      <div className="section-toolbar sl-top">
        <a className="text-button muted" href={home}>
          <ArrowLeft size={14} />
          会话评估
        </a>
        <h2>配置回归集</h2>
        <span className="spacer" />
        <button className="btn compact" disabled={!cases.length} onClick={() => show(true)}>
          <Braces size={15} />
          查看清单
        </button>
        <button
          className="btn compact"
          disabled={!!problem}
          onClick={() => exportJson('blackbox-session-suite', spec)}
        >
          <Download size={15} />
          导出用例
        </button>
      </div>
      <div className="ev-editor">
        <div className="ev-sidebar">
          <section className="panel">
            <header className="panel-head">
              <h2>
                <Layers3 size={17} />
                回归用例
              </h2>
              <span className="spacer" />
              <span className="badge gray">{cases.length}/8</span>
            </header>
            <div className="ev-samples">
              {cases.map((c, i) => (
                <button key={i} aria-pressed={i === active} disabled={busy} onClick={() => select(i)}>
                  <span>{String(i + 1).padStart(2, '0')}</span>
                  <div>
                    <b>{c.label || '未命名用例'}</b>
                    <small>{summarize(c)}</small>
                  </div>
                  <ChevronRight size={15} />
                </button>
              ))}
              <button className="ev-add" disabled={busy || cases.length >= 8} onClick={() => open(true)}>
                <Plus size={15} />
                从会话添加
              </button>
            </div>
          </section>
          <section className="panel ev-threshold">
            <header className="panel-head">
              <h2>
                <ShieldCheck size={17} />
                验收门槛
              </h2>
            </header>
            <fieldset disabled={busy}>
              <label>
                评估名称
                <input required maxLength={50} value={name} onChange={(e) => rename(e.target.value)} />
              </label>
              <div className="ev-threshold-controls">
                <label>
                  最低通过率（%）
                  <input value={rate} inputMode="decimal" onChange={(e) => setRate(e.target.value)} />
                </label>
                <NumberOption
                  label="候选总单位上限"
                  value={budget}
                  min={0}
                  max={8000}
                  hint="不限制"
                  change={setBudget}
                />
              </div>
              <small>候选需无退步、无意外成功、无禁用工具提议。两组都不能中途取消或过期。</small>
            </fieldset>
          </section>
        </div>
        <section className="panel ev-edit-main">
          <header className="panel-head wrap">
            <h2>
              <SlidersHorizontal size={17} />
              {c ? '编辑用例 ' + (active + 1) : '用例条件'}
            </h2>
            <span className="spacer" />
            {c && (
              <>
                <button
                  className="btn compact"
                  disabled={busy || cases.length >= 8}
                  onClick={() => add([{ ...c, label: c.label.slice(0, 44) + ' 副本' }])}
                >
                  <Copy size={14} />
                  复制用例
                </button>
                <button
                  className="icon-button"
                  aria-label="移除用例"
                  disabled={busy}
                  onClick={() => remove(active)}
                >
                  <Trash2 size={15} />
                </button>
              </>
            )}
          </header>
          {catalog.error || sourceError ? (
            <ErrorNote
              error={catalog.error ?? sourceError?.error}
              retry={() => {
                void catalog.refetch()
                void sourceError?.refetch()
              }}
            />
          ) : !c ? (
            <Empty title="从时间机选择一条具有读取记录的会话">
              <button className="btn" onClick={() => open(true)}>
                <Plus size={15} />
                选择会话
              </button>
            </Empty>
          ) : !row || !catalog.data ? (
            <Loading />
          ) : (
            <fieldset disabled={busy}>
              <CaseEditor
                key={active}
                c={c}
                update={update}
                row={row}
                profile={profiles.find((p) => p.agent === row.agent)}
              />
            </fieldset>
          )}
          {error != null && <ErrorNote error={error} />}
          {problem && !!cases.length && (
            <div className="ev-edit-alert">
              <Callout tone="warn">{problem}</Callout>
            </div>
          )}
          <footer>
            <div>
              <GitCompareArrows size={17} />
              <b>local-v1</b>
              <ArrowRight size={14} />
              <b>local-v2</b>
            </div>
            <span className="spacer" />
            <button
              className="btn primary"
              disabled={busy || !!problem || !!sourceError || !!catalog.error}
              onClick={submit}
            >
              {busy ? <Loader2 className="spin" size={15} /> : <Check size={15} />}运行 {cases.length * 2}{' '}
              个分支
            </button>
          </footer>
        </section>
      </div>
      <Callout>
        两组本地规划器复用相同的历史事实，均在隔离环境中运行。提交会占用工作区队列容量，不会调用外部模型或变更业务数据。
      </Callout>
      {picker && <Source add={add} remaining={8 - cases.length} initial={direct} close={close} />}
      {inspect && (
        <Modal title="评估清单" size="wide" onClose={() => show(false)}>
          <div className="modal-content">
            <Json label="可供 CLI 提交的输入" value={spec} />
          </div>
        </Modal>
      )}
    </>
  )
}
