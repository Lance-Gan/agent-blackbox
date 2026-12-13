import { counted, tr } from '../i18n'
import { ExperimentGuide } from './Guide'
import { useState } from 'react'
import {
  ArrowRight,
  Bot,
  ChevronRight,
  FileClock,
  FlaskConical,
  GitCompareArrows,
  Layers3,
  Plus,
} from 'lucide-react'
import type {
  RuntimeExperimentSummary,
  RuntimeExperimentReport,
} from '../../../sdk/typescript/src/experiments'
import type { BranchDetail } from '../../../sdk/typescript/src/simulation'
import { useApi } from '../api'
import { canSubmit, clock, shortId } from '../format'
import { Callout, Empty, ErrorNote, Loading, Pager, useWorkspace } from '../ui'
import { simulations, validId } from '../time/model'
import { endpoint, fromBranch, home, reportUrl } from './model'
import Composer from './Composer'
import Report from './Report'

function History() {
  const { me, launch } = useWorkspace()
  const create = canSubmit(me.role)
  const [offset, set] = useState(0)
  const size = 10
  const history = useApi<RuntimeExperimentSummary[]>(endpoint + '?limit=' + (size + 1) + '&offset=' + offset)
  const rows = history.data ?? []
  return (
    <>
      <ExperimentGuide
        label={tr('Local v1 vs v2 · Isolated')}
        title={tr('Compare plans and outcomes step by step')}
        description={tr(
          'Fork the same history to compare stop reasons, outputs and cost under shortages, timeouts or worker loss.',
        )}
        steps={[
          [FileClock, tr('Pin source'), tr('Select recorded observations')],
          [Layers3, tr('Run in pairs'), tr('Up to 8 scenarios and 16 branches')],
          [FlaskConical, tr('Inspect differences'), tr('Trace regressions and extra calls per case')],
        ]}
      >
        {create && (
          <a className="btn primary" href={home + '/new'}>
            <Plus size={15} />
            {tr('New session evaluation')}
          </a>
        )}
        {create && me.mode === 'demo' && (
          <a className="btn" href="#simulation/drill">
            <FlaskConical size={15} />
            {tr(' Recovery drill')}
          </a>
        )}
        <a className="btn" href="#time?kind=session">
          <FileClock size={15} />
          {tr('View session history')}
        </a>
      </ExperimentGuide>
      <section className="panel ev-archive">
        <header className="panel-head">
          <h2>
            <GitCompareArrows size={17} />
            {tr('Evaluation history')}
          </h2>
          <span className="spacer" />
          <a className="text-button" href="#simulation">
            {tr('Branch lab')}
            <ArrowRight size={14} />
          </a>
        </header>
        {history.error ? (
          <ErrorNote error={history.error} retry={() => void history.refetch()} />
        ) : history.isPending ? (
          <Loading />
        ) : !rows.length ? (
          <Empty title={tr('No session evaluations yet')}>
            <p>
              {tr(
                'Create an evaluation from an existing session. To try it, reserve stock and open Time Machine while approval is pending.',
              )}
            </p>
            {create && (
              <button className="btn compact" onClick={() => launch()}>
                <Bot size={15} />
                {tr('Run agent')}
              </button>
            )}
          </Empty>
        ) : (
          rows.slice(0, size).map((row) => (
            <a key={row.id} href={reportUrl(row.id)}>
              <span className="icon-tile violet">
                <Layers3 size={16} />
              </span>
              <div>
                <b>{row.name}</b>
                <small>{shortId(row.id)}</small>
              </div>
              <div>
                {counted(row.count, ' items · ')}
                {counted(row.count * 2, ' branches total')}
                <small>local-v1 → local-v2</small>
              </div>
              <div>
                <code>{row.dataset_hash.slice(0, 12)}</code>
                <small>{tr('Dataset digest')}</small>
              </div>
              <div>
                {clock(row.created_at, true)}
                <small>
                  {tr('Requester · ')}
                  {row.submitter}
                </small>
              </div>
              <ChevronRight size={16} />
            </a>
          ))
        )}
        <Pager offset={offset} size={size} count={rows.length} hasNext={rows.length > size} onPage={set} />
      </section>
    </>
  )
}

function BranchCase({ id }: { id: string }) {
  const item = useApi<BranchDetail>(simulations + '/' + id)
  if (item.error) return <ErrorNote error={item.error} retry={() => void item.refetch()} />
  if (!item.data) return <Loading />
  if (item.data.kind !== 'session')
    return (
      <Callout tone="warn">{tr('This is an order branch. Create a case from the order replay.')}</Callout>
    )
  return (
    <>
      <Callout>
        {tr(
          'Restored the historical event and branch conditions. Check the expected outcome and fields independently.',
        )}
      </Callout>
      <Composer initial={fromBranch(item.data)} />
    </>
  )
}

function Existing({ id, duplicate }: { id: string; duplicate: boolean }) {
  const item = useApi<RuntimeExperimentReport>(endpoint + '/' + id, true, duplicate ? undefined : 6000)
  if (item.error) return <ErrorNote error={item.error} retry={() => void item.refetch()} />
  if (!item.data) return <Loading />
  return duplicate ? <Composer initial={item.data.spec} /> : <Report row={item.data} />
}
export default function Experiments() {
  const { me } = useWorkspace()
  const [, , view, id, ...extra] = location.hash.split('?')[0].split('/')
  const submit = canSubmit(me.role)
  if (!view) return <History />
  if (!extra.length) {
    if (submit && view === 'new' && (id === undefined || validId(id))) return <Composer source={id} />
    if (validId(id)) {
      if (submit && view === 'branch') return <BranchCase id={id} />
      if (view === 'report' || (submit && view === 'repeat'))
        return <Existing id={id} duplicate={view === 'repeat'} />
    }
  }
  return (
    <Callout tone="warn">
      {tr('Invalid evaluation link or insufficient permission to start an experiment.')}
      <a href={home}>{tr('Back to evaluations')}</a>
    </Callout>
  )
}
