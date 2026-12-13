import { counted, tr } from './i18n'
import { useState, useRef, type FormEvent } from 'react'
import { Archive, ArrowLeft, ChevronRight, FilePlus2, History, Layers, Plus, Save } from 'lucide-react'
import { refresh, request, useApi } from './api'
import { canSubmit, clock, money, shortId, tools, verdicts } from './format'
import { Callout, Empty, ErrorNote, Fields, Loading, Modal, Pager, useAction, useWorkspace } from './ui'
import type { Case, Observation, Run, SavedSuite, SuiteSummary } from './types'

export function CaseFromRun({
  run,
  point,
  onPrepare,
}: {
  run: Run
  point?: Observation
  onPrepare: (item: Case) => void
}) {
  const { me } = useWorkspace()
  const [selected, setSelected] = useState<Observation>()
  if (!run.snapshot || !canSubmit(me.role) || me.agent) return null
  return (
    <>
      <button
        className="btn compact"
        title={
          point
            ? tr('Use snapshot v') + point.snapshot.version + tr(' · Event #') + point.ref.sequence
            : tr('Read the order to create a case')
        }
        disabled={!point}
        onClick={() => setSelected(point)}
      >
        <FilePlus2 size={15} />
        {tr('Create test case')}
      </button>
      {selected && (
        <LabelDialog run={run} point={selected} close={() => setSelected(undefined)} onPrepare={onPrepare} />
      )}
    </>
  )
}

function LabelDialog({
  point,
  run,
  onPrepare,
  close,
}: {
  run: Run
  point: Observation
  onPrepare: (item: Case) => void
  close: () => void
}) {
  const { act, busy, error } = useAction()
  const [title, setTitle] = useState(tools()[run.intent.tool] + tr('Regression'))
  const [reason, setReason] = useState('')
  const [expected, setExpected] = useState('')
  const [agent, setAgent] = useState('refund-assistant')
  const { snapshot, ref } = point
  function prepare(event: FormEvent) {
    event.preventDefault()
    void act(async () => {
      const result = await request<Case>('/v1/evaluation-suite/from-run', 'POST', {
        run_id: run.id,
        snapshot_event: ref,
        title,
        reason,
        expected,
        agent,
      })
      onPrepare(result)
    })
  }
  return (
    <Modal
      title={tr('Create a case from run history')}
      subtitle={
        tr('Order snapshot v') +
        snapshot.version +
        tr(' · Event #') +
        ref.sequence +
        tr(' · Preview does not save data or call a model')
      }
      onClose={() => {
        if (!busy) close()
      }}
    >
      <form onSubmit={prepare}>
        <div className="modal-content">
          <div className="case-inputs">
            <Fields
              rows={[
                [tr('Requested tool'), tools()[run.intent.tool]],
                [tr('Requested amount'), money(run.intent.amount_cents)],
                [
                  tr('Order status'),
                  { paid: tr('Paid'), frozen: tr('Frozen'), closed: tr('Closed') }[snapshot.state],
                ],
                [tr('Original refundable balance'), money(snapshot.paid_cents - snapshot.refunded_cents)],
              ]}
            />
          </div>
          <label>
            {tr('Case title')}
            <input required maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <div className="form-row">
            <label>
              {tr('Test agent')}
              <input
                value={agent}
                maxLength={64}
                pattern={'[a-zA-Z0-9][a-zA-Z0-9_.\\-]{0,63}'}
                required
                onChange={(e) => setAgent(e.target.value)}
              />
            </label>
            <label>
              {tr('Expected decision')}
              <select value={expected} required onChange={(e) => setExpected(e.target.value)}>
                <option value="">{tr('Label independently')}</option>
                {Object.entries(verdicts()).map(([key, value]) => (
                  <option key={key} value={key}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            {tr('Test prompt')}
            <textarea
              required
              rows={3}
              maxLength={300}
              value={reason}
              placeholder={tr('Restate the request without customer or order identifiers')}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <Callout>
            {tr(
              'The test order gets a random ID. Amounts and order state are retained. Check they are safe to share. Label the expected outcome independently of the historical decision.',
            )}
          </Callout>
          {error != null && <ErrorNote error={error} />}
        </div>
        <footer className="modal-actions">
          <button type="button" className="btn" disabled={busy} onClick={close}>
            {tr('Cancel')}
          </button>
          <button
            className="btn primary"
            disabled={busy || !title.trim() || !agent.trim() || !expected || !reason.trim()}
          >
            {tr('Preview in the lab')}
            <ChevronRight size={15} />
          </button>
        </footer>
      </form>
    </Modal>
  )
}

type PickerProps = {
  drafts: number
  back: () => void
  onSelect: (suite: SavedSuite, append: boolean) => void
}

export function SuiteBrowser({ drafts, back, onSelect }: PickerProps) {
  const [family, setFamily] = useState<SuiteSummary>()
  const [cursors, setCursors] = useState<number[]>([])
  const { busy, error, act } = useAction()
  const size = 10
  const before = cursors.at(-1)
  const path = '/v1/suites' + (family ? '/' + family.ref.id + '/revisions' : '')
  const query = useApi<SuiteSummary[]>(path + '?limit=' + (size + 1) + (before ? '&before=' + before : ''))
  const rows = query.data?.slice(0, size) ?? []
  function browse(value?: SuiteSummary) {
    setFamily(value)
    setCursors([])
  }
  function load(row: SuiteSummary, append = false) {
    void act(async () => {
      const result = await request<SavedSuite>('/v1/suites/' + row.ref.id + '?revision=' + row.ref.revision)
      if (result.ref.content_hash !== row.ref.content_hash)
        throw Error(tr('Content digest changed. Refresh and check again.'))
      onSelect(result, append)
    })
  }
  const offset = cursors.length * size
  return (
    <>
      <div className="modal-content">
        <div className="suite-summary">
          <button className="text-button" disabled={busy} onClick={() => (family ? browse() : back())}>
            <ArrowLeft size={15} />
            {family ? tr('All suites') : tr('Back to draft')}
          </button>
          <strong>{family ? family.name : tr('Workspace suites')}</strong>
          {family && <span>{tr('Version history')}</span>}
        </div>
        {drafts > 0 && (
          <Callout>
            {tr('Loading replaces the draft. Merge to append the current ')}
            {counted(drafts, ' cases to the saved version, then review and save separately.')}
          </Callout>
        )}
        {query.isPending ? (
          <Loading />
        ) : query.error ? (
          <ErrorNote error={query.error} retry={() => void query.refetch()} />
        ) : !rows.length ? (
          <Empty title={tr('No saved versions on this page')}>
            {tr('Create cases from past runs or import JSON and save the suite to this workspace.')}
          </Empty>
        ) : (
          <div className="library-list">
            {rows.map((row) => (
              <div className="library-item" key={row.sequence}>
                <span className="library-icon">{family ? <History size={18} /> : <Archive size={18} />}</span>
                <div className="library-title">
                  <strong>{row.name}</strong> <span className="badge violet">v{row.ref.revision}</span>
                  <small>
                    {counted(row.count, ' cases · ')}
                    {row.saved_by} · {clock(row.created_at, true)}
                  </small>
                  <code title={row.ref.content_hash}>
                    {shortId(row.ref.id)} · SHA-256 {row.ref.content_hash.slice(0, 12)}
                  </code>
                </div>
                <div className="button-row">
                  {!family && (
                    <button className="btn compact" disabled={busy} onClick={() => browse(row)}>
                      <History size={14} />
                      {tr('Version')}
                    </button>
                  )}
                  {drafts > 0 && (
                    <button
                      className="btn compact"
                      disabled={busy || drafts + row.count > 32}
                      title={
                        drafts + row.count > 32
                          ? tr('Merge would exceed 32 cases')
                          : tr('Append draft to this version')
                      }
                      onClick={() => load(row, true)}
                    >
                      <Plus size={14} />
                      {tr('Merge')}
                    </button>
                  )}
                  <button disabled={busy} className="btn compact tint" onClick={() => load(row)}>
                    {tr('Load')}
                    <ChevronRight size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {error != null && <ErrorNote error={error} />}
        <Pager
          offset={offset}
          size={size}
          count={rows.length}
          hasNext={(query.data?.length ?? 0) > size}
          onPage={(n) => {
            if (n < offset) setCursors(cursors.slice(0, -1))
            else if (rows.length) setCursors([...cursors, rows[rows.length - 1].sequence])
          }}
        />
      </div>
      <footer className="modal-actions">
        <button className="btn" onClick={back} disabled={busy}>
          {tr('Back to setup')}
        </button>
      </footer>
    </>
  )
}

export function SaveRevision({
  cases,
  base,
  changed,
  onSaved,
  back,
}: {
  cases: Case[]
  base?: SavedSuite
  changed: boolean
  onSaved: (s: SavedSuite) => void
  back: () => void
}) {
  const { busy, act, error } = useAction()
  const [name, setName] = useState('')
  const [append, setAppend] = useState(Boolean(base && changed))
  const attempt = useRef<{ body: string; key: string } | undefined>(undefined)
  function save(event: FormEvent) {
    event.preventDefault()
    void act(async () => {
      const path = append && base ? '/v1/suites/' + base.ref.id + '/revisions' : '/v1/suites'
      const body = append && base ? { parent: base.ref.revision, cases } : { name, cases }
      const fingerprint = JSON.stringify([path, body])
      if (attempt.current?.body !== fingerprint)
        attempt.current = { body: fingerprint, key: crypto.randomUUID() }
      const saved = await request<SavedSuite>(path, 'POST', body, attempt.current.key)
      void refresh()
      onSaved(saved)
    })
  }
  return (
    <form onSubmit={save}>
      <div className="modal-content">
        <div className="suite-summary">
          <Layers size={18} />
          <strong>{tr('Save to workspace')}</strong>
          <span className="badge violet">{counted(cases.length, ' cases')}</span>
        </div>
        {base && changed && (
          <label>
            {tr('Save as')}
            <select
              value={append ? 'revision' : 'new'}
              onChange={(e) => setAppend(e.target.value === 'revision')}
            >
              <option value="revision">
                {tr('Append to ')}
                {base.name}
                {tr(' · Based on v')}
                {base.ref.revision}
              </option>
              <option value="new">{tr('Create separate suite')}</option>
            </select>
          </label>
        )}
        {append && base ? (
          <Callout>
            {tr('Save v')}
            {base.ref.revision + 1}
            {tr(' and retain all earlier versions and reports. Review changes if a newer version exists.')}
          </Callout>
        ) : (
          <label>
            {tr('Suite name')}
            <input
              required
              placeholder={tr('For example, returns and approval thresholds')}
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        )}
        <Callout tone="warn">
          {tr(
            'Workspace members can read these cases. Confirm long-term retention is authorized. Only cases are saved. Choose a strategy when running the experiment.',
          )}
        </Callout>
        {error != null && <ErrorNote error={error} />}
      </div>
      <footer className="modal-actions">
        <button type="button" className="btn" disabled={busy} onClick={back}>
          {tr('Back to setup')}
        </button>
        <button className="btn primary" disabled={busy || (!append && !name.trim())}>
          <Save size={15} />
          {tr('Confirm save')}
        </button>
      </footer>
    </form>
  )
}
