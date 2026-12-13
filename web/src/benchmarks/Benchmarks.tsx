import { counted, tr } from '../i18n'
import { VersionPair } from '../design/Compare'
import { ExperimentGuide } from '../experiments/Guide'
import { useState } from 'react'
import {
  ArrowRight,
  Bot,
  ChevronRight,
  GitCompareArrows,
  History,
  Plus,
  ScanSearch,
  Split,
  ShieldCheck,
} from 'lucide-react'
import type { BenchmarkReport, BenchmarkSummary } from '../../../sdk/typescript/src/benchmarks'
import { useApi } from '../api'
import { canSubmit, clock, shortId } from '../format'
import { Callout, Empty, ErrorNote, Loading, Pager, useWorkspace } from '../ui'
import { base, home, reportUrl, statusNames } from './model'
import { Builder } from './Builder'
import { Admission } from './Release'
import { Report } from './Report'
import './benchmarks.css'

function Index() {
  const { me, launch } = useWorkspace()
  const [offset, page] = useState(0)
  const size = 10
  const list = useApi<BenchmarkSummary[]>(base + '?limit=' + (size + 1) + '&offset=' + offset, true, 8000)
  const rows = list.data ?? []
  return (
    <>
      <ExperimentGuide
        label={tr('Tool choice · Fixed inputs')}
        title={tr('Compare tool choices across versions')}
        description={tr(
          'Compare choices, violations, latency and cost using only information available before each proposal. Each prediction selects the next step without invoking business tools.',
        )}
        steps={[
          [ScanSearch, tr('Review samples'), tr('Label expected and forbidden choices')],
          [Split, tr('Pin shared inputs'), tr('Only observations before the chosen event')],
          [ShieldCheck, tr('Score each choice'), tr('Any regression or violation blocks a pass')],
        ]}
      >
        {canSubmit(me.role) && (
          <a className="btn primary" href={home + '/new'}>
            <Plus size={16} />
            {tr('New model comparison')}
          </a>
        )}
        <a className="btn" href="#time">
          <History size={15} />
          {tr('Select from replay')}
        </a>
      </ExperimentGuide>
      <Admission />
      <section className="panel dc-list">
        <header className="panel-head wrap">
          <h2>
            <GitCompareArrows size={16} />
            {tr('Model comparisons')}
          </h2>
          <span className="spacer" />
          <a className="text-button" href="#lab/sessions">
            {tr('Retest full path')}
            <ArrowRight size={14} />
          </a>
        </header>
        {list.error ? (
          <ErrorNote error={list.error} retry={() => void list.refetch()} />
        ) : !list.data ? (
          <Loading />
        ) : !rows.length ? (
          <Empty title={tr('No comparisons yet')}>
            <p>
              {tr('Run a stock reservation. While approval is pending you can compare each tool choice.')}
            </p>
            {canSubmit(me.role) && (
              <button className="btn" onClick={() => launch()}>
                <Bot size={14} />
                {tr('Run agent')}
              </button>
            )}
          </Empty>
        ) : (
          rows.slice(0, size).map((r) => (
            <a key={r.id} className="dc-entry" href={reportUrl(r.id)}>
              <span className="icon-tile violet">
                <Split size={17} />
              </span>
              <div>
                <strong>{r.name}</strong>
                <small>
                  {shortId(r.id)} · {counted(r.total / 2, ' nodes')}
                </small>
              </div>
              <div>
                <b>
                  <VersionPair baseline={r.baseline} candidate={r.candidate} />
                </b>
                <small>
                  {r.mode === 'local' ? tr('Local strategy') : tr('Remote predictions')} · {r.completed} /{' '}
                  {r.total}
                </small>
              </div>
              <div>
                <b>{clock(r.created_at, true)}</b>
                <small>{r.submitter}</small>
              </div>
              <span
                className={
                  'badge ' +
                  (r.passed ? 'green' : r.passed === false || r.status === 'failed' ? 'red' : 'gray')
                }
              >
                {r.passed == null
                  ? statusNames()[r.status]
                  : r.passed
                    ? tr('Criteria met')
                    : tr('Criteria missed')}
              </span>
              <ChevronRight size={15} />
            </a>
          ))
        )}
        <Pager offset={offset} size={size} count={rows.length} hasNext={rows.length > size} onPage={page} />
      </section>
    </>
  )
}

function Existing({ id, repeat }: { id: string; repeat: boolean }) {
  const query = useApi<BenchmarkReport>(base + '/' + id, true, repeat ? undefined : 3500)
  if (query.error) return <ErrorNote error={query.error} retry={() => void query.refetch()} />
  if (!query.data) return <Loading text={tr('Checking comparison history')} />
  if (repeat && query.data.error === 'benchmark.dispatch_unknown')
    return (
      <Callout tone="warn">
        {tr('The last remote result is unknown. Check charges first.')}
        <a className="text-button" href={reportUrl(id)}>
          {tr('View original')}
        </a>
      </Callout>
    )
  return repeat ? <Builder repeat={query.data.preview.spec} /> : <Report row={query.data} />
}
export default function Benchmarks() {
  const { me } = useWorkspace()
  const [path, ...parts] = location.hash.split('?')
  const query = parts.join('?')
  const [, , view, id, ...extra] = path.split('/')
  const mayCreate = canSubmit(me.role)
  if (!view && !id && !extra.length) return <Index />
  if (!extra.length) {
    if (view === 'new' && mayCreate && (!id || /^ses_[0-9a-f]{32}$/.test(id)))
      return <Builder source={id} query={query} />
    if (id && /^bench_[0-9a-f]{32}$/.test(id) && (view === 'report' || (view === 'repeat' && mayCreate)))
      return <Existing id={id} repeat={view === 'repeat'} />
  }
  return (
    <Callout tone="warn">
      {tr('Invalid link or insufficient permission to start a comparison.')}
      <a className="text-button" href={home}>
        {tr('Back to comparisons')}
      </a>
    </Callout>
  )
}
