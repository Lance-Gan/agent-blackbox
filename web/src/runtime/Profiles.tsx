import { useState } from 'react'
import {
  ArrowRight,
  Bot,
  Check,
  Pencil,
  Plus,
  ShieldCheck,
  ShieldAlert,
  Play,
  SlidersHorizontal,
} from 'lucide-react'
import { canSubmit } from '../format'
import { Callout, ErrorNote, Modal, useAction, useWorkspace } from '../ui'
import { refresh, request } from '../api'
import { graph, title, symbol } from './model'
import { ActionGrant } from './RecordChange'
import type { RuntimeProfile, RuntimeGrant, RuntimeCatalog } from '../../../sdk/typescript/src/runtime'

const blank: RuntimeGrant = {
  enabled: true,
  tools: [],
  max_steps: 8,
  max_units: 30,
  timeout_seconds: 1800,
  max_reservation: 0,
  allow_remote: false,
  allow_sdk: true,
}

export function Editor({
  catalog,
  profile,
  close,
}: {
  catalog: RuntimeCatalog
  profile?: RuntimeProfile
  close: () => void
}) {
  const [name, setName] = useState(profile?.agent ?? '')
  const [grant, setGrant] = useState<RuntimeGrant>(profile?.grant ?? blank)
  const { notify } = useWorkspace()
  const { busy, error, act } = useAction()
  const [confirm, preview] = useState(false)
  const registry = catalog.tools.map((t) => t.manifest)
  const write = grant.tools.includes('inventory.reserve')
  const actions = catalog.tools.filter(
    ({ manifest: t }) => t.driver === 'https-action' && grant.tools.includes(t.name),
  )
  const unconfirmed = actions.some(
    ({ manifest: t, fingerprint }) => grant.action_pins?.[t.name] !== fingerprint,
  )
  const missing = [
    ...new Set(
      grant.tools
        .flatMap((tool) => graph([tool], registry).tools.map((t) => t.name))
        .filter((name) => !grant.tools.includes(name)),
    ),
  ]
  const unknown = grant.tools.filter((name) => !registry.some((t) => t.name === name))
  const used = !profile && catalog.profiles.some((p) => p.agent === name)
  const invalid =
    used || !grant.tools.length || (grant.enabled && (unconfirmed || !!(missing.length + unknown.length)))
  function toggle(tool: string, enabled: boolean) {
    const tools = enabled ? [...grant.tools, tool] : grant.tools.filter((n) => n !== tool)
    const action_pins = { ...grant.action_pins }
    if (!enabled) delete action_pins[tool]
    setGrant({
      ...grant,
      action_pins,
      tools,
      max_reservation: tools.includes('inventory.reserve') ? grant.max_reservation || 1 : 0,
    })
  }
  function save() {
    void act(async () => {
      const result = await request<RuntimeProfile>('/v1/runtime/agents/' + encodeURIComponent(name), 'PUT', {
        revision: profile?.revision ?? 0,
        grant,
      })
      void refresh()
      notify('授权已更新 · ' + result.agent + ' v' + result.revision)
      close()
    })
  }
  const before = profile?.grant.tools ?? []
  const gained = grant.tools.filter((t) => !before.includes(t))
  const lost = before.filter((t) => !grant.tools.includes(t))
  return (
    <Modal
      onClose={close}
      title={confirm ? '确认授权变更' : profile ? '编辑 Agent 授权' : '注册 Agent'}
      subtitle="此授权仅作用于通用会话。退款额度与订单访问在安全策略中管理。"
      size="wide"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!invalid) {
            if (confirm) save()
            else preview(true)
          }
        }}
      >
        <div className="modal-content">
          {confirm ? (
            <>
              <div className="grant-review">
                <h3>
                  {name} · {grant.enabled ? '启用' : '停用'}
                </h3>
                <p>
                  新版本 v{(profile?.revision ?? 0) + 1} · {grant.max_steps} 步 · {grant.max_units} 单位 ·{' '}
                  {grant.timeout_seconds} 秒
                </p>
                <p>
                  {grant.allow_sdk ? '允许 SDK 控制' : '禁用 SDK 控制'} ·{' '}
                  {grant.allow_remote ? '允许远程模型' : '仅本地规划'}
                  {write ? ' · 单次最多 ' + grant.max_reservation + ' 件' : ''}
                </p>
                {gained.length > 0 && <p>新增　{gained.join('、')}</p>}
                {lost.length > 0 && <p>移除　{lost.join('、')}</p>}
              </div>
              {grant.enabled &&
                actions.map((tool) => <ActionGrant key={tool.manifest.name} grant={grant} tool={tool} />)}
              <Callout tone="warn">
                {profile
                  ? '正在执行或待审批的旧会话将无法通过下一次权限复核。'
                  : '获得这个身份的操作员可在上述范围内启动任务。'}
                {write ? ' 库存预留仍需独立审批。' : ''}
                {grant.enabled && actions.length > 0 && ' 外部工具可在独立审批后更改实际业务记录。'}
              </Callout>
            </>
          ) : (
            <>
              <div className="form-row">
                <label>
                  Agent ID
                  <input
                    required
                    disabled={!!profile}
                    maxLength={64}
                    pattern="[a-zA-Z0-9][a-zA-Z0-9_.\-]{0,63}"
                    placeholder="例如 supply-reader"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <label>
                  授权状态
                  <select
                    value={String(grant.enabled)}
                    onChange={(e) => setGrant({ ...grant, enabled: e.target.value === 'true' })}
                  >
                    <option value="true">已启用</option>
                    <option value="false">已停用</option>
                  </select>
                </label>
              </div>
              {used && <Callout tone="warn">该 Agent 已注册，请从列表打开已有授权。</Callout>}
              <fieldset className="grant-tools">
                <legend>已授权工具 · {grant.tools.length}</legend>
                {registry.map((tool) => {
                  const Icon = symbol(tool.name)
                  const checked = grant.tools.includes(tool.name)
                  return (
                    <label key={tool.name} className={checked ? 'checked' : ''}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => toggle(tool.name, e.target.checked)}
                      />
                      <Icon size={16} />
                      <span>
                        {title(tool.name)}
                        <small>{tool.name}</small>
                      </span>
                      {tool.effect === 'write' && <span className="badge amber">写入</span>}
                    </label>
                  )
                })}
                {unknown.map((tool) => (
                  <label key={tool}>
                    <input type="checkbox" checked onChange={() => toggle(tool, false)} />
                    {tool} · 已下线
                  </label>
                ))}
              </fieldset>
              {!!missing.length && (
                <Callout tone="warn">
                  缺少依赖工具　{missing.join('、')}{' '}
                  <button
                    className="text-button"
                    type="button"
                    onClick={() => setGrant({ ...grant, tools: [...grant.tools, ...missing] })}
                  >
                    加入所需读取权限
                  </button>
                </Callout>
              )}
              {grant.enabled &&
                actions.map((tool) => (
                  <ActionGrant key={tool.manifest.name} grant={grant} tool={tool} onChange={setGrant} />
                ))}
              <div className="form-row grant-budget">
                <label>
                  最大步数
                  <input
                    type="number"
                    min={1}
                    max={16}
                    required
                    value={grant.max_steps || ''}
                    onChange={(e) => setGrant({ ...grant, max_steps: Number(e.target.value) })}
                  />
                </label>
                <label>
                  执行单位
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    required
                    value={grant.max_units || ''}
                    onChange={(e) => setGrant({ ...grant, max_units: Number(e.target.value) })}
                  />
                </label>
                <label>
                  有效期（秒）
                  <input
                    type="number"
                    min={10}
                    max={86400}
                    required
                    value={grant.timeout_seconds || ''}
                    onChange={(e) => setGrant({ ...grant, timeout_seconds: Number(e.target.value) })}
                  />
                </label>
                {write && (
                  <label>
                    预留上限（件）
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      required
                      value={grant.max_reservation || ''}
                      onChange={(e) => setGrant({ ...grant, max_reservation: Number(e.target.value) })}
                    />
                  </label>
                )}
              </div>
              <fieldset className="observations">
                <legend>规划方式</legend>
                <label>
                  <input
                    type="checkbox"
                    checked={grant.allow_sdk}
                    onChange={(e) => setGrant({ ...grant, allow_sdk: e.target.checked })}
                  />
                  允许 SDK 提议
                </label>
                <label>
                  <input
                    type="checkbox"
                    disabled={!catalog.remote_model && !grant.allow_remote}
                    checked={grant.allow_remote}
                    onChange={(e) => setGrant({ ...grant, allow_remote: e.target.checked })}
                  />
                  远程模型 · {catalog.remote_model ?? '未配置'}
                </label>
              </fieldset>
            </>
          )}
          {error != null && <ErrorNote error={error} />}
        </div>
        <footer className="modal-actions">
          <button className="btn" type="button" onClick={confirm ? () => preview(false) : close}>
            {confirm ? '返回编辑' : '取消'}
          </button>
          <button className="btn primary" disabled={invalid || busy}>
            {confirm ? (
              <>
                <Check size={15} />
                确认保存
              </>
            ) : (
              <>
                核对授权
                <ArrowRight size={15} />
              </>
            )}
          </button>
        </footer>
      </form>
    </Modal>
  )
}

export function Profiles({ catalog }: { catalog: RuntimeCatalog }) {
  const { me, launch } = useWorkspace()
  const [editing, edit] = useState<RuntimeProfile | 'new'>()
  return (
    <section className="panel">
      <header className="panel-head wrap">
        <h2>
          <SlidersHorizontal size={17} />
          运行时授权
        </h2>
        <span className="spacer" />
        <a className="text-button" href="#policies">
          退款策略
          <ArrowRight size={14} />
        </a>
        {me.role === 'admin' && (
          <button className="btn compact" onClick={() => edit('new')}>
            <Plus size={15} />
            注册 Agent
          </button>
        )}
      </header>
      {!catalog.profiles.length && (
        <div className="modal-content">
          <Callout>暂未开放会话执行。请先由管理员创建授权。</Callout>
        </div>
      )}
      {catalog.profiles.map((p) => (
        <article className="grant-row" key={p.agent}>
          <span className="icon-tile violet">
            <Bot size={20} />
          </span>
          <div>
            <h3>
              {p.agent}
              <span className={'badge ' + (p.grant.enabled ? 'green' : 'gray')}>
                {p.grant.enabled ? '已启用' : '已停用'}
              </span>
              <small>{p.revision ? 'v' + p.revision : '内置'}</small>
            </h3>
            <p>
              {p.grant.max_steps} 步 · {p.grant.max_units} 执行单位 · {p.grant.timeout_seconds} 秒 ·{' '}
              {p.grant.allow_remote ? '已启用远程模型' : '本地策略'}
              {p.grant.allow_sdk ? ' / SDK' : ''}
            </p>
            <div className="grant-pills">
              {p.grant.tools.map((name) => (
                <a href={'#tools/' + name} key={name}>
                  {title(name)}
                </a>
              ))}
            </div>
          </div>
          <div className={'grant-effect ' + (p.grant.max_reservation || p.grant.action_pins ? 'write' : '')}>
            {p.grant.action_pins ? (
              <>
                <ShieldAlert size={15} />
                外部变更 · 需审批
              </>
            ) : p.grant.max_reservation ? (
              <>
                <ShieldAlert size={15} />
                每次 {p.grant.max_reservation} 件 · 需审批
              </>
            ) : (
              <>
                <ShieldCheck size={15} />
                只读
              </>
            )}
          </div>
          <div className="button-row">
            {me.role === 'admin' && (
              <button className="btn compact" onClick={() => edit(p)} aria-label={'编辑授权 ' + p.agent}>
                <Pencil size={14} />
                编辑
              </button>
            )}
            {canSubmit(me.role) && (
              <button
                className="btn compact"
                aria-label={'发起会话 ' + p.agent}
                disabled={catalog.suspended || !p.grant.enabled}
                onClick={() => launch(p.agent)}
              >
                <Play size={14} />
                运行
              </button>
            )}
          </div>
        </article>
      ))}
      {editing && (
        <Editor
          profile={editing === 'new' ? undefined : editing}
          catalog={catalog}
          close={() => edit(undefined)}
        />
      )}
    </section>
  )
}
