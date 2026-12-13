import { stockLabel, toolDescription } from '../i18n/native'
import { counted, tr } from '../i18n'
import { useState } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  Boxes,
  Braces,
  Check,
  ChevronRight,
  ClipboardList,
  FileDown,
  LockKeyhole,
  PlugZap,
  Search,
  ShieldCheck,
} from 'lucide-react'
import { canSubmit } from '../format'
import { Callout, CopyButton, Empty, ErrorNote, Json, Loading, exportJson, useWorkspace } from '../ui'
import { Profiles } from './Profiles'
import { Bindings, ToolLabel } from './Bindings'
import { fields, graph, symbol, title, tone, useCatalog, useStock } from './model'
import type { CatalogItem, Port, RuntimeCatalog } from '../../../sdk/typescript/src/runtime'

function constraints(port: Port) {
  if (port.choices.length) return port.choices.join(' / ')
  if (port.minimum != null && port.maximum != null) return port.minimum + ' – ' + port.maximum
  if (port.minimum != null) return '≥ ' + port.minimum
  if (port.maximum != null) return '≤ ' + port.maximum
  return port.kind === 'string' ? tr('1–240 characters') : tr('Required')
}

function ContractPanel({
  item,
  catalog,
  follow,
}: {
  item: CatalogItem
  catalog: RuntimeCatalog
  follow: () => void
}) {
  const [tab, change] = useState<'inputs' | 'outputs' | 'json'>('inputs')
  const { launch, me } = useWorkspace()
  const { manifest } = item
  const Icon = symbol(manifest.name)
  const alias = title(manifest.name) !== manifest.name
  const grants = catalog.profiles.filter(
    (p) =>
      p.grant.enabled &&
      p.grant.tools.includes(manifest.name) &&
      (manifest.driver !== 'https-action' || p.grant.action_pins?.[manifest.name] === item.fingerprint),
  )
  const plan = graph(
    [manifest.name],
    catalog.tools.map((t) => t.manifest),
  )
  return (
    <section className="panel tool-detail">
      <div className="tool-identity">
        <span className={'icon-tile ' + tone(manifest.name)}>
          <Icon size={25} />
        </span>
        <div className={alias ? undefined : 'tool-key'}>
          <h2>
            <ToolLabel name={manifest.name} />
            {alias && <span className="badge gray">v{manifest.version}</span>}
          </h2>
          <span className="copy-label">
            {alias ? <code>{manifest.name}</code> : <span className="badge gray">v{manifest.version}</span>}
            <CopyButton value={manifest.name} label={tr('Copy tool name')} />
          </span>
        </div>
        <span className="spacer" />
        {canSubmit(me.role) && (
          <button
            className="btn primary compact"
            disabled={!grants.length || catalog.suspended}
            onClick={() => launch(grants[0]?.agent, manifest.name)}
          >
            {tr('Use this tool')}
            <ArrowUpRight size={15} />
          </button>
        )}
      </div>
      <p className="tool-description">{toolDescription(manifest)}</p>
      <div className="tool-strip">
        <div>
          <small>{tr('Executed by')}</small>
          <b>
            {
              {
                native: tr('Built-in worker'),
                https: tr('HTTPS gateway'),
                mcp: tr('MCP · Structured read'),
                'https-action': tr('HTTPS · Controlled change'),
              }[manifest.driver]
            }
          </b>
        </div>
        <div>
          <small>{tr('Business impact')}</small>
          <b>{manifest.effect === 'write' ? tr('Write · Review') : tr('Read only')}</b>
        </div>
        <div>
          <small>{tr('Units per call')}</small>
          <b>{counted(manifest.units, ' units')}</b>
        </div>
        <div>
          <small>{tr('Dependency total')}</small>
          <b>{plan.valid ? counted(plan.units, ' units') : tr('Missing dependency')}</b>
        </div>
      </div>
      <Bindings tool={manifest} tools={catalog.tools.map((t) => t.manifest)} follow={follow} />
      <div className="tool-contract">
        <div className="tool-tabs" role="group" aria-label={tr('View tool fields')}>
          {(['inputs', 'outputs', 'json'] as const).map((key) => (
            <button key={key} aria-pressed={tab === key} onClick={() => change(key)}>
              {key === 'inputs'
                ? tr('Input fields')
                : key === 'outputs'
                  ? tr('Output fields')
                  : 'JSON Schema'}
            </button>
          ))}
        </div>
        {tab === 'json' ? (
          <Json
            label={tr('Tool contract')}
            value={{ input: item.input_schema, output: item.output_schema }}
          />
        ) : (
          <div className="port-list">
            {Object.entries(manifest[tab]).map(([key, port]) => (
              <div key={key}>
                <span>
                  <code>{key}</code>
                  {manifest.driver === 'native' && fields()[key] && <small>{fields()[key]}</small>}
                </span>
                <span>
                  <b>{port.kind}</b>
                  <small>{constraints(port)}</small>
                </span>
                {port.source ? (
                  <a href={'#tools/' + port.source} onClick={follow}>
                    <span>
                      {title(port.source)}
                      <small>{port.field ?? key}</small>
                    </span>
                    <ArrowUpRight size={13} />
                  </a>
                ) : (
                  <span className="muted">
                    {tab === 'inputs' ? tr('Authorized input') : tr('Returned by tool')}
                  </span>
                )}
              </div>
            ))}
            {!Object.keys(manifest[tab]).length && <Empty title={tr('No arguments required')} />}
          </div>
        )}
        <h3>
          <ShieldCheck size={16} />
          {tr('Authorized agents')}
        </h3>
        <div className="grant-pills">
          {grants.map((p) => (
            <a key={p.agent} href="#tools?tab=agents">
              {p.agent}
              <ArrowUpRight size={12} />
            </a>
          ))}
          {!grants.length && <small>{tr('No active grant for this tool')}</small>}
        </div>
        <div className="tool-digest">
          <LockKeyhole size={14} />
          {tr('Manifest fingerprint ')}
          <code>{item.fingerprint}</code>
          <CopyButton label={tr('Copy manifest fingerprint')} value={item.fingerprint} />
        </div>
      </div>
    </section>
  )
}

function ToolList({ catalog, id }: { catalog: RuntimeCatalog; id?: string }) {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const options = catalog.tools.filter(
    ({ manifest: m }) =>
      (filter === 'all' || filter === m.effect) &&
      [
        title(m.name),
        m.name,
        m.description,
        toolDescription(m),
        ...Object.keys(m.inputs),
        ...Object.keys(m.outputs),
      ]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  )
  function resetFilters() {
    setSearch('')
    setFilter('all')
  }
  const selected = options.find((item) => item.manifest.name === id) ?? options[0]
  return (
    <>
      <div className="catalog-layout">
        <section className="panel tool-list">
          <div className="tool-filters">
            <div className="search-field">
              <Search size={15} />
              <input
                type="search"
                value={search}
                placeholder={tr('Search tools or fields')}
                aria-label={tr('Search tools or fields')}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className="segmented" role="group" aria-label={tr('Filter by tool effect')}>
              {[
                ['all', tr('All')],
                ['read', tr('Read only')],
                ['write', tr('Write')],
              ].map(([key, label]) => (
                <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          {options.map(({ manifest: m }) => {
            const Icon = symbol(m.name)
            return (
              <a
                key={m.name}
                className="tool-row"
                href={'#tools/' + m.name}
                aria-current={m.name === selected?.manifest.name ? 'true' : undefined}
                onClick={resetFilters}
              >
                <span className={'icon-tile ' + tone(m.name)}>
                  <Icon size={19} />
                </span>
                <div>
                  <b>
                    <ToolLabel name={m.name} />
                  </b>
                  {title(m.name) !== m.name && <code>{m.name}</code>}
                </div>
                <span className="spacer" />
                {m.effect === 'write' && <span className="badge amber">{tr('Write')}</span>}
                <ChevronRight size={15} />
              </a>
            )
          })}
          {!options.length && <Empty title={tr('No matching tools')} />}
          <footer>
            <PlugZap size={15} />
            {catalog.tools.filter((m) => m.manifest.driver !== 'native').length}
            {tr(' external tools · ')}
            {options.length} {tr(' visible')}
          </footer>
        </section>
        {selected ? (
          <ContractPanel
            follow={resetFilters}
            item={selected}
            key={selected.manifest.name}
            catalog={catalog}
          />
        ) : (
          <section className="panel">
            <Empty title={tr('Adjust filters to inspect a tool contract')} />
          </section>
        )}
      </div>
      <Callout>
        {tr(
          'Deployment owners register external read-only tools. Refunds use a dedicated transaction gateway, cumulative limits and receipt verification.',
        )}
        <a className="text-button" href="#settings">
          {tr('Open connection settings')}
          <ArrowRight size={14} />
        </a>
      </Callout>
    </>
  )
}

function StockLedger() {
  const stock = useStock()
  return (
    <section className="panel">
      <header className="panel-head wrap">
        <h2>
          <Boxes size={17} />
          {tr('Workspace inventory')}
        </h2>
        <span className="spacer" />
        <small>{tr('Available stock reflects committed reservations')}</small>
      </header>
      {stock.error ? (
        <ErrorNote error={stock.error} />
      ) : !stock.data ? (
        <Loading />
      ) : !stock.data.length ? (
        <Empty title={tr('No local inventory for this tenant')} />
      ) : (
        stock.data.map((item) => (
          <article className="stock-row" key={item.sku}>
            <span className={'icon-tile ' + (item.available ? 'blue' : 'gray')}>
              <Boxes size={21} />
            </span>
            <div>
              <b>{stockLabel(item)}</b>
              <code>{item.sku}</code>
            </div>
            <div>
              <small>{tr('Warehouse')}</small>
              <b>{item.warehouse}</b>
            </div>
            <div>
              <small>{tr('Unit weight')}</small>
              <b>{item.weight_grams} g</b>
            </div>
            <div>
              <small>{tr('Stock version')}</small>
              <b>v{item.version}</b>
            </div>
            <div>
              <small>{tr('Available stock')}</small>
              <strong>
                {item.available}
                {tr(' pcs')}
              </strong>
            </div>
            <span className={'badge ' + (item.available ? 'green' : 'amber')}>
              {item.available ? (
                <>
                  <Check size={13} />
                  {tr('In stock')}
                </>
              ) : (
                tr('Out of stock')
              )}
            </span>
          </article>
        ))
      )}
    </section>
  )
}

export default function Catalog({ id }: { id?: string }) {
  const { data, error, refetch } = useCatalog()
  const view = new URLSearchParams(location.hash.split('?')[1]).get('tab')
  if (error) return <ErrorNote error={error} retry={() => void refetch()} />
  if (!data) return <Loading />
  return (
    <>
      <div className="section-toolbar">
        <div className="runtime-links" role="navigation" aria-label={tr('Tool catalog view')}>
          <a href="#tools" aria-current={!view ? 'page' : undefined}>
            <Braces size={16} />
            {tr('Catalog ')}
            <span>{data.tools.length}</span>
          </a>
          <a href="#tools?tab=agents" aria-current={view === 'agents' ? 'page' : undefined}>
            <ShieldCheck size={16} />
            {tr('Agent grants')}
          </a>
          <a href="#tools?tab=inventory" aria-current={view === 'inventory' ? 'page' : undefined}>
            <ClipboardList size={16} />
            {tr('Inventory ledger')}
          </a>
        </div>
        <span className="spacer" />
        <button className="btn compact" onClick={() => exportJson('tool-catalog', data)}>
          <FileDown size={15} />
          {tr('Export tool manifest')}
        </button>
      </div>
      {view === 'agents' ? (
        <Profiles catalog={data} />
      ) : view === 'inventory' ? (
        <StockLedger />
      ) : (
        <ToolList id={id} catalog={data} />
      )}
    </>
  )
}
