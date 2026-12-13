import { useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  Code2,
  Download,
  Fingerprint,
  ListChecks,
  ScanLine,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react'
import type { AgentSession, PreviewWarning, SessionPreview } from '../../../sdk/typescript/src/runtime'
import { ApiError, refresh, request } from '../api'
import { Callout, CopyButton, ErrorNote, Json, exportJson, useAction, useWorkspace } from '../ui'
import { controllers, sessions, symbol, title, tone } from './model'

export type LaunchPlan = { data: SessionPreview; key: string }
const warnings: Record<PreviewWarning, string> = {
  'runtime.step_limit': '必需工具数超过可用步数。',
  'runtime.unit_limit': '完成目标所需的最低执行单位超过预算。',
  'runtime.quantity_limit': '申请数量超出该 Agent 的预留上限，无法写入。',
}
const file = 'blackbox-session'

function snippets(demo: boolean, key: string, hash: string) {
  const command = demo ? 'blackbox --demo' : 'blackbox'
  return {
    CLI: `${command} --url "$BB_URL" session-preview ${file}.json
${command} --url "$BB_URL" session-start ${file}.json \\
  --key ${key} \\
  --preview-hash ${hash}`,
    Python: `import json, os
from pathlib import Path
from blackbox_sdk import Blackbox

bb = Blackbox(os.environ["BB_URL"], ${demo ? 'demo=True' : 'token=os.environ["BB_TOKEN"]'})
spec = json.loads(Path("${file}.json").read_text(encoding="utf-8"))
session = bb.start_session(
    spec,
    key="${key}",
    preview_hash="${hash}",
)
print(session["id"], session["status"])`,
    TypeScript: `import { readFile } from 'node:fs/promises'
import { Blackbox } from '@agent-blackbox/sdk'

if (!process.env.BB_URL) throw new Error('Missing BB_URL')
const bb = new Blackbox({
  baseUrl: process.env.BB_URL,
  ${demo ? 'demo: true' : "token: process.env.BB_TOKEN ?? ''"},
})
const spec = JSON.parse(await readFile('${file}.json', 'utf8'))
const session = await bb.startSession(spec, {
  key: '${key}',
  previewHash: '${hash}',
})
console.log(session.id, session.status)`,
  }
}

function Connection({ review }: { review: LaunchPlan }) {
  const { me } = useWorkspace()
  const demo = me.mode === 'demo'
  const examples = snippets(demo, review.key, review.data.fingerprint)
  const [language, select] = useState<keyof typeof examples>('CLI')
  return (
    <div className="plan-connect">
      <div className="plan-heading">
        <div>
          <b>1. 保存已核对的请求</b>
          <small>文件包含业务输入。仅在受控环境中使用。</small>
        </div>
        <button type="button" className="btn" onClick={() => exportJson(file, review.data.request)}>
          <Download size={15} /> 下载请求 JSON
        </button>
      </div>
      <div className="plan-heading">
        <div>
          <b>2. 配置连接</b>
          <small>
            将环境变量 BB_URL 设为 <code>{location.origin}</code>
            <CopyButton value={location.origin} label="复制工作区地址" />
          </small>
          <small>
            {demo ? '使用本地演示身份，无需令牌。' : '通过 BB_TOKEN 注入授权的操作员令牌，勿将密钥写入文件。'}
          </small>
        </div>
      </div>
      <div className="plan-samples">
        <div className="plan-heading">
          <b>3. 在文件所在目录执行</b>
          <div className="segmented" role="group" aria-label="接入方式">
            {(['CLI', 'Python', 'TypeScript'] as const).map((l) => (
              <button type="button" key={l} aria-pressed={language === l} onClick={() => select(l)}>
                {l}
              </button>
            ))}
          </div>
        </div>
        <section className="json code-block">
          <header>
            <span>
              <Code2 size={15} />{' '}
              {language === 'TypeScript'
                ? '@agent-blackbox/sdk · Node.js ESM'
                : language === 'CLI'
                  ? 'blackbox · Shell'
                  : 'blackbox_sdk · Python'}
            </span>
            <CopyButton key={language} value={examples[language]} label="复制接入示例" />
          </header>
          <pre tabIndex={0}>{examples[language]}</pre>
        </section>
        <small>
          请先安装相应
          SDK。示例与当前弹窗使用同一幂等键。仅同一提交人、同一请求可复用，请在工作台与代码中选择一种启动方式。
        </small>
        {review.data.request.model === 'sdk' && (
          <Callout>SDK 会话将等待提议。使用原提交凭据读取回合与候选，选择工具并提交原样参数。</Callout>
        )}
      </div>
    </div>
  )
}

function PlanDetails({ data }: { data: SessionPreview }) {
  const { binding, required, request: req, candidates } = data
  const { limits } = binding
  return (
    <div className="plan-detail">
      <div className="plan-group">
        <div className="plan-heading">
          <b>工具依赖</b>
          <small>按依赖排列，实际顺序由规划器选择</small>
        </div>
        <ol className="plan-tools">
          {binding.tools.map((tool) => {
            const Icon = symbol(tool.name)
            const sources = [
              ...new Set(Object.values(tool.inputs).flatMap((port) => (port.source ? [port.source] : []))),
            ]
            const ready = candidates.some((c) => c.tool === tool.name)
            return (
              <li key={tool.name}>
                <span className={'icon-tile ' + tone(tool.name)}>
                  <Icon size={18} />
                </span>
                <div>
                  <b>{title(tool.name)}</b>
                  <small>
                    {tool.driver === 'native' ? tool.name : tool.driver.toUpperCase()} · v{tool.version}
                  </small>
                  {sources.length > 0 && <small>依赖 {sources.map(title).join('、')}</small>}
                </div>
                <div className="plan-flags">
                  <small>{tool.units} 单位</small>
                  {ready ? (
                    <span className="badge green">首轮候选</span>
                  ) : tool.effect === 'write' ? (
                    <span className="badge amber">需审批</span>
                  ) : (
                    <small>{required.includes(tool.name) ? '必需' : '可选'}</small>
                  )}
                  {ready && !required.includes(tool.name) && <small>可选观察</small>}
                </div>
              </li>
            )
          })}
        </ol>
      </div>
      <div className="plan-group">
        <b>执行条件</b>
        <dl className="plan-facts">
          <div>
            <dt>Agent</dt>
            <dd>
              {req.agent} · r{binding.profile.revision}
            </dd>
          </div>
          <div>
            <dt>规划方式</dt>
            <dd>{data.remote_model ?? controllers[req.model]}</dd>
          </div>
          <div>
            <dt>预算下限</dt>
            <dd>
              {required.length} 步 · {data.minimum_units} 单位
            </dd>
          </div>
          <div>
            <dt>有效上限</dt>
            <dd>
              {limits.steps} 步 · {limits.units} 单位
            </dd>
          </div>
          <div>
            <dt>有效期</dt>
            <dd>{limits.seconds} 秒</dd>
          </div>
          {data.external_writes?.length > 0 && (
            <div>
              <dt>记录版本</dt>
              <dd>按读取值核对</dd>
            </div>
          )}
          {req.target === 'inventory.reserve' && (
            <div>
              <dt>预留数量</dt>
              <dd>
                {req.inputs.quantity} / {binding.profile.grant.max_reservation} 件
              </dd>
            </div>
          )}
        </dl>
        <div className="plan-intent">
          <b>提交目标</b>
          <p>{req.objective}</p>
          <code>{JSON.stringify(req.inputs)}</code>
        </div>
      </div>
    </div>
  )
}

export function PlanView({
  review,
  edit,
  close,
}: {
  review: LaunchPlan
  edit: () => void
  close: () => void
}) {
  const { data, key } = review
  const [tab, change] = useState<'plan' | 'sdk' | 'json'>('plan')
  const { board, notify } = useWorkspace()
  const { act, error, busy } = useAction()
  const top = useRef<HTMLDivElement>(null)
  const blocked = error instanceof ApiError && error.code === 'runtime.preview_changed'
  const warns = !!data.warnings.length
  useLayoutEffect(() => {
    const el = top.current
    el?.focus({ preventScroll: true })
    el?.closest('dialog')?.scrollTo({ top: 0 })
  }, [])
  function submit() {
    void act(async () => {
      const session = await request<AgentSession>(
        sessions,
        'POST',
        data.request,
        key,
        undefined,
        data.fingerprint,
      )
      close()
      location.hash = 'agents/' + session.id
      notify('已按预检计划启动会话')
      void refresh()
    })
  }
  return (
    <>
      <div className="modal-content plan-view" ref={top} tabIndex={-1}>
        <div className={'plan-banner' + (warns ? ' caution' : '')}>
          <span>{warns ? <TriangleAlert size={23} /> : <ShieldCheck size={25} />}</span>
          <div>
            <h3>
              {title(data.request.target)}{' '}
              <small>{warns ? '存在限制' : data.requires_approval ? '写入需独立审批' : '仅包含读取'}</small>
            </h3>
            <div>
              <Fingerprint size={14} /> 执行指纹{' '}
              <code title={data.fingerprint}>{data.fingerprint.slice(0, 16)}…</code>
              <CopyButton label="复制执行指纹" value={data.fingerprint} />
            </div>
          </div>
          <div className="plan-seal">
            <CheckCircle2 size={15} /> 已校验授权
          </div>
        </div>
        {warns && (
          <Callout tone="warn">
            {data.warnings.map((w) => warnings[w]).join(' ')} 启动仍会执行前置步骤并可能产生费用。
          </Callout>
        )}
        {!!data.external_writes?.length && (
          <Callout tone="warn">
            {data.external_writes.join('、')} 将在独立审批后更新外部业务记录。派发后只能核对回执，无法撤回。
          </Callout>
        )}
        {(data.external_reads.length > 0 || data.remote_model) && (
          <Callout tone="warn">
            {data.remote_model && <>任务目标、上下文和工具结果将发送至模型 {data.remote_model}。</>}
            {!!data.external_reads.length && (
              <>外部工具可能接收对应参数，包括 {data.external_reads.join('、')}。</>
            )}
          </Callout>
        )}
        <div className="plan-tabs" role="group" aria-label="预检详情">
          <button type="button" onClick={() => change('plan')} aria-pressed={tab === 'plan'}>
            <ListChecks size={16} />
            执行计划
          </button>
          <button type="button" onClick={() => change('json')} aria-pressed={tab === 'json'}>
            <ScanLine size={16} />
            请求与候选
          </button>
          <button type="button" onClick={() => change('sdk')} aria-pressed={tab === 'sdk'}>
            <Code2 size={16} />
            SDK 接入
            <ChevronRight size={13} />
          </button>
        </div>
        {tab === 'plan' ? (
          <>
            <PlanDetails data={data} />
            <small>
              下限仅计算必需工具，可选观察会额外消耗单位。预检不保证库存、队列容量和审批结果，启动时会重新校验。
            </small>
          </>
        ) : tab === 'json' ? (
          <>
            <Json label="实际提交请求" value={data.request} />
            <Json label="可用首轮候选" value={data.candidates} />
            <details>
              <summary>完整工具绑定与路由摘要</summary>
              <Json value={data.binding} />
            </details>
          </>
        ) : (
          <Connection review={review} />
        )}
      </div>
      <footer className="modal-actions plan-actions">
        {error != null && <ErrorNote error={error} />}
        <button type="button" className="btn" onClick={edit} disabled={busy}>
          <ArrowLeft size={15} /> 返回编辑
        </button>
        <button
          type="button"
          className="btn primary"
          onClick={submit}
          disabled={board.policy.suspended || busy || blocked}
        >
          {warns ? '仍按预检启动' : '按预检启动'}
          <ArrowRight size={15} />
        </button>
      </footer>
    </>
  )
}
