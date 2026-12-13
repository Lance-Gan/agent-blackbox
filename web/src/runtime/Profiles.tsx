import { counted, tr } from '../i18n'
import { useState } from 'react'
import {
  ArrowRight,
  Bot,
  Check,
  Pencil,
  Plus,
  ShieldCheck,
  ShieldAlert,
  Play,
  SlidersHorizontal,
} from 'lucide-react'
import { canSubmit } from '../format'
import { Callout, ErrorNote, Modal, useAction, useWorkspace } from '../ui'
import { refresh, request } from '../api'
import { graph, title, symbol } from './model'
import { ActionGrant } from './RecordChange'
import type { RuntimeProfile, RuntimeGrant, RuntimeCatalog } from '../../../sdk/typescript/src/runtime'

const blank: RuntimeGrant = {
  enabled: true,
  tools: [],
  max_steps: 8,
  max_units: 30,
  timeout_seconds: 1800,
  max_reservation: 0,
  allow_remote: false,
  allow_sdk: true,
}

export function Editor({
  catalog,
  profile,
  close,
}: {
  catalog: RuntimeCatalog
  profile?: RuntimeProfile
  close: () => void
}) {
  const [name, setName] = useState(profile?.agent ?? '')
  const [grant, setGrant] = useState<RuntimeGrant>(profile?.grant ?? blank)
  const { notify } = useWorkspace()
  const { busy, error, act } = useAction()
  const [confirm, preview] = useState(false)
  const registry = catalog.tools.map((t) => t.manifest)
  const write = grant.tools.includes('inventory.reserve')
  const actions = catalog.tools.filter(
    ({ manifest: t }) => t.driver === 'https-action' && grant.tools.includes(t.name),
  )
  const unconfirmed = actions.some(
    ({ manifest: t, fingerprint }) => grant.action_pins?.[t.name] !== fingerprint,
  )
  const missing = [
    ...new Set(
      grant.tools
        .flatMap((tool) => graph([tool], registry).tools.map((t) => t.name))
        .filter((name) => !grant.tools.includes(name)),
    ),
  ]
  const unknown = grant.tools.filter((name) => !registry.some((t) => t.name === name))
  const used = !profile && catalog.profiles.some((p) => p.agent === name)
  const invalid =
    used || !grant.tools.length || (grant.enabled && (unconfirmed || !!(missing.length + unknown.length)))
  function toggle(tool: string, enabled: boolean) {
    const tools = enabled ? [...grant.tools, tool] : grant.tools.filter((n) => n !== tool)
    const action_pins = { ...grant.action_pins }
    if (!enabled) delete action_pins[tool]
    setGrant({
      ...grant,
      action_pins,
      tools,
      max_reservation: tools.includes('inventory.reserve') ? grant.max_reservation || 1 : 0,
    })
  }
  function save() {
    void act(async () => {
      const result = await request<RuntimeProfile>('/v1/runtime/agents/' + encodeURIComponent(name), 'PUT', {
        revision: profile?.revision ?? 0,
        grant,
      })
      void refresh()
      notify(tr('Grant updated · ') + result.agent + ' v' + result.revision)
      close()
    })
  }
  const before = profile?.grant.tools ?? []
  const gained = grant.tools.filter((t) => !before.includes(t))
  const lost = before.filter((t) => !grant.tools.includes(t))
  return (
    <Modal
      onClose={close}
      title={confirm ? tr('Confirm grant changes') : profile ? tr('Edit agent grant') : tr('Register agent')}
      subtitle={tr('This grant applies to general sessions. Manage refunds and order access in Policies.')}
      size="wide"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!invalid) {
            if (confirm) save()
            else preview(true)
          }
        }}
      >
        <div className="modal-content">
          {confirm ? (
            <>
              <div className="grant-review">
                <h3>
                  {name} · {grant.enabled ? tr('Enable') : tr('Disable')}
                </h3>
                <p>
                  {tr('New version v')}
                  {(profile?.revision ?? 0) + 1} · {counted(grant.max_steps, ' steps · ')}
                  {counted(grant.max_units, ' units ·')} {grant.timeout_seconds}
                  {tr(' s')}
                </p>
                <p>
                  {grant.allow_sdk ? tr('Allow SDK control') : tr('Disable SDK control')} ·{' '}
                  {grant.allow_remote ? tr('Allow remote model') : tr('Local planning only')}
                  {write ? tr(' · Per action up to ') + grant.max_reservation + tr(' pcs') : ''}
                </p>
                {gained.length > 0 && (
                  <p>
                    {tr('Add · ')}
                    {gained.join(tr(', '))}
                  </p>
                )}
                {lost.length > 0 && (
                  <p>
                    {tr('Remove · ')}
                    {lost.join(tr(', '))}
                  </p>
                )}
              </div>
              {grant.enabled &&
                actions.map((tool) => <ActionGrant key={tool.manifest.name} grant={grant} tool={tool} />)}
              <Callout tone="warn">
                {profile
                  ? tr('Older running or pending sessions will fail the next permission check.')
                  : tr('Operators with this identity can start tasks within the scope above.')}
                {write ? tr(' Reservations still require independent review.') : ''}
                {grant.enabled &&
                  actions.length > 0 &&
                  tr(' External tools can change live records after independent review.')}
              </Callout>
            </>
          ) : (
            <>
              <div className="form-row">
                <label>
                  Agent ID
                  <input
                    required
                    disabled={!!profile}
                    maxLength={64}
                    pattern="[a-zA-Z0-9][a-zA-Z0-9_.\-]{0,63}"
                    placeholder={tr('e.g. supply-reader')}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <label>
                  {tr('Grant status')}
                  <select
                    value={String(grant.enabled)}
                    onChange={(e) => setGrant({ ...grant, enabled: e.target.value === 'true' })}
                  >
                    <option value="true">{tr('Enabled for use')}</option>
                    <option value="false">{tr('Inactive')}</option>
                  </select>
                </label>
              </div>
              {used && (
                <Callout tone="warn">
                  {tr('This agent already exists. Open its grant from the list.')}
                </Callout>
              )}
              <fieldset className="grant-tools">
                <legend>
                  {tr('Granted tools · ')}
                  {grant.tools.length}
                </legend>
                {registry.map((tool) => {
                  const Icon = symbol(tool.name)
                  const checked = grant.tools.includes(tool.name)
                  return (
                    <label key={tool.name} className={checked ? 'checked' : ''}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => toggle(tool.name, e.target.checked)}
                      />
                      <Icon size={16} />
                      <span>
                        {title(tool.name)}
                        <small>{tool.name}</small>
                      </span>
                      {tool.effect === 'write' && <span className="badge amber">{tr('Write')}</span>}
                    </label>
                  )
                })}
                {unknown.map((tool) => (
                  <label key={tool}>
                    <input type="checkbox" checked onChange={() => toggle(tool, false)} />
                    {tool}
                    {tr(' · Offline')}
                  </label>
                ))}
              </fieldset>
              {!!missing.length && (
                <Callout tone="warn">
                  {tr('Missing dependencies · ')}
                  {missing.join(tr(', '))}{' '}
                  <button
                    className="text-button"
                    type="button"
                    onClick={() => setGrant({ ...grant, tools: [...grant.tools, ...missing] })}
                  >
                    {tr('Add required reads')}
                  </button>
                </Callout>
              )}
              {grant.enabled &&
                actions.map((tool) => (
                  <ActionGrant key={tool.manifest.name} grant={grant} tool={tool} onChange={setGrant} />
                ))}
              <div className="form-row grant-budget">
                <label>
                  {tr('Step limit')}
                  <input
                    type="number"
                    min={1}
                    max={16}
                    required
                    value={grant.max_steps || ''}
                    onChange={(e) => setGrant({ ...grant, max_steps: Number(e.target.value) })}
                  />
                </label>
                <label>
                  {tr('Execution units')}
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    required
                    value={grant.max_units || ''}
                    onChange={(e) => setGrant({ ...grant, max_units: Number(e.target.value) })}
                  />
                </label>
                <label>
                  {tr('Lifetime (seconds)')}
                  <input
                    type="number"
                    min={10}
                    max={86400}
                    required
                    value={grant.timeout_seconds || ''}
                    onChange={(e) => setGrant({ ...grant, timeout_seconds: Number(e.target.value) })}
                  />
                </label>
                {write && (
                  <label>
                    {tr('Reservation limit (items)')}
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      required
                      value={grant.max_reservation || ''}
                      onChange={(e) => setGrant({ ...grant, max_reservation: Number(e.target.value) })}
                    />
                  </label>
                )}
              </div>
              <fieldset className="observations">
                <legend>{tr('Planner mix')}</legend>
                <label>
                  <input
                    type="checkbox"
                    checked={grant.allow_sdk}
                    onChange={(e) => setGrant({ ...grant, allow_sdk: e.target.checked })}
                  />
                  {tr('Allow SDK proposals')}
                </label>
                <label>
                  <input
                    type="checkbox"
                    disabled={!catalog.remote_model && !grant.allow_remote}
                    checked={grant.allow_remote}
                    onChange={(e) => setGrant({ ...grant, allow_remote: e.target.checked })}
                  />
                  {tr('Remote model · ')}
                  {catalog.remote_model ?? tr('Not configured')}
                </label>
              </fieldset>
            </>
          )}
          {error != null && <ErrorNote error={error} />}
        </div>
        <footer className="modal-actions">
          <button className="btn" type="button" onClick={confirm ? () => preview(false) : close}>
            {confirm ? tr('Back to edit') : tr('Cancel')}
          </button>
          <button className="btn primary" disabled={invalid || busy}>
            {confirm ? (
              <>
                <Check size={15} />
                {tr('Confirm save')}
              </>
            ) : (
              <>
                {tr('Review grant')}
                <ArrowRight size={15} />
              </>
            )}
          </button>
        </footer>
      </form>
    </Modal>
  )
}

export function Profiles({ catalog }: { catalog: RuntimeCatalog }) {
  const { me, launch } = useWorkspace()
  const [editing, edit] = useState<RuntimeProfile | 'new'>()
  return (
    <section className="panel">
      <header className="panel-head wrap">
        <h2>
          <SlidersHorizontal size={17} />
          {tr('Runtime grants')}
        </h2>
        <span className="spacer" />
        <a className="text-button" href="#policies">
          {tr('Refund policies')}
          <ArrowRight size={14} />
        </a>
        {me.role === 'admin' && (
          <button className="btn compact" onClick={() => edit('new')}>
            <Plus size={15} />
            {tr('Register agent')}
          </button>
        )}
      </header>
      {!catalog.profiles.length && (
        <div className="modal-content">
          <Callout>{tr('Sessions are disabled. Ask an administrator to grant access first.')}</Callout>
        </div>
      )}
      {catalog.profiles.map((p) => (
        <article className="grant-row" key={p.agent}>
          <span className="icon-tile violet">
            <Bot size={20} />
          </span>
          <div>
            <h3>
              {p.agent}
              <span className={'badge ' + (p.grant.enabled ? 'green' : 'gray')}>
                {p.grant.enabled ? tr('Enabled for use') : tr('Inactive')}
              </span>
              <small>{p.revision ? 'v' + p.revision : tr('Built-in')}</small>
            </h3>
            <p>
              {counted(p.grant.max_steps, ' steps · ')}
              {p.grant.max_units}
              {tr(' execution units · ')}
              {p.grant.timeout_seconds}
              {tr(' s ·')} {p.grant.allow_remote ? tr('Remote model enabled') : tr('Local strategy')}
              {p.grant.allow_sdk ? ' / SDK' : ''}
            </p>
            <div className="grant-pills">
              {p.grant.tools.map((name) => (
                <a href={'#tools/' + name} key={name}>
                  {title(name)}
                </a>
              ))}
            </div>
          </div>
          <div className={'grant-effect ' + (p.grant.max_reservation || p.grant.action_pins ? 'write' : '')}>
            {p.grant.action_pins ? (
              <>
                <ShieldAlert size={15} />
                {tr('External change · Review required')}
              </>
            ) : p.grant.max_reservation ? (
              <>
                <ShieldAlert size={15} />
                {tr('Per request ')}
                {p.grant.max_reservation}
                {tr(' pcs · Review required')}
              </>
            ) : (
              <>
                <ShieldCheck size={15} />
                {tr('Read only')}
              </>
            )}
          </div>
          <div className="button-row">
            {me.role === 'admin' && (
              <button
                className="btn compact"
                onClick={() => edit(p)}
                aria-label={tr('Edit grant ') + p.agent}
              >
                <Pencil size={14} />
                {tr('Edit')}
              </button>
            )}
            {canSubmit(me.role) && (
              <button
                className="btn compact"
                aria-label={tr('Start session ') + p.agent}
                disabled={catalog.suspended || !p.grant.enabled}
                onClick={() => launch(p.agent)}
              >
                <Play size={14} />
                {tr('Run')}
              </button>
            )}
          </div>
        </article>
      ))}
      {editing && (
        <Editor
          profile={editing === 'new' ? undefined : editing}
          catalog={catalog}
          close={() => edit(undefined)}
        />
      )}
    </section>
  )
}
