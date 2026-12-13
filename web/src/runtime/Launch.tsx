import { stockLabel, toolDescription } from '../i18n/native'
import { counted, tr } from '../i18n'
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
      title={review ? tr('Execution preflight') : tr('Start agent session')}
      subtitle={
        review
          ? tr(
              'Only grants and dependencies were resolved. No tools or models ran and no session was created.',
            )
          : tr('Define the target, inputs and budget. The runtime checks grants at every step.')
      }
      onClose={props.close}
      size="wide"
    >
      <div ref={formRef} hidden={!!review}>
        <div className="modal-content launch-switch">
          <div className="segmented task-mode" role="group" aria-label={tr('Task type')}>
            <button type="button" aria-pressed="false" onClick={create}>
              {tr('Orders & refunds')}
            </button>
            <button type="button" aria-pressed="true">
              {tr('Multistep agent session')}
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
          {tr('Execution identity')}
          <select
            value={name ?? ''}
            onChange={(event) => {
              setName(event.target.value)
              setWant(undefined)
            }}
          >
            {!profile && <option value="">{tr('Select an agent')}</option>}
            {active.map((p) => (
              <option value={p.agent} key={p.agent}>
                {p.agent}
              </option>
            ))}
          </select>
        </label>
        <label>
          {tr('Target tool')}
          <select value={target?.name ?? ''} onChange={(event) => setWant(event.target.value)}>
            {options.map((m) => (
              <option key={m.name} value={m.name}>
                {title(m.name)} · {m.effect === 'write' ? tr('Approval required') : tr('Read only')}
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
          <Callout>
            {tr(
              'No grant is available. An administrator can register the agent and grant tools in the catalog.',
            )}
          </Callout>
          <a className="btn" href="#tools?tab=agents" onClick={close}>
            {tr('Manage agent grants')}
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
  const label = native ? (fields()[name] ?? name) : name
  const choices = port.kind === 'boolean' ? ['true', 'false'] : port.choices
  return (
    <label>
      {label}
      {name === 'sku' && stock?.length && stock.some((s) => s.sku === value) ? (
        <select required value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>
          {stock.map((item) => (
            <option key={item.sku} value={item.sku}>
              {item.sku} · {stockLabel(item)}
              {tr(' · Available ')}
              {item.available}
            </option>
          ))}
        </select>
      ) : choices.length ? (
        <select required value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>
          {choices.map((item) => (
            <option key={item} value={item}>
              {native && name === 'region'
                ? (areas()[item] ?? item)
                : port.kind === 'boolean'
                  ? item === 'true'
                    ? tr('Yes')
                    : tr('No')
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
    target.name === 'inventory.reserve'
      ? tr('Check stock and shipping costs, then reserve the item after confirmation.')
      : toolDescription(target),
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
      notify(tr('Session created'))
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
            <b>{tr('Tool dependencies')}</b>
            <span className="spacer" />
            <small>
              {required.tools.length}
              {tr(' required tools · ')}
              {counted(required.units, ' units')}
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
                tr('External update · Independent review and version check')
              ) : (
                <>
                  {tr('Reservation limit ')}
                  {grant.max_reservation}
                  {tr(' pcs · Independent review before writing')}
                </>
              )}
            </p>
          )}
        </div>
        <label>
          {tr('Objective')}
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
            {tr('Planner mix')}
            <select value={model} onChange={(e) => setModel(e.target.value as Controller)}>
              {models.map((m) => (
                <option key={m} value={m}>
                  {controllers()[m]}
                  {m === 'remote' ? ' · ' + catalog.remote_model : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
        {model === 'sdk' && (
          <Callout>
            {tr(
              'The original controller proposes one step at a time. For console sessions, choose candidates manually in session details.',
            )}
          </Callout>
        )}
        {model === 'remote' && (
          <Callout tone="warn">
            {tr('The objective, context and tool results will be sent to the configured model provider.')}
          </Callout>
        )}
        <details className="advanced-ports">
          <summary>
            <SlidersHorizontal size={15} />
            {tr('Execution limits & optional reads')}{' '}
            <small>
              {counted(steps, ' steps · ')}
              {counted(units, ' units · ')}
              {timeout}
              {tr(' s')}
            </small>
          </summary>
          <div className="form-row">
            <label>
              {tr('Step limit')}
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
              {tr('Unit limit')}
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
              {tr('Lifetime (seconds)')}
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
              <legend>{tr('Optional read-only observations')}</legend>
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
          <Callout tone="warn">
            {tr('Budget too low to finish. Continue to test how the runtime blocks execution at the limit.')}
          </Callout>
        )}
        {!plan.valid && <Callout tone="danger">{plan.reason}</Callout>}
        {error != null && <ErrorNote error={error} />}
      </div>
      <footer className="modal-actions rt-launch-actions">
        <button type="button" className="btn" onClick={close}>
          {tr('Cancel')}
        </button>
        <button
          type="submit"
          value="preview"
          className="btn"
          disabled={!objective.trim() || !plan.valid || busy || board.policy.suspended}
        >
          <ScanLine size={15} />
          {tr(' Preflight & integration')}
        </button>
        <button
          type="submit"
          value="start"
          className="btn primary"
          disabled={!objective.trim() || !plan.valid || busy || board.policy.suspended}
        >
          {tr('Start execution')}
          <ArrowRight size={15} />
        </button>
      </footer>
    </form>
  )
}
