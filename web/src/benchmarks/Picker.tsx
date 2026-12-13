import { useState } from 'react'
import { ArrowLeft, Check, FileClock, Plus } from 'lucide-react'
import type { DecisionSource } from '../../../sdk/typescript/src/benchmarks'
import { useApi } from '../api'
import { clock, shortId } from '../format'
import { SelectSession } from '../experiments/Source'
import { Callout, ErrorNote, Loading, Modal } from '../ui'
import { draft, maxDecisionPoints, pickName, sourceUrl, type Entry } from './model'

function Nodes({ data, rows, add }: { data: DecisionSource; rows: Entry[]; add: (items: Entry[]) => void }) {
  const ids = rows.map((r) => r.point.event.sequence)
  const [selected, pick] = useState<number[]>(() =>
    data.points
      .map((p) => p.event.sequence)
      .filter((seq) => !ids.includes(seq))
      .slice(0, maxDecisionPoints - ids.length),
  )
  if (!data.points.length) return <Callout>这次会话还没有可用的工具提议。</Callout>
  return (
    <>
      <div className="dc-picker-info">
        <span>
          <FileClock size={15} />
          {shortId(data.id)} · {data.points[0].agent}
        </span>
        <b>
          已选 {selected.length} / {maxDecisionPoints - rows.length}
        </b>
      </div>
      <p>提议发生前的输入将作为题面。原选择只用来填写初始标签。</p>
      <div className="dc-nodes">
        {data.points.map((p) => {
          const id = p.event.sequence,
            active = selected.includes(id),
            included = ids.includes(id)
          return (
            <button
              key={id}
              type="button"
              aria-pressed={active}
              disabled={included || (!active && selected.length >= maxDecisionPoints - rows.length)}
              onClick={() => pick(active ? selected.filter((v) => v !== id) : [...selected, id])}
            >
              <span className="dc-mark">{(active || included) && <Check size={14} />}</span>
              <span>
                <strong>
                  #{id} · {pickName(p.original)}
                </strong>
                <small>
                  {clock(p.at)} · 已取得 {p.observed.length} 条观察
                </small>
              </span>
              <small>{included ? '已添加' : p.options.length + ' 项候选'}</small>
            </button>
          )
        })}
      </div>
      <div className="button-row">
        <span className="spacer" />
        <button
          className="btn primary"
          disabled={!selected.length}
          onClick={() =>
            add(data.points.filter((p) => selected.includes(p.event.sequence)).map((p) => draft(data, p)))
          }
        >
          <Plus size={15} />
          添加 {selected.length} 个节点
        </button>
      </div>
    </>
  )
}

export function Picker({
  rows,
  add,
  close,
}: {
  rows: Entry[]
  add: (items: Entry[]) => void
  close: () => void
}) {
  const [id, pick] = useState('')
  const source = useApi<DecisionSource>(sourceUrl(id), !!id)
  return (
    <Modal title={id ? '选择决策点' : '选择业务会话'} size="wide" onClose={close}>
      {id ? (
        <div className="modal-content dc-picker">
          <button className="text-button muted" onClick={() => pick('')}>
            <ArrowLeft size={14} />
            其他会话
          </button>
          {source.error ? (
            <ErrorNote error={source.error} retry={() => void source.refetch()} />
          ) : source.data ? (
            <Nodes key={id} data={source.data} rows={rows} add={add} />
          ) : (
            <Loading />
          )}
        </div>
      ) : (
        <SelectSession pick={pick} close={close} />
      )}
    </Modal>
  )
}
