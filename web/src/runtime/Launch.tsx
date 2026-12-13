import { useLayoutEffect, useRef, useState } from 'react'
import { PlanView, type LaunchPlan } from './PlanView'
import { ArrowRight, ChevronRight, ScanLine, SlidersHorizontal, ShieldCheck, Workflow } from 'lucide-react'
import { request, refresh } from '../api'
import { Callout, ErrorNote, Loading, Modal, useAction, useWorkspace } from '../ui'
import { areas, controllers, fields, graph, sessions, symbol, title, useCatalog, useStock } from './model'
import type {
  AgentSession,
  Controller,
  Manifest,
  Port,
  RuntimeCatalog,
  RuntimeProfile,
  SessionPreview,
  SessionRequest,
  Stock,
  Values,
} from '../../../sdk/typescript/src/runtime'

type LaunchProps = { close: () => void; agent?: string; tool?: string }

export default function Launch(props: LaunchProps) {
  const catalog = useCatalog()
  const { create } = useWorkspace()
  const [review, setReview] = useState<LaunchPlan>()
  const formRef = useRef<HTMLDivElement>(null)
  const back = useRef(false)
  useLayoutEffect(() => {
    if (review) back.current = true
    else if (back.current) formRef.current?.querySelector<HTMLButtonElement>('[value="preview"]')?.focus()
  }, [review])
  return (
    <Modal
      title={review ? '执行预检' : '发起 Agent 会话'}
      subtitle={
        review
          ? '仅解析授权与工具依赖，未调用工具或模型，未创建会话。'
          : '明确目标、输入和预算。每一步都由运行时校验授权。'
      }
      onClose={props.close}
      size="wide"
    >
      <div ref={formRef} hidden={!!review}>
        <div className="modal-content launch-switch">
          <div className="segmented task-mode" role="group" aria-label="任务类型">
            <button type="button" aria-pressed="false" onClick={create}>
              订单与退款
            </button>
            <button type="button" aria-pressed="true">
              多步 Agent 会话
            </button>
          </div>
          {catalog.error ? <ErrorNote error={catalog.error} /> : !catalog.data ? <Loading /> : null}
        </div>
        {catalog.data && <SelectAgent {...props} catalog={catalog.data} showPlan={setReview} />}
      </div>
      {review && <PlanView review={review} close={props.close} edit={() => setReview(undefined)} />}
    </Modal>
  )
}

type PlanHandler = { showPlan: (plan: LaunchPlan) => void }

function SelectAgent({
  close,
  agent,
  tool,
  catalog: latest,
  showPlan,
}: LaunchProps & { catalog: RuntimeCatalog } & PlanHandler) {
  // Keep edits stable under stream updates. The server checks the current grant at preview and submit.
  const [catalog] = useState(latest)
  const active = catalog.profiles.filter((p) => p.grant.enabled)
  const [name, setName] = useState(
    agent ?? active.find((p) => tool && p.grant.tools.includes(tool))?.agent ?? active[0]?.agent,
  )
  const profile = active.find((p) => p.agent === name)
  const options = catalog.tools.map((c) => c.manifest).filter((m) => profile?.grant.tools.includes(m.name))
  const [want, setWant] = useState(tool)
  const target =
    options.find((m) => m.name === want) ??
    options.find((m) => m.name === 'inventory.reserve') ??
    options.at(-1)
  return (
    <div className="session-builder">
      <div className="form-row">
        <label>
          运行身份
          <select
            value={name ?? ''}
            onChange={(event) => {
              setName(event.target.value)
              setWant(undefined)
            }}
          >
            {!profile && <option value="">请选择 Agent</option>}
            {active.map((p) => (
              <option value={p.agent} key={p.agent}>
                {p.agent}
              </option>
            ))}
          </select>
        </label>
        <label>
          目标工具
          <select value={target?.name ?? ''} onChange={(event) => setWant(event.target.value)}>
            {options.map((m) => (
              <option key={m.name} value={m.name}>
                {title(m.name)} · {m.effect === 'write' ? '需审批' : '只读'}
              </option>
            ))}
          </select>
        </label>
      </div>
      {profile && target ? (
        <RequestForm
          key={profile.agent + target.name + profile.revision}
          {...{ close, profile, target, options, catalog, showPlan }}
        />
      ) : (
        <div className="modal-content">
          <Callout>当前没有可用授权。管理员可在工具中心创建 Agent 并授予所需工具。</Callout>
          <a className="btn" href="#tools?tab=agents" onClick={close}>
            打开授权管理
          </a>
        </div>
      )}
    </div>
  )
}

function InputPort({
  name,
  port,
  stock,
  native,
  value,
  onChange,
}: {
  name: string
  port: Port
  stock?: Stock[]
  native: boolean
  value: string
  onChange: (v: string) => void
}) {
  const label = native ? (fields[name] ?? name) : name
  const choices = port.kind === 'boolean' ? ['true', 'false'] : port.choices
  return (
    <label>
      {label}
      {name === 'sku' && stock?.length && stock.some((s) => s.sku === value) ? (
        <select required value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>
          {stock.map((item) => (
            <option key={item.sku} value={item.sku}>
              {item.sku} · {item.name} · 可用 {item.available}
            </option>
          ))}
        </select>
      ) : choices.length ? (
        <select required value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>
          {choices.map((item) => (
            <option key={item} value={item}>
              {native && name === 'region'
                ? (areas[item] ?? item)
                : port.kind === 'boolean'
                  ? item === 'true'
                    ? '是'
                    : '否'
                  : item}
            </option>
          ))}
        </select>
      ) : (
        <input
          type={port.kind === 'integer' ? 'number' : 'text'}
          aria-label={label}
          maxLength={240}
          min={port.minimum ?? undefined}
          max={port.maximum ?? undefined}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          required
        />
      )}
    </label>
  )
}

function RequestForm({
  profile,
  target,
  options,
  catalog,
  close,
  showPlan,
}: {
  profile: RuntimeProfile
  target: Manifest
  options: Manifest[]
  catalog: RuntimeCatalog
  close: () => void
} & PlanHandler) {
  const { board, notify, me } = useWorkspace()
  const { grant } = profile
  const [values, setValues] = useState<Record<string, string>>({})
  const [objective, setObjective] = useState(
    target.name === 'inventory.reserve' ? '核对库存与配送成本，确认后为客户预留商品。' : target.description,
  )
  const [model, setModel] = useState<Controller>('local-v2')
  const [steps, setSteps] = useState(String(grant.max_steps))
  const [units, setUnits] = useState(String(grant.max_units))
  const [timeout, setTimeoutSeconds] = useState(String(grant.timeout_seconds))
  const [extras, setExtras] = useState<string[]>([])
  const [key] = useState(() => crypto.randomUUID())
  const { act, error, busy } = useAction()
  const plan = graph([...extras, target.name], options)
  const required = graph([target.name], options)
  const nativeInput = (name: string) =>
    plan.tools.some((t) => t.driver === 'native' && t.inputs[name]?.source === null)
  const nativeSKU = nativeInput('sku')
  const stock = useStock(nativeSKU)
  const extraOptions = options.filter(
    (m) => m.effect === 'read' && !required.tools.some((t) => t.name === m.name),
  )
  const models: Controller[] = ['local-v2', 'local-v1']
  if (grant.allow_remote && catalog.remote_model) models.push('remote')
  if (grant.allow_sdk) models.push('sdk')
  const initial = (name: string, port: Port) =>
    values[name] ??
    (name === 'sku' && nativeSKU && stock.data?.length
      ? stock.data[0].sku
      : (port.choices[0] ??
        (port.kind === 'boolean'
          ? 'false'
          : name === 'quantity' && nativeInput(name) && me.mode === 'demo'
            ? '3'
            : '')))
  const over = Number(steps) < required.tools.length || Number(units) < required.units
  const write = target.effect === 'write'
  function start(preview: boolean) {
    const inputs: Values = Object.fromEntries(
      plan.ports.map(([id, port]) => {
        const value = initial(id, port)
        return [
          id,
          port.kind === 'boolean' ? value === 'true' : port.kind === 'integer' ? Number(value) : value.trim(),
        ]
      }),
    )
    const body: SessionRequest = {
      agent: profile.agent,
      model,
      objective: objective.trim(),
      inputs,
      target: target.name,
      observations: extras,
      max_steps: Number(steps),
      max_units: Number(units),
      timeout_seconds: Number(timeout),
    }
    void act(async () => {
      if (preview) {
        const data = await request<SessionPreview>(sessions + '/preview', 'POST', body)
        // Never retain a raw credential-like string in the hidden editor after preview.
        setObjective(data.request.objective)
        showPlan({ data, key })
        return
      }
      const row = await request<AgentSession>(sessions, 'POST', body, key)
      close()
      location.hash = 'agents/' + row.id
      notify('会话已创建')
      void refresh()
    })
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        start((e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'preview')
      }}
    >
      <div className="modal-content">
        <div className="launch-graph">
          <header>
            <Workflow size={16} />
            <b>工具依赖</b>
            <span className="spacer" />
            <small>
              {required.tools.length} 个必需工具 · {required.units} 单位
            </small>
          </header>
          <div>
            {plan.tools.map((tool) => {
              const Icon = symbol(tool.name)
              return (
                <span key={tool.name} className={tool.effect === 'write' ? 'write' : ''}>
                  <Icon size={14} />
                  {title(tool.name)}
                  <ChevronRight size={12} />
                </span>
              )
            })}
          </div>
          {write && (
            <p>
              <ShieldCheck size={14} />
              {target.driver === 'https-action' ? (
                '外部记录变更 · 独立审批后按原版本写入'
              ) : (
                <>预留上限 {grant.max_reservation} 件 · 写入前需要独立审批</>
              )}
            </p>
          )}
        </div>
        <label>
          任务目标
          <textarea
            required
            maxLength={500}
            rows={2}
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
          />
        </label>
        <div className="form-row runtime-fields">
          {plan.ports.map(([name, port]) => (
            <InputPort
              key={name}
              {...{ name, port }}
              stock={nativeSKU ? stock.data : undefined}
              native={nativeInput(name)}
              value={initial(name, port)}
              onChange={(v) => setValues({ ...values, [name]: v })}
            />
          ))}
          <label>
            规划方式
            <select value={model} onChange={(e) => setModel(e.target.value as Controller)}>
              {models.map((m) => (
                <option key={m} value={m}>
                  {controllers[m]}
                  {m === 'remote' ? ' · ' + catalog.remote_model : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
        {model === 'sdk' && (
          <Callout>会话会等待原控制器逐轮提议。此页面发起时可在会话详情手动选择候选工具。</Callout>
        )}
        {model === 'remote' && (
          <Callout tone="warn">任务目标、上下文和工具结果将发送到部署方指定的模型服务。</Callout>
        )}
        <details className="advanced-ports">
          <summary>
            <SlidersHorizontal size={15} />
            执行限制与可选观察{' '}
            <small>
              {steps} 步 · {units} 单位 · {timeout} 秒
            </small>
          </summary>
          <div className="form-row">
            <label>
              最大步数
              <input
                type="number"
                value={steps}
                min={1}
                max={grant.max_steps}
                required
                onChange={(e) => setSteps(e.target.value)}
              />
            </label>
            <label>
              执行单位上限
              <input
                type="number"
                value={units}
                min={1}
                max={grant.max_units}
                required
                onChange={(e) => setUnits(e.target.value)}
              />
            </label>
            <label>
              有效期（秒）
              <input
                type="number"
                value={timeout}
                min={10}
                max={grant.timeout_seconds}
                required
                onChange={(e) => setTimeoutSeconds(e.target.value)}
              />
            </label>
          </div>
          {!!extraOptions.length && (
            <fieldset className="observations">
              <legend>可选的只读观察</legend>
              {extraOptions.map((m) => (
                <label key={m.name}>
                  <input
                    type="checkbox"
                    checked={extras.includes(m.name)}
                    disabled={!extras.includes(m.name) && extras.length >= 8}
                    onChange={(e) =>
                      setExtras(
                        e.target.checked ? [...extras, m.name] : extras.filter((name) => name !== m.name),
                      )
                    }
                  />
                  {title(m.name)}
                </label>
              ))}
            </fieldset>
          )}
        </details>
        {over && (
          <Callout tone="warn">预算不足以完成目标。继续提交可验证平台在预算耗尽时的拦截行为。</Callout>
        )}
        {!plan.valid && <Callout tone="danger">{plan.reason}</Callout>}
        {error != null && <ErrorNote error={error} />}
      </div>
      <footer className="modal-actions rt-launch-actions">
        <button type="button" className="btn" onClick={close}>
          取消
        </button>
        <button
          type="submit"
          value="preview"
          className="btn"
          disabled={!objective.trim() || !plan.valid || busy || board.policy.suspended}
        >
          <ScanLine size={15} /> 预检与接入
        </button>
        <button
          type="submit"
          value="start"
          className="btn primary"
          disabled={!objective.trim() || !plan.valid || busy || board.policy.suspended}
        >
          开始执行
          <ArrowRight size={15} />
        </button>
      </footer>
    </form>
  )
}
