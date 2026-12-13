import { counted, tr } from '../i18n'
import { ArrowUpRight, Workflow } from 'lucide-react'
import type { Manifest } from '../../../sdk/typescript/src/runtime'
import { symbol, title } from './model'
import { Identifier } from '../design/Identifier'
import './bindings.css'

type Connections = Map<string, string[]>
function append(target: Connections, name: string, field: string) {
  const fields = target.get(name) ?? []
  fields.push(field)
  target.set(name, fields)
}

function Flow({ connected }: { connected: boolean }) {
  return (
    <svg
      aria-hidden="true"
      className={connected ? '' : 'no-edge'}
      width="28"
      height="16"
      viewBox="0 0 28 16"
      fill="none"
      stroke="currentColor"
    >
      <path d="M0 8h28m-17-5 5 5-5 5" />
    </svg>
  )
}

export function ToolLabel({ name }: { name: string }) {
  const alias = title(name)
  return alias === name ? <Identifier name={name} /> : alias
}

function Neighbors({ links, empty, follow }: { links: Connections; empty: string; follow: () => void }) {
  if (!links.size) return <span className="binding-empty">{empty}</span>
  return (
    <div className="binding-links">
      {[...links].map(([name, fields]) => {
        const Icon = symbol(name)
        return (
          <a href={'#tools/' + name} key={name} onClick={follow}>
            <span>
              <Icon size={15} />
              <ToolLabel name={name} />
              <ArrowUpRight size={13} />
            </span>
            <code>{fields.join(' · ')}</code>
          </a>
        )
      })}
    </div>
  )
}

export function Bindings({ tool, tools, follow }: { tool: Manifest; tools: Manifest[]; follow: () => void }) {
  const sources: Connections = new Map()
  const consumers: Connections = new Map()
  for (const [key, port] of Object.entries(tool.inputs)) {
    if (port.source) append(sources, port.source, port.field ?? key)
  }
  for (const other of tools) {
    for (const [key, port] of Object.entries(other.inputs)) {
      if (port.source === tool.name) append(consumers, other.name, port.field ?? key)
    }
  }
  const Icon = symbol(tool.name)
  if (!sources.size && !consumers.size) return null
  return (
    <section className="tool-bindings" aria-label={tr('Tool field dependencies')}>
      <header>
        <Workflow size={15} />
        <b>{tr('Field flow')}</b>
        <small>{tr('Current catalog · Direct links')}</small>
      </header>
      <div className="binding-map">
        <Neighbors links={sources} empty={tr('No upstream tools')} follow={follow} />
        <Flow connected={sources.size > 0} />
        <div className="binding-self">
          <span>
            <Icon size={16} />
            <ToolLabel name={tool.name} />
          </span>
          <small>
            {counted(Object.keys(tool.inputs).length, ' inputs · ')}
            {Object.keys(tool.outputs).length}
            {tr(' outputs')}
          </small>
        </div>
        <Flow connected={consumers.size > 0} />
        <Neighbors links={consumers} empty={tr('No downstream tools')} follow={follow} />
      </div>
    </section>
  )
}
