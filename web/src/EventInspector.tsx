import { useState } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  BookCheck,
  CheckCircle2,
  CircleAlert,
  Download,
  Fingerprint,
  GitBranch,
  History,
  Link2,
  ShieldCheck,
  SquareArrowOutUpRight,
} from 'lucide-react'
import { request, useApi } from './api'
import { auditUrl, matchesPin, readPin, type EventPin } from './eventPin'
import { clock, events, shortId } from './format'
import { atUrl, validId } from './time/model'
import type { AuditEvent } from './types'
import { Callout, CopyButton, ErrorNote, exportJson, Json, Loading, useAction, useWorkspace } from './ui'
import './eventInspector.css'

type Origin = { id: string; name: string; url: string; replay?: string }
export function related(event: AuditEvent): Origin | undefined {
  const { session_id, benchmark_id, experiment_id } = event.data
  if (event.run_id && validId(event.run_id)) {
    return {
      id: event.run_id,
      name: '订单任务',
      url: '#runs/' + event.run_id,
      replay: atUrl('order', event.run_id, event),
    }
  }
  if (typeof session_id === 'string' && /^ses_[a-f0-9]{32}$/.test(session_id)) {
    return {
      id: session_id,
      name: 'Agent 会话',
      url: '#agents/' + session_id,
      replay: atUrl('session', session_id, event),
    }
  }
  if (typeof benchmark_id === 'string' && /^bench_[a-f0-9]{32}$/.test(benchmark_id))
    return { id: benchmark_id, name: '模型对照', url: '#lab/decisions/report/' + benchmark_id }
  if (typeof experiment_id === 'string' && /^trial_[a-f0-9]{32}$/.test(experiment_id))
    return { id: experiment_id, name: '会话回归', url: '#lab/sessions/report/' + experiment_id }
}
type Integrity = {
  matched_event?: EventPin
  valid: boolean
  checked: number
  hash?: string
  first_invalid: number | null
}

function Check({ event }: { event: AuditEvent }) {
  const [integrity, save] = useState<Integrity>()
  const { act, busy, error } = useAction()
  const verify = () =>
    void act(async () => {
      save(undefined)
      save(
        await request<Integrity>('/v1/audit/verify?sequence=' + event.sequence + '&event_hash=' + event.hash),
      )
    })
  const valid =
    integrity &&
    integrity.valid &&
    !!integrity.matched_event &&
    matchesPin(event, integrity.matched_event) &&
    integrity.checked >= event.sequence &&
    (integrity.checked !== event.sequence || integrity.hash === event.hash)
  return (
    <div className="ei-check">
      <div>
        {integrity ? (
          valid ? (
            <CheckCircle2 size={20} />
          ) : (
            <CircleAlert size={20} />
          )
        ) : (
          <ShieldCheck size={20} />
        )}
        <div role="status">
          <strong>
            {!integrity
              ? '链接与事件摘要一致'
              : valid
                ? '审计链校验通过'
                : integrity.first_invalid
                  ? '事件 #' + integrity.first_invalid + ' 校验失败'
                  : '校验结果未覆盖此事件'}
          </strong>
          <p>
            {valid
              ? '已从首条事件校验到 #' + integrity.checked + '，包含当前事件。'
              : integrity
                ? '请核对独立保管的链头及原始归档。'
                : '完整性校验由服务端读取当前工作区全链，不会下载所有事件。'}
          </p>
        </div>
        <button className="btn compact" disabled={busy} onClick={verify}>
          <BookCheck size={15} />
          {busy ? '正在校验' : integrity ? '重新校验' : '校验完整性'}
        </button>
      </div>
      {error != null && <ErrorNote error={error} />}
      {valid && integrity.hash && (
        <div className="ei-head">
          <span>校验链头</span>
          <code>{integrity.hash}</code>
          <CopyButton label="复制校验链头" value={integrity.hash} />
        </div>
      )}
    </div>
  )
}

function Entry({ event }: { event: AuditEvent }) {
  const origin = related(event)
  return (
    <>
      <section className="panel ei-card">
        <header>
          <div className="ei-meta">
            <span className="eyebrow">
              <Fingerprint size={15} />
              事件 #{event.sequence} · {event.tenant}
            </span>
            <h2>{events[event.kind] ?? event.kind}</h2>
            <code>{event.kind}</code>
          </div>
          <div className="ei-actions">
            <div>
              <Link2 size={15} />
              事件链接
              <CopyButton value={location.href} label="复制事件链接" />
            </div>
            <button className="btn compact" onClick={() => exportJson('event-' + event.sequence, event)}>
              <Download size={15} />
              导出事件
            </button>
          </div>
        </header>
        <dl>
          <div>
            <dt>操作主体</dt>
            <dd>{event.actor}</dd>
          </div>
          <div>
            <dt>记录时间</dt>
            <dd>{clock(event.at, true)}</dd>
          </div>
          <div>
            <dt>关联对象</dt>
            <dd>
              {origin ? (
                <a className="text-button" href={origin.url}>
                  {origin.name} · {shortId(origin.id)} <SquareArrowOutUpRight size={13} />
                </a>
              ) : (
                '工作区'
              )}
            </dd>
          </div>
        </dl>
        <div className="ei-hashes">
          {[
            ['事件哈希', event.hash],
            ['前序哈希', event.previous_hash],
          ].map(([name, value]) => (
            <div key={name}>
              <span>{name}</span>
              <code>{value}</code>
              <CopyButton value={value} label={'复制' + name} />
            </div>
          ))}
        </div>
        <Check event={event} />
      </section>
      <section className="panel ei-body">
        <header className="panel-head wrap">
          <h2>
            <GitBranch size={17} />
            原始记录
          </h2>
          <span className="spacer" />
          {event.sequence > 1 && (
            <a
              className="text-button muted"
              href={auditUrl({ sequence: event.sequence - 1, hash: event.previous_hash })}
            >
              <ArrowLeft size={13} />
              链上前一条
            </a>
          )}
          {origin?.replay ? (
            <a className="btn compact primary" href={origin.replay}>
              <History size={14} />
              在此刻回放
            </a>
          ) : (
            origin && (
              <a className="btn compact primary" href={origin.url}>
                打开报告
                <ArrowUpRight size={14} />
              </a>
            )
          )}
        </header>
        <div>
          <Json label={'#' + event.sequence + ' · 事件数据'} value={event.data} />
        </div>
      </section>
    </>
  )
}

export function EventInspector({ query }: { query: string }) {
  const { me } = useWorkspace()
  const pin = readPin(query)
  const path = pin ? '/v1/events?after=' + (pin.sequence - 1) + '&through=' + pin.sequence + '&limit=1' : ''
  const item = useApi<AuditEvent[]>(path, !!pin)
  const event = item.data?.[0]
  return (
    <>
      <div className="section-toolbar sl-top">
        <a className="text-button muted" href="#audit">
          <ArrowLeft size={14} />
          全部审计事件
        </a>
        <h2>事件核对</h2>
      </div>
      {!pin ? (
        <Callout tone="warn">事件链接缺少有效的序号或哈希。请从原记录重新打开。</Callout>
      ) : item.error ? (
        <ErrorNote error={item.error} retry={() => void item.refetch()} />
      ) : !item.data ? (
        <Loading text="正在提取原始事件" />
      ) : item.data.length !== 1 || !event || event.tenant !== me.tenant || !matchesPin(event, pin) ? (
        <Callout tone="warn">无法在当前工作区核对指定的事件与哈希。请检查访问身份和原始链接。</Callout>
      ) : (
        <Entry key={event.hash} event={event} />
      )}
    </>
  )
}
