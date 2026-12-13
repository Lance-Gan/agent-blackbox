import { counted, byLocale, tr } from '../i18n'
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
const warnings = byLocale<Record<PreviewWarning, string>>(() => ({
  'runtime.step_limit': tr('Required tools exceed the step limit.'),
  'runtime.unit_limit': tr('The minimum units required exceed the budget.'),
  'runtime.quantity_limit': tr("This quantity exceeds the agent's reservation limit. Writes are blocked."),
}))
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
          <b>{tr('1. Save the reviewed request')}</b>
          <small>{tr('This file contains business inputs. Use it in a controlled environment.')}</small>
        </div>
        <button type="button" className="btn" onClick={() => exportJson(file, review.data.request)}>
          <Download size={15} />
          {tr(' Download request JSON')}
        </button>
      </div>
      <div className="plan-heading">
        <div>
          <b>{tr('2. Configure the connection')}</b>
          <small>
            {tr('Set BB_URL to ')}
            <code>{location.origin}</code>
            <CopyButton value={location.origin} label={tr('Copy workspace URL')} />
          </small>
          <small>
            {demo
              ? tr('The local demo identity needs no token.')
              : tr('Inject an authorized operator token through BB_TOKEN. Keep secrets out of files.')}
          </small>
        </div>
      </div>
      <div className="plan-samples">
        <div className="plan-heading">
          <b>{tr("3. Run from the file's directory")}</b>
          <div className="segmented" role="group" aria-label={tr('Integration method')}>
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
            <CopyButton key={language} value={examples[language]} label={tr('Copy example')} />
          </header>
          <pre tabIndex={0}>{examples[language]}</pre>
        </section>
        <small>
          {tr(
            'Install the corresponding SDK. This example and dialog share an idempotency key for the same requester and request. Start from either the console or code.',
          )}
        </small>
        {review.data.request.model === 'sdk' && (
          <Callout>
            {tr(
              'SDK sessions await proposals. Read the turn and candidates using the original credential, choose a tool and submit its exact arguments.',
            )}
          </Callout>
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
          <b>{tr('Tool dependencies')}</b>
          <small>{tr('Shown by dependency. The planner chooses the actual order.')}</small>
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
                  {sources.length > 0 && (
                    <small>
                      {tr('Depends on ')}
                      {sources.map(title).join(tr(', '))}
                    </small>
                  )}
                </div>
                <div className="plan-flags">
                  <small>{counted(tool.units, ' units')}</small>
                  {ready ? (
                    <span className="badge green">{tr('First choices')}</span>
                  ) : tool.effect === 'write' ? (
                    <span className="badge amber">{tr('Approval required')}</span>
                  ) : (
                    <small>{required.includes(tool.name) ? tr('Required step') : tr('Available')}</small>
                  )}
                  {ready && !required.includes(tool.name) && <small>{tr('Optional read')}</small>}
                </div>
              </li>
            )
          })}
        </ol>
      </div>
      <div className="plan-group">
        <b>{tr('Conditions')}</b>
        <dl className="plan-facts">
          <div>
            <dt>Agent</dt>
            <dd>
              {req.agent} · r{binding.profile.revision}
            </dd>
          </div>
          <div>
            <dt>{tr('Planner mix')}</dt>
            <dd>{data.remote_model ?? controllers()[req.model]}</dd>
          </div>
          <div>
            <dt>{tr('Minimum budget')}</dt>
            <dd>
              {counted(required.length, ' steps · ')}
              {counted(data.minimum_units, ' units')}
            </dd>
          </div>
          <div>
            <dt>{tr('Effective limit')}</dt>
            <dd>
              {counted(limits.steps, ' steps · ')}
              {counted(limits.units, ' units')}
            </dd>
          </div>
          <div>
            <dt>{tr('Lifetime')}</dt>
            <dd>
              {limits.seconds}
              {tr(' s')}
            </dd>
          </div>
          {data.external_writes?.length > 0 && (
            <div>
              <dt>{tr('Record version')}</dt>
              <dd>{tr('Check against read value')}</dd>
            </div>
          )}
          {req.target === 'inventory.reserve' && (
            <div>
              <dt>{tr('Quantity to reserve')}</dt>
              <dd>
                {req.inputs.quantity} / {binding.profile.grant.max_reservation}
                {tr(' pcs')}
              </dd>
            </div>
          )}
        </dl>
        <div className="plan-intent">
          <b>{tr('Requested target')}</b>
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
      notify(tr('Session started with the reviewed plan'))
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
              <small>
                {warns
                  ? tr('Constraints found')
                  : data.requires_approval
                    ? tr('Write requires independent review')
                    : tr('Reads only')}
              </small>
            </h3>
            <div>
              <Fingerprint size={14} />
              {tr(' Execution fingerprint')}{' '}
              <code title={data.fingerprint}>{data.fingerprint.slice(0, 16)}…</code>
              <CopyButton label={tr('Copy execution fingerprint')} value={data.fingerprint} />
            </div>
          </div>
          <div className="plan-seal">
            <CheckCircle2 size={15} />
            {tr(' Grants checked')}
          </div>
        </div>
        {warns && (
          <Callout tone="warn">
            {data.warnings.map((w) => warnings()[w]).join(' ')}
            {tr(' Starting still runs earlier steps and may incur charges.')}
          </Callout>
        )}
        {!!data.external_writes?.length && (
          <Callout tone="warn">
            {data.external_writes.join(tr(', '))}
            {tr(
              ' Independent approval allows a live record update. After dispatch, you can only check its receipt. You cannot undo it.',
            )}
          </Callout>
        )}
        {(data.external_reads.length > 0 || data.remote_model) && (
          <Callout tone="warn">
            {data.remote_model && (
              <>
                {tr('The objective, context and tool results will be sent to model ')}
                {data.remote_model}
                {tr('. ')}
              </>
            )}
            {!!data.external_reads.length && (
              <>
                {tr('External tools may receive arguments including ')}
                {data.external_reads.join(tr(', '))}
                {tr('. ')}
              </>
            )}
          </Callout>
        )}
        <div className="plan-tabs" role="group" aria-label={tr('Preflight details')}>
          <button type="button" onClick={() => change('plan')} aria-pressed={tab === 'plan'}>
            <ListChecks size={16} />
            {tr('Execution plan')}
          </button>
          <button type="button" onClick={() => change('json')} aria-pressed={tab === 'json'}>
            <ScanLine size={16} />
            {tr('Request & options')}
          </button>
          <button type="button" onClick={() => change('sdk')} aria-pressed={tab === 'sdk'}>
            <Code2 size={16} />
            {tr('SDK integration')}
            <ChevronRight size={13} />
          </button>
        </div>
        {tab === 'plan' ? (
          <>
            <PlanDetails data={data} />
            <small>
              {tr(
                'The minimum covers required tools only. Optional reads cost extra units. Stock, capacity and approval are checked again at launch or execution.',
              )}
            </small>
          </>
        ) : tab === 'json' ? (
          <>
            <Json label={tr('Submission payload')} value={data.request} />
            <Json label={tr('First-turn options')} value={data.candidates} />
            <details>
              <summary>{tr('Full tool bindings and route digest')}</summary>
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
          <ArrowLeft size={15} />
          {tr(' Back to edit')}
        </button>
        <button
          type="button"
          className="btn primary"
          onClick={submit}
          disabled={board.policy.suspended || busy || blocked}
        >
          {warns ? tr('Launch anyway') : tr('Launch reviewed plan')}
          <ArrowRight size={15} />
        </button>
      </footer>
    </>
  )
}
