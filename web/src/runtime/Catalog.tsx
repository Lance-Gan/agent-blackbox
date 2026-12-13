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
  return port.kind === 'string' ? '1 – 240 字符' : '必填'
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
            <CopyButton value={manifest.name} label="复制工具名称" />
          </span>
        </div>
        <span className="spacer" />
        {canSubmit(me.role) && (
          <button
            className="btn primary compact"
            disabled={!grants.length || catalog.suspended}
            onClick={() => launch(grants[0]?.agent, manifest.name)}
          >
            使用此工具
            <ArrowUpRight size={15} />
          </button>
        )}
      </div>
      <p className="tool-description">{manifest.description}</p>
      <div className="tool-strip">
        <div>
          <small>执行位置</small>
          <b>
            {
              {
                native: '内置执行器',
                https: 'HTTPS 网关',
                mcp: 'MCP · 结构化只读',
                'https-action': 'HTTPS · 受控变更',
              }[manifest.driver]
            }
          </b>
        </div>
        <div>
          <small>业务影响</small>
          <b>{manifest.effect === 'write' ? '写入 · 人工审批' : '只读'}</b>
        </div>
        <div>
          <small>单次消耗</small>
          <b>{manifest.units} 单位</b>
        </div>
        <div>
          <small>依赖合计</small>
          <b>{plan.valid ? plan.units + ' 单位' : '依赖缺失'}</b>
        </div>
      </div>
      <Bindings tool={manifest} tools={catalog.tools.map((t) => t.manifest)} follow={follow} />
      <div className="tool-contract">
        <div className="tool-tabs" role="group" aria-label="查看工具字段">
          {(['inputs', 'outputs', 'json'] as const).map((key) => (
            <button key={key} aria-pressed={tab === key} onClick={() => change(key)}>
              {key === 'inputs' ? '输入字段' : key === 'outputs' ? '输出字段' : 'JSON Schema'}
            </button>
          ))}
        </div>
        {tab === 'json' ? (
          <Json label="工具契约" value={{ input: item.input_schema, output: item.output_schema }} />
        ) : (
          <div className="port-list">
            {Object.entries(manifest[tab]).map(([key, port]) => (
              <div key={key}>
                <span>
                  <code>{key}</code>
                  {manifest.driver === 'native' && fields[key] && <small>{fields[key]}</small>}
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
                  <span className="muted">{tab === 'inputs' ? '授权输入' : '工具返回'}</span>
                )}
              </div>
            ))}
            {!Object.keys(manifest[tab]).length && <Empty title="这个工具无需参数" />}
          </div>
        )}
        <h3>
          <ShieldCheck size={16} />
          可调用的 Agent
        </h3>
        <div className="grant-pills">
          {grants.map((p) => (
            <a key={p.agent} href="#tools?tab=agents">
              {p.agent}
              <ArrowUpRight size={12} />
            </a>
          ))}
          {!grants.length && <small>当前没有生效的调用授权</small>}
        </div>
        <div className="tool-digest">
          <LockKeyhole size={14} />
          清单指纹 <code>{item.fingerprint}</code>
          <CopyButton label="复制清单指纹" value={item.fingerprint} />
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
      [title(m.name), m.name, m.description, ...Object.keys(m.inputs), ...Object.keys(m.outputs)]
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
                placeholder="搜索工具或字段"
                aria-label="搜索工具或字段"
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className="segmented" role="group" aria-label="工具影响筛选">
              {[
                ['all', '全部'],
                ['read', '只读'],
                ['write', '写入'],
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
                {m.effect === 'write' && <span className="badge amber">写入</span>}
                <ChevronRight size={15} />
              </a>
            )
          })}
          {!options.length && <Empty title="没有匹配的工具" />}
          <footer>
            <PlugZap size={15} />
            {catalog.tools.filter((m) => m.manifest.driver !== 'native').length} 个外部工具 · {options.length}{' '}
            个可见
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
            <Empty title="调整筛选条件以查看工具契约" />
          </section>
        )}
      </div>
      <Callout>
        外部只读工具由部署方声明。退款使用独立的交易网关、累计额度和回执核对。
        <a className="text-button" href="#settings">
          查看接入设置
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
          工作区库存
        </h2>
        <span className="spacer" />
        <small>已提交的预留实时反映在可用量中</small>
      </header>
      {stock.error ? (
        <ErrorNote error={stock.error} />
      ) : !stock.data ? (
        <Loading />
      ) : !stock.data.length ? (
        <Empty title="当前租户没有本地库存" />
      ) : (
        stock.data.map((item) => (
          <article className="stock-row" key={item.sku}>
            <span className={'icon-tile ' + (item.available ? 'blue' : 'gray')}>
              <Boxes size={21} />
            </span>
            <div>
              <b>{item.name}</b>
              <code>{item.sku}</code>
            </div>
            <div>
              <small>发货仓</small>
              <b>{item.warehouse}</b>
            </div>
            <div>
              <small>单件重量</small>
              <b>{item.weight_grams} g</b>
            </div>
            <div>
              <small>库存版本</small>
              <b>v{item.version}</b>
            </div>
            <div>
              <small>可用量</small>
              <strong>{item.available} 件</strong>
            </div>
            <span className={'badge ' + (item.available ? 'green' : 'amber')}>
              {item.available ? (
                <>
                  <Check size={13} />
                  有货
                </>
              ) : (
                '缺货'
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
        <div className="runtime-links" role="navigation" aria-label="工具中心视图">
          <a href="#tools" aria-current={!view ? 'page' : undefined}>
            <Braces size={16} />
            工具目录 <span>{data.tools.length}</span>
          </a>
          <a href="#tools?tab=agents" aria-current={view === 'agents' ? 'page' : undefined}>
            <ShieldCheck size={16} />
            Agent 授权
          </a>
          <a href="#tools?tab=inventory" aria-current={view === 'inventory' ? 'page' : undefined}>
            <ClipboardList size={16} />
            库存账本
          </a>
        </div>
        <span className="spacer" />
        <button className="btn compact" onClick={() => exportJson('tool-catalog', data)}>
          <FileDown size={15} />
          导出工具清单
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
