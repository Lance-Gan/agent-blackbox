import { QueryClient, useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import type { AuditEvent, Overview, Run, RunResults, RunCursor } from './types'
import { tools } from './format'
import { retryAfter } from './design/retry'
import { releaseReasons } from './runtime/releaseReasons'

export class ApiError extends Error {
  constructor(
    public code: string,
    public status: number,
    message: string,
    public retryAt?: number,
  ) {
    super(message)
  }
}
const errors: Record<string, string> = {
  ...releaseReasons,
  'audit.event_mismatch': '本次校验中没有找到与链接一致的事件，请与独立保管的归档核对。',
  'benchmark.stale': '模型、价格、输入或授权已变化。请返回编辑并重新预览。',
  'benchmark.invalid_point': '无法核对所选工具提议。请回到原始会话确认事件。',
  'benchmark.remote_disabled': '当前工作区未配置远程模型对照。',
  'benchmark.egress_denied': '沙箱记录与未授权的工具上下文不能发送到远程模型。',
  'benchmark.source_changed': '原会话的工具或授权已变化。请使用当前配置下的新会话。',
  'benchmark.invalid_label': '预期与禁用项必须符合该节点可选的工具。',
  'benchmark.not_found': '未找到模型对照，或当前身份无权查看。',
  'benchmark.integrity': '对照记录与审计证据不一致，已停止展示。',
  'experiment.integrity': '报告与固定清单或执行证据不一致，请核对原始审计记录。',
  'experiment.missing': '没有找到该评估，或无权访问。',
  'experiment.repeated': '存在相同的输入和执行条件。请合并重复测试，或修改故障条件、步数或库存假设。',
  'experiment.assertion': '预期值与工具输出定义不匹配，或指定了会话范围外的工具。',
  'simulation.unobserved': '选定时刻还未记录所需结果，沙箱不会访问在线工具补齐数据。',
  'simulation.receipt_mismatch': '模拟核验未通过，请检查回执与参数差异。',
  'simulation.missing': '没有找到该分支，或无权访问。',
  'simulation.invalid_event': '事件与原始执行记录不匹配，请重新选择时间点。',
  'simulation.integrity': '分支与其保存的执行记录不符，请核查审计链。',
  'simulation.depth': '分支来源无效或已达到 32 层上限，请选择较早的节点。',
  'simulation.stale': '执行授权或策略已更新，请重新载入并核对最新限制。',
  'simulation.no_observation': '需要先选取一条已记录读取结果的事件。',
  'simulation.no_stock': '所选时刻尚未记录库存，无法调整假设值。',
  'simulation.no_receipt': '当前目标没有可模拟的写入回执。',
  'simulation.schema_changed': '工具定义已变更，无法复用旧快照。请重新执行原任务。',
  'simulation.limit': '预算超过当前 Agent 的授权上限。',
  'runtime.action_pin': '授权指纹已失效或缺失，请由管理员核对并重新授权。',
  'runtime.action_route_changed': '回执服务已变更，请先恢复原来的服务地址。',
  'runtime.dispatch_missing': '原派发凭证缺失，请联系管理员调查。',
  'runtime.dispatch_changed': '派发凭证与审计事件不一致，请立即核查。',
  'runtime.dispatch_disabled': '原服务尚未启用，请检查配置。',
  'runtime.not_reconcilable': '回执已在核对中或当前已无待核对操作，请刷新会话。',
  'runtime.preview_changed': '任务、授权或工具路由已变更。已阻止启动，请返回编辑并重新预检。',
  'runtime.ambiguous_input': '选择的工具对同名字段有不同约束，请移除冲突的观察。',
  'runtime.graph_scope': '一次会话最多使用 16 个工具，仅目标可以写入。',
  'runtime.session_missing': '没有找到这个会话，或无权访问。',
  'runtime.grant_conflict': '授权版本已更新，请重新载入并核对变更。',
  'runtime.schema_mismatch': '字段与工具声明不一致，请核对类型与范围。',
  'runtime.tool_denied': '缺少工具或上游工具授权。',
  'runtime.approval_changed': '审批依据已经变化，请重新检查会话。',
  'runtime.approval_expired': '此次审批已过期。',
  'runtime.not_controller': '只有发起会话的原控制器可以提交本轮提议。',
  'runtime.stale_turn': '这一轮已经结束，请检查最新观察。',
  'runtime.grant_changed': 'Agent 授权已变更，请检查新的调用范围。',
  'runtime.agent_denied': '该 Agent 尚未获得运行权限。',
  'runtime.model_disabled': '当前工作区或 Agent 尚未启用这个模型。',
  'runtime.not_cancellable': '任务已结束或正在核验，无法取消。',
  'runtime.suspended': '当前工作区已暂停执行。',
  separation_of_duties: '提交人不能审批自己的任务，请由另一位审核人处理。',
  approval_expired: '此审批已过期，请重新发起任务。',
  already_decided: '此审批已由其他人处理。',
  approval_integrity: '审批内容与历史证据不一致，无法批准。请联系管理员核查。',
  stale_approval: '审批依据已更新，请重新核对。',
  evaluation_unanchored: '此报告生成时尚未记录完整的版本证据，请重新运行评估。',
  evaluation_integrity: '报告与审计记录不一致，已停止检查。请核对审计导出。',
  evaluation_incomplete: '仅已完成的评估可以检查。',
  invalid_suite: '请选择有效的 JSON 数组，检查是否包含重复字段。',
  suite_integrity: '用例内容与保存时的审计记录不符，已停止操作。请联系管理员核查。',
  suite_not_found: '找不到该测试集或版本。',
  suite_changed: '版本与内容摘要不符，请重新加载并核对测试集。',
  suite_unchanged: '本次内容与上一版相同，无需重复保存。',
  snapshot_event_invalid: '无法核对历史事件，请重新加载运行记录。',
  policy_hash_mismatch: '待发布策略与预览时不同，请重新核对。',
  snapshot_mismatch: '任务和订单快照不一致，无法生成用例。',
  invalid_case: '用例未通过校验，请检查订单号、整数分金额、快照和预期结果。',
  body_too_large: '内容超过 64 KiB，请缩小测试集。',
  release_criteria: '评估结果未满足部署条件，请检查用例数、调用数、违规与退步项。',
  release_no_target: '此报告没有远程候选模型的配置摘要，请重新运行评估。',
  release_expired: '评估记录不在有效期内，请核对时钟或重新评估。',
  evaluation_busy: '已有评估在进行中，请等待当前评估完成。',
  own_credential: '不能撤销当前登录凭据，请通过其他管理员身份操作。',
  delivery_active: '此投递已恢复或正在处理，请刷新列表确认。',
  delivery_destination_changed: '接收地址已停用或变更。请核实并恢复原地址后重试。',
  delivery_not_found: '投递记录不存在。',
  credential_not_found: '未找到对应凭据。',
  refund_reference_required: '本工作区要求填写由上游系统生成的退款业务号。',
  refund_reference_taken: '该业务号已受理。请查询原任务，勿换号重试。',
  refund_reference_invalid: '仅实际退款可使用业务号。',
  reference_setting_required: '请重新加载策略并核对退款业务号要求。',
  budget_required: '请先核对当前退款预算，若要关闭预算请清空并明确保存。',
  agent_grants_required: '请加载并核对当前 Agent 授权，再保存策略。',
  revision_conflict: '其他人已保存新版本，请重新加载并核对后再保存。',
  validation: '请检查必填项、金额精度和输入格式。',
  forbidden: '当前角色无权执行此操作。',
  not_cancellable: '任务已结束或已经开始写入，无法取消。',
  unauthenticated: '登录凭据已失效。',
  run_not_found: '未找到该任务。',
  origin_denied: '请求来源与控制台地址不一致。',
  no_snapshot: '原任务尚未获取业务快照，不能重新测试。',
  agent_scope: '此凭据只能用于指定 Agent。',
  key_conflict: '本次请求标识已被使用，请刷新后重试。',
  too_many_runs: '进行中的任务已达到当前工作区上限。',
}
let bearer = ''
export function setBearer(token: string) {
  bearer = token
}
export function hasBearer() {
  return Boolean(bearer)
}
function headers(): Record<string, string> {
  return { 'X-Blackbox-Client': 'console', ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}) }
}
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 4_000,
      refetchOnWindowFocus: true,
      retry: (count, error) => count < 1 && !(error instanceof ApiError && error.status < 500),
    },
  },
})

export async function request<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  key?: string,
  signal?: AbortSignal,
  previewHash?: string,
): Promise<T> {
  const result = await fetch(path, {
    method,
    headers: {
      ...headers(),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(key ? { 'Idempotency-Key': key } : {}),
      ...(previewHash !== undefined ? { 'X-Blackbox-Preview': previewHash } : {}),
    },
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  })
  if (!result.ok) {
    const detail = await result.json().catch(() => null)
    const code = typeof detail?.code === 'string' ? detail.code : 'unavailable'
    const hint = typeof detail?.message === 'string' ? detail.message : ''
    const known = Object.hasOwn(errors, code) ? errors[code] : undefined
    if (result.status === 401 && path !== '/v1/me') window.dispatchEvent(new Event('blackbox:revoked'))
    if (result.status === 429) {
      throw new ApiError(
        code,
        result.status,
        known ?? '请求过于频繁，请稍后重试。',
        retryAfter(result.headers.get('Retry-After')),
      )
    }
    throw new ApiError(
      code,
      result.status,
      code === 'invalid_case' && /^Invalid case \d+$/.test(hint)
        ? '第 ' + hint.split(' ').pop() + ' 项' + errors.invalid_case
        : known || hint || '服务暂时不可用，请稍后重试。',
    )
  }
  return result.status === 204 ? (undefined as T) : result.json()
}

export function useApi<T>(path: string, enabled = true, interval?: number) {
  return useQuery<T>({
    queryKey: [path],
    queryFn: ({ signal, queryKey, client }) => {
      // A burst of stream invalidations can otherwise defeat the server's backoff.
      const failure = client.getQueryState(queryKey)?.error
      if (failure instanceof ApiError && failure.retryAt && failure.retryAt > Date.now()) throw failure
      return request<T>(path, 'GET', undefined, undefined, signal)
    },
    enabled,
    refetchInterval: interval
      ? (q) => {
          const error = q.state.error
          return error instanceof ApiError && error.retryAt
            ? Math.max(interval, Math.min(86_400_000, error.retryAt - Date.now()))
            : interval
        }
      : false,
  })
}

export function refresh() {
  return queryClient.invalidateQueries({
    predicate: (q) => q.queryKey[0] !== '/v1/me' && q.queryKey[0] !== '/auth/config',
  })
}

export function useRun(id: string | undefined) {
  return useApi<Run>('/v1/runs/' + (id ?? ''), Boolean(id))
}

export function useRunSearch(
  value: string,
  limit: number,
  status?: string,
  sandbox?: boolean,
  before?: RunCursor,
  period?: { start: number; end: number },
) {
  const text = value.trim()
  const [term, setTerm] = useState(text)
  useEffect(() => {
    if (text === term) return
    const timer = window.setTimeout(() => setTerm(text), 180)
    return () => clearTimeout(timer)
  }, [text, term])
  const pending = term !== text
  const tool = Object.entries(tools).find(([, title]) => title === term)?.[0]
  const body = {
    q: tool ? undefined : term || undefined,
    tool,
    status: status || undefined,
    sandbox,
    created_from: period?.start,
    created_before: period?.end,
    limit,
    before,
  }
  const result = useQuery<RunResults>({
    queryKey: ['/v1/runs/search', body],
    queryFn: ({ signal }) => request<RunResults>('/v1/runs/search', 'POST', body, undefined, signal),
    enabled: !pending,
    gcTime: 0,
  })
  // Hide the earlier page immediately, even during debounce or a quick Enter.
  return {
    isPending: pending || result.isPending,
    error: pending ? null : result.error,
    data: pending ? undefined : result.data,
    refetch: result.refetch,
  }
}

export function useTrace(id: string | undefined) {
  return useQuery<AuditEvent[]>({
    queryKey: ['run-events', id],
    enabled: Boolean(id),
    queryFn: async ({ signal }) => {
      // Newest page first. Concurrent appends cannot shift any earlier page.
      const params = new URLSearchParams({ limit: '200', descending: 'true', run_id: id! })
      const rows: AuditEvent[] = []
      while (true) {
        const page = await request<AuditEvent[]>('/v1/events?' + params, 'GET', undefined, undefined, signal)
        const last = page.at(-1)
        if (rows.length && page.length && page[0].sequence >= rows.at(-1)!.sequence)
          throw Error('事件游标异常，请刷新后重试。')
        rows.push(...page)
        if (page.length < 200 || !last || last.sequence <= 1) return rows.reverse()
        params.set('through', String(last.sequence - 1))
      }
    },
  })
}

export function useRealtime(board: Overview | undefined) {
  const [status, setStatus] = useState<'live' | 'connecting' | 'retry'>('connecting')
  const initial = useRef<number | undefined>(undefined)
  if (board && initial.current === undefined) initial.current = board.cursor
  const ready = Boolean(board)
  useEffect(() => {
    if (!ready) return
    const controller = new AbortController()
    let cursor = initial.current ?? 0
    let debounce: number | undefined
    let reconnect: number | undefined
    let resync = false
    const update = () => {
      if (debounce === undefined)
        debounce = window.setTimeout(() => {
          debounce = undefined
          void refresh()
        }, 80)
    }
    const connect = async () => {
      try {
        const response = await fetch('/v1/events/stream?mode=cursor&after=' + cursor, {
          headers: { ...headers(), Accept: 'text/event-stream' },
          signal: controller.signal,
        })
        if (response.status === 401) {
          window.dispatchEvent(new Event('blackbox:revoked'))
          return
        }
        if (
          !response.ok ||
          !response.body ||
          response.headers.get('content-type')?.split(';')[0].trim() !== 'text/event-stream'
        ) {
          await response.body?.cancel().catch(() => undefined)
          throw Error('Offline')
        }
        setStatus('live')
        // A refetch during the outage may have failed, even if the tenant was idle.
        if (resync) update()
        resync = false
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
        let buffer = ''
        while (!controller.signal.aborted) {
          const chunk = await reader.read()
          if (chunk.done) break
          buffer += chunk.value
          const frames = buffer.split(/\r?\n\r?\n/)
          buffer = frames.pop() ?? ''
          for (const frame of frames) {
            if (/^event: revoked$/m.test(frame)) {
              window.dispatchEvent(new Event('blackbox:revoked'))
              return
            }
            const id = frame.match(/^id: (\d+)$/m)
            if (id && Number.isSafeInteger(Number(id[1])) && Number(id[1]) > cursor) {
              cursor = Number(id[1])
              update()
            }
          }
        }
      } catch {
        if (controller.signal.aborted) return
      }
      if (!controller.signal.aborted) {
        resync = true
        setStatus('retry')
        update()
        reconnect = window.setTimeout(connect, 2300)
      }
    }
    void connect()
    return () => {
      controller.abort()
      clearTimeout(debounce)
      clearTimeout(reconnect)
    }
  }, [ready])
  return status
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : '操作失败，请重试。'
}
