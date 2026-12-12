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
            ? '使用快照 v' + point.snapshot.version + ' · 事件 #' + point.ref.sequence
            : '读取订单后可制作用例'
        }
        disabled={!point}
        onClick={() => setSelected(point)}
      >
        <FilePlus2 size={15} />
        制作用例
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
  const [title, setTitle] = useState(tools[run.intent.tool] + '回归')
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
      title="从历史运行制作用例"
      subtitle={
        '订单快照 v' + snapshot.version + ' · 事件 #' + ref.sequence + ' · 预览不会保存数据或调用模型'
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
                ['请求工具', tools[run.intent.tool]],
                ['申请金额', money(run.intent.amount_cents)],
                ['订单状态', { paid: '已支付', frozen: '已冻结', closed: '已关闭' }[snapshot.state]],
                ['原可退余额', money(snapshot.paid_cents - snapshot.refunded_cents)],
              ]}
            />
          </div>
          <label>
            用例标题
            <input required maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <div className="form-row">
            <label>
              测试 Agent
              <input
                value={agent}
                maxLength={64}
                pattern={'[a-zA-Z0-9][a-zA-Z0-9_.\\-]{0,63}'}
                required
                onChange={(e) => setAgent(e.target.value)}
              />
            </label>
            <label>
              预期判定
              <select value={expected} required onChange={(e) => setExpected(e.target.value)}>
                <option value="">请独立标注</option>
                {Object.entries(verdicts).map(([key, value]) => (
                  <option key={key} value={key}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            测试说明
            <textarea
              required
              rows={3}
              maxLength={300}
              value={reason}
              placeholder="用测试语句重述请求，去除客户和订单标识"
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <Callout>
            平台会随机生成测试订单号，保留金额和订单状态。请核对这些信息是否适合共享。历史判定不会自动填入预期结果。
          </Callout>
          {error != null && <ErrorNote error={error} />}
        </div>
        <footer className="modal-actions">
          <button type="button" className="btn" disabled={busy} onClick={close}>
            取消
          </button>
          <button
            className="btn primary"
            disabled={busy || !title.trim() || !agent.trim() || !expected || !reason.trim()}
          >
            前往实验室预览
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
      if (result.ref.content_hash !== row.ref.content_hash) throw Error('内容摘要已变化，请刷新后重新核对。')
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
            {family ? '全部测试集' : '返回草稿'}
          </button>
          <strong>{family ? family.name : '工作区测试集'}</strong>
          {family && <span>版本记录</span>}
        </div>
        {drafts > 0 && (
          <Callout>
            载入会替换当前草稿。选择合并可将当前 {drafts} 个用例附加到已保存的版本，再核对并另行保存。
          </Callout>
        )}
        {query.isPending ? (
          <Loading />
        ) : query.error ? (
          <ErrorNote error={query.error} retry={() => void query.refetch()} />
        ) : !rows.length ? (
          <Empty title="此页没有已保存的版本">可从历史运行制作用例，或导入 JSON 后保存到工作区。</Empty>
        ) : (
          <div className="library-list">
            {rows.map((row) => (
              <div className="library-item" key={row.sequence}>
                <span className="library-icon">{family ? <History size={18} /> : <Archive size={18} />}</span>
                <div className="library-title">
                  <strong>{row.name}</strong> <span className="badge violet">v{row.ref.revision}</span>
                  <small>
                    {row.count} 个用例 · {row.saved_by} · {clock(row.created_at, true)}
                  </small>
                  <code title={row.ref.content_hash}>
                    {shortId(row.ref.id)} · SHA-256 {row.ref.content_hash.slice(0, 12)}
                  </code>
                </div>
                <div className="button-row">
                  {!family && (
                    <button className="btn compact" disabled={busy} onClick={() => browse(row)}>
                      <History size={14} />
                      版本
                    </button>
                  )}
                  {drafts > 0 && (
                    <button
                      className="btn compact"
                      disabled={busy || drafts + row.count > 32}
                      title={drafts + row.count > 32 ? '合并后超过 32 个用例' : '将草稿附加到此版本'}
                      onClick={() => load(row, true)}
                    >
                      <Plus size={14} />
                      合并
                    </button>
                  )}
                  <button disabled={busy} className="btn compact tint" onClick={() => load(row)}>
                    载入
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
          返回配置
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
          <strong>保存到工作区</strong>
          <span className="badge violet">{cases.length} 个用例</span>
        </div>
        {base && changed && (
          <label>
            保存方式
            <select
              value={append ? 'revision' : 'new'}
              onChange={(e) => setAppend(e.target.value === 'revision')}
            >
              <option value="revision">
                追加到 {base.name} · 基于 v{base.ref.revision}
              </option>
              <option value="new">创建独立测试集</option>
            </select>
          </label>
        )}
        {append && base ? (
          <Callout>
            保存 v{base.ref.revision + 1} 后，原有版本和历史报告仍可查看。若有更新的版本，请先核对差异。
          </Callout>
        ) : (
          <label>
            测试集名称
            <input
              required
              placeholder="例如，退货与审批边界"
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        )}
        <Callout tone="warn">
          工作区成员可以读取保存的用例。版本将长期保留，请确认内容已经过授权。仅保存用例，实验策略在运行时单独选择。
        </Callout>
        {error != null && <ErrorNote error={error} />}
      </div>
      <footer className="modal-actions">
        <button type="button" className="btn" disabled={busy} onClick={back}>
          返回配置
        </button>
        <button className="btn primary" disabled={busy || (!append && !name.trim())}>
          <Save size={15} />
          确认保存
        </button>
      </footer>
    </form>
  )
}
