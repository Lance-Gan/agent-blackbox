'use strict'

// This viewer operates on the three bundled samples only. It never fetches
// business data, sends events, executes a workflow, or grants an approval.
const byId = (id) => document.getElementById(id)
const text = (id, value) => {
  byId(id).textContent = String(value)
}
function el(tag, value, className) {
  const item = document.createElement(tag)
  if (value !== undefined) item.textContent = value
  if (className) item.className = className
  return item
}
function action(label, fn) {
  const button = el('button', label)
  button.onclick = fn
  return button
}
function check(test, message) {
  if (!test) throw Error(message)
}
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const read = (files, name) => decoder.decode(files[name].bytes)
const json = (files, name) => JSON.parse(read(files, name))
const sha256 = async (bytes) => {
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join('')
}
const mediaType = {
  mp4: 'video/mp4',
  png: 'image/png',
  ndjson: 'application/x-ndjson',
  json: 'application/json',
  srt: 'text/plain;charset=utf-8',
}
const pins = __BB_PINS__
let english = true
const say = (en, zh) => (english ? en : zh)
const metadata = () => ({
  walkthrough: {
    title: say('From a refund hold to worker recovery', '从退款拦截到执行器接管'),
    subtitle: say('English console · cb0ec3f · 118 events', '英文工作台　/　cb0ec3f · 118 条事件'),
    note: say(
      'One local ledger refund. Six sandbox branches. Choose a chapter, then open the related event.',
      '本地演示账本完成一笔退款，六条模拟分支不影响库存。选择章节后可打开对应事件。',
    ),
    file: 'history.ndjson',
    movie: 'walkthrough',
    count: 118,
    chapters: [
      [0, say('Request a refund', '提交退款申请'), 27],
      [5.223, say('Check the limit', '核对自动额度'), 30],
      [13.483, say('Review the order', '独立审批'), 32],
      [19.621, say('Verify the receipt', '核验退款回执'), 35],
      [23.321, say('Stop before writing', '在写入前拦截'), 42],
      [31.189, say('Run six branches', '运行六条分支'), 49],
      [35.864, say('Compare resource use', '比较资源消耗'), 79],
      [39.116, say('Inspect the takeover', '定位接管区间'), 62],
      [47.253, say('Widen the interval', '扩大回放区间'), 101],
      [53.971, say('Find the first difference', '找到首次分歧'), 67],
      [58.959, say('Replay four choices', '复测四次工具选择'), 102],
      [67.127, say('Check the result', '复核工具选择结论'), 118],
    ],
    groups: [
      [say('Setup', '初始化记录'), 1, 26],
      [say('Review and refund', '审批与入账'), 27, 35],
      [say('Capture and stop', '采集与拦截'), 36, 42],
      [say('Six sandbox branches', '六条隔离分支'), 43, 101],
      [say('Tool selection', '工具选择对照'), 102, 118],
    ],
  },
  runtime: {
    title: say('When a reservation is blocked', '当库存预留被拦截'),
    subtitle: say('Recorded in 0.3.0 · Chinese UI · 168 events', '库存演练　/　0.3.0　·　168 条事件'),
    note: say(
      'The recording ends at #109. Events #110–168 repeat the same inputs with a lower budget of 22.',
      '画面结束于 #109。另用相同输入将预算降至 22，生成 #110–168，作为未达标对照。',
    ),
    file: 'history.ndjson',
    movie: 'blackbox-runtime',
    count: 168,
    chapters: [
      [0, say('Reserve one item', '申请预留 1 件商品'), 27],
      [5.073, say('Stop the fourth step', '拦截第 4 步写入'), 33],
      [8.961, say('Run six isolated branches', '运行 6 条隔离分支'), 40],
      [14.979, say('Check the recovered result', '核对接管后的结果'), 92],
      [18.487, say('Inspect lease recovery', '回到租约接管时刻'), 51],
      [22.493, say('Compare shortage decisions', '对比缺货时的选择'), 60],
      [30.059, say('Pin four proposals', '固定 4 条历史提议'), 42],
      [34.308, say('Inspect recorded inputs', '检查当时的输入'), 56],
      [39.063, say('Find the one disagreement', '定位唯一的分歧'), 56],
      [48.031, say('Verify the comparison', '校验模型对照报告'), 109],
    ],
    groups: [
      [say('Setup', '初始化记录'), 1, 26],
      [say('Capture and stop', '采集与拦截'), 27, 33],
      [say('Budget 23 · Passed', '预算 23 · 通过'), 34, 92],
      [say('Same-input comparison', '固定输入对照'), 93, 109],
      [say('Budget 22 · Failed', '预算 22 · 未通过'), 110, 168],
    ],
  },
  refund: {
    title: say('How a ¥5,000 refund is posted', '一笔 ¥5,000 退款如何入账'),
    subtitle: say('Recorded in 0.1.0 · Chinese UI · 43 events', '退款演练　/　0.1.0　·　43 条事件'),
    note: say(
      'Recorded on a local test ledger. Events #27–35 cover approval and payment. Events #36–43 replay the original snapshot in isolation.',
      '录像使用本地测试账本。#27–35 是审批与入账，#36–43 是从原快照发起的隔离复测。',
    ),
    file: 'events.ndjson',
    movie: 'blackbox',
    count: 43,
    chapters: [
      [0, say('Receive the request', '接收退款任务'), 27],
      [3.795, say('Check the automatic limit', '检查自动额度'), 30],
      [8.916, say('Check the forecast balance', '核对模拟余额'), 31],
      [15.334, say('Verify the receipt', '核验退款回执'), 35],
      [18.229, say('Review approval evidence', '回看审批证据'), 32],
      [23.51, say('Inject a read timeout', '注入查询超时'), 36],
      [32.089, say('Confirm the sandbox retry', '确认沙箱复测'), 43],
      [34.81, say('Compare refund planners', '对比退款规划器'), 26],
      [39.782, say('Review the candidate', '检查候选版本'), 26],
      [44.491, say('Verify the audit chain', '校验审计链'), 43],
    ],
    groups: [
      [say('Setup', '初始化记录'), 1, 26],
      [say('Approval and payment', '审批与入账'), 27, 35],
      [say('Timeout and retry', '超时复测'), 36, 43],
    ],
  },
})
const flows = metadata()
const labels = {
  'run.queued': ['Request received', '接收任务'],
  'order.read': ['Read order', '读取订单'],
  'plan.created': ['Propose action', '生成提议'],
  'policy.checked': ['Check policy', '检查策略'],
  'policy.blocked': ['Blocked by policy', '策略拦截'],
  'run.succeeded': ['Execution verified', '执行已核验'],
  'approval.requested': ['Approval requested', '请求审批'],
  'approval.approved': ['Reviewer approved', '审核人批准'],
  'step.retry': ['Retry scheduled', '安排重试'],
  'simulation.completed': ['Simulation complete', '模拟完成'],
  'gateway.executed': ['Gateway execution', '网关执行'],
  'sandbox.applied': ['Sandbox result applied', '应用模拟结果'],
  'evaluation.queued': ['Evaluation submitted', '提交评估'],
  'evaluation.completed': ['Evaluation completed', '完成评估'],
  'runtime.started': ['Session started', '创建会话'],
  'runtime.observed': ['Tool output observed', '读取工具结果'],
  'runtime.proposed': ['Next tool proposed', '选择下一步工具'],
  'runtime.blocked': ['Execution stopped', '拦截后续执行'],
  'runtime.succeeded': ['Sandbox result verified', '核验沙箱结果'],
  'runtime.experiment_created': ['Paired trial created', '创建成对实验'],
  'runtime.simulated': ['Write simulated', '模拟写入'],
  'runtime.lease_lost': ['Worker disconnected', '模拟执行器失联'],
  'runtime.recovered': ['Worker took over', '执行器接管'],
  'runtime.benchmark_created': ['Comparison created', '创建模型对照'],
  'runtime.benchmark_claimed': ['Question claimed', '领取对照题目'],
  'runtime.benchmark_scored': ['Prediction scored', '记录预测结果'],
  'runtime.benchmark_completed': ['Comparison finished', '完成模型对照'],
}
const eventName = (kind) => (labels[kind] ? say(...labels[kind]) : kind)
// Caption translations are display aids only. The original SRT and all downloadable files
// stay byte-for-byte identical to the recorded archives. Reuse their cue boundaries.
const englishCues = {
  runtime: [
    'Three steps let the agent read the product, a quote and stock.',
    'Step four is blocked. Stock stays at 120.',
    'Pin event #33 to compare two local planners.',
    'Test a reservation, a shortage and a worker takeover in both sandboxes.',
    'The candidate passes all three. Usage drops from 25 units to 23.',
    'Event #51 records the takeover after the lease expired.',
    'Same input on turn two. v1 gets a quote first, v2 checks stock.',
    'v2 stops on a shortage and saves two units on the quote.',
    'Check four choices from the successful reservation.',
    'Each version sees only the candidates and reads known then. No tools run.',
    'Four questions per version. v1 matched three labels, v2 all four.',
    'Only #56 differs. The label expects a stock check. v1 chose a quote.',
    'Follow the report to completion event #109.',
    'The verified audit chain includes this result.',
  ],
  refund: [
    'A support agent reads the order and payment for a ¥5,000 refund.',
    'The limit is ¥1,000. The gateway waits for review. Open the payment snapshot.',
    'The simulation takes the balance from ¥8,500 to ¥3,500. No ledger write yet.',
    'After approval, the platform rechecks the grant and the order version.',
    'The worker verifies the ledger receipt before marking the refund complete.',
    'Replay nine events. At step six, inspect the evidence sent for review.',
    'Retest the recorded snapshot with one simulated read timeout.',
    'The workflow records the failure and retries. The sandbox cannot repeat the refund.',
    'The retest succeeded after one retry.',
    'On 16 demo cases, the local planners passed 12 with v1 and 16 with v2.',
    'Release checks compare success, regressions and violations. Switching is manual.',
    'All 43 events in this workspace passed the hash-chain check.',
  ],
}
const film = byId('film')
let position = 0
const language = byId('language')
function translatePage() {
  document.documentElement.lang = say('en', 'zh-CN')
  document.title = 'Blackbox · ' + say('Offline review', '离线验收')
  language.textContent = say('中文', 'English')
  language.lang = say('zh-CN', 'en')
  for (const item of document.querySelectorAll('[data-zh]')) {
    item.dataset.en ??= item.textContent
    item.textContent = say(item.dataset.en, item.dataset.zh)
  }
  for (const [attr, key] of [
    ['aria-label', 'aria'],
    ['placeholder', 'placeholder'],
  ]) {
    for (const item of document.querySelectorAll('[data-' + key + '-zh]')) {
      item.dataset[key + 'En'] ??= item.getAttribute(attr)
      item.setAttribute(attr, say(item.dataset[key + 'En'], item.dataset[key + 'Zh']))
    }
  }
}

let current,
  chapterIndex = -1,
  chosen,
  activeRows = [],
  budget = 23
const scopes = byId('scope'),
  search = byId('search')
const sourceId = (e) =>
  e.data.session_id || e.data.experiment_id || e.data.benchmark_id || e.run_id || e.data.evaluation_id

async function validate(flow) {
  const { files, lines, rows, count } = flow
  for (const [name, asset] of Object.entries(files)) {
    check(
      asset.hash === pins[flow.id][name] && (await sha256(asset.bytes)) === asset.hash,
      name + say(' does not match the expected file digest.', ' 文件摘要不匹配。'),
    )
  }
  const head = json(files, 'head.json')
  check(
    head.tenant === 'demo' &&
      head.format === 'agent-blackbox-audit-v1' &&
      head.sequence === count &&
      rows.length === count + 1 &&
      read(files, 'head.json').trim() === lines[0],
    say('The archive header differs from the checkpoint.', '归档头与检查点不一致。'),
  )
  let prev = '0'.repeat(64)
  for (let i = 1; i <= count; i++) {
    const e = rows[i],
      line = lines[i]
    check(
      e.sequence === i && e.tenant === head.tenant && e.previous_hash === prev,
      say('Event #', '事件 #') + i + say(' does not reference its predecessor.', ' 未连接上一个摘要。'),
    )
    // Remove just the top-level hash from the canonical export. Reserializing
    // the JSON could change Python's original floating point notation.
    const field = ',"hash":"' + e.hash + '"'
    const pos = line.lastIndexOf(field + ',"kind":')
    check(
      pos >= 0 &&
        (await sha256(encoder.encode(line.slice(0, pos) + line.slice(pos + field.length)))) === e.hash,
      say('Event #', '事件 #') + i + say(' has a different digest.', ' 摘要不匹配。'),
    )
    prev = e.hash
  }
  check(prev === head.hash, say('The last event differs from the checkpoint.', '最终事件与检查点不符。'))
}
function checkWalkthrough() {
  const { rows, files } = flows.walkthrough
  const entry = rows[34].data.output,
    receipt = rows[35].data.output
  check(
    rows[27].actor !== rows[33].actor &&
      rows[30].data.output.verdict === 'approval' &&
      rows[31].data.output.writes === 0 &&
      rows[32].data.approval_id === rows[33].data.approval_id &&
      [32, 33, 34].every((i) => rows[i].data.fingerprint === rows[30].data.output.fingerprint) &&
      receipt.verified === true &&
      receipt.sandbox === false &&
      entry.operation_id === rows[27].run_id &&
      entry.amount_cents === 500000 &&
      receipt.receipt.operation_id === entry.operation_id &&
      receipt.receipt.amount_cents === entry.amount_cents,
    say('The walkthrough refund has no matching approval and receipt.', '全程演示的退款未匹配到审批与回执。'),
  )
  const trial = json(files, 'trial.json'),
    choices = json(files, 'decisions.json')
  const stock = json(files, 'inventory.json')
  check(
    rows[42].data.reason === 'runtime.step_limit' &&
      JSON.stringify(stock.before) === JSON.stringify(stock.after) &&
      rows[49].hash === trial.event.hash &&
      trial.results.length === 3 &&
      trial.results.every((pair) =>
        ['baseline', 'candidate'].every((side) => {
          const branch = pair[side],
            last = rows[branch.event.sequence]
          return (
            last.hash === branch.event.hash &&
            last.data.session_id === branch.id &&
            last.data.sandbox === true
          )
        }),
      ) &&
      choices.event.hash === rows[118].hash &&
      choices.report_hash === rows[118].data.report_hash &&
      choices.predictions.length === 8 &&
      choices.preview.spec.cases.every(
        (c) => c.source === trial.results[0].candidate.id && rows[c.event.sequence].hash === c.event.hash,
      ),
    say('The walkthrough samples do not match their source events.', '全程演示的样本与来源事件不符。'),
  )
  const range = json(files, 'range.json')
  const events = rows.slice(55, 63).filter((e) => e.data.session_id === range.source.id)
  check(
    range.source.id === trial.results[2].candidate.id &&
      events.length === 2 &&
      range.events.length === events.length &&
      events[0].kind === 'runtime.lease_lost' &&
      events[1].kind === 'runtime.recovered' &&
      events.every((e, i) =>
        ['sequence', 'kind', 'at', 'hash'].every((key) => e[key] === range.events[i][key]),
      ) &&
      events[1].at - events[0].at === range.elapsed_ms,
    say('The recovery interval differs from the recorded session.', '接管区间与录制会话不符。'),
  )
}
function crosscheck() {
  checkWalkthrough()
  const { rows, files } = flows.runtime
  const pass = json(files, 'passed.json'),
    blocked = json(files, 'blocked.json'),
    decisions = json(files, 'decisions.json'),
    stock = json(files, 'inventory.json')
  check(
    pass.dataset_hash === blocked.dataset_hash && pass.id !== blocked.id,
    say('The two budgets used different datasets.', '预算对照使用了不同数据集。'),
  )
  const branches = new Set()
  for (const [report, limit] of [
    [pass, 23],
    [blocked, 22],
  ]) {
    const created = rows[report.event.sequence]
    check(
      created.hash === report.event.hash &&
        created.data.experiment_id === report.id &&
        created.data.dataset_hash === report.dataset_hash,
      say('The experiment has no matching creation event.', '实验没有对应的创建记录。'),
    )
    const total = report.results.reduce((n, row) => n + row.candidate.spent, 0)
    check(
      report.spec.max_candidate_units === limit &&
        total === 23 &&
        total === report.gate.candidate.total_units &&
        report.gate.passed === total <= limit,
      say('Branch usage does not match the budget check.', '预算门槛与分支消耗不符。'),
    )
    for (const result of report.results) {
      for (const side of ['baseline', 'candidate']) {
        const branch = result[side],
          end = rows[branch.event.sequence]
        check(
          end.data.sandbox === true && end.data.session_id === branch.id && end.hash === branch.event.hash,
          say('A sandbox branch has no matching final event.', '沙箱分支缺少对应的结束事件。'),
        )
        branches.add(branch.id)
      }
    }
  }
  const item = stock.before.find((row) => row.sku === 'SKU-1001'),
    readStock = rows[33].data.observation.output
  check(
    branches.size === 12 &&
      rows[33].data.reason === 'runtime.step_limit' &&
      item.available === readStock.available &&
      item.version === readStock.stock_version &&
      JSON.stringify(stock.after) === JSON.stringify(stock.before),
    say('The original inventory or stop point differs.', '原始库存或拦截点不一致。'),
  )
  check(
    rows[109].hash === decisions.event.hash &&
      rows[109].data.report_hash === decisions.report_hash &&
      decisions.predictions.length === 8 &&
      decisions.gate.disagreements === 1,
    say('The decision report differs from the event history.', '决策报告未与历史匹配。'),
  )
  const events = flows.refund.rows
  const ledger = json(flows.refund.files, 'ledger.json'),
    receipt = events[35].data.output
  const entry = ledger.ledger[0]
  check(
    events[31].data.output.writes === 0 &&
      events[27].actor !== events[33].actor &&
      events[32].data.fingerprint === events[33].data.fingerprint &&
      events[33].data.fingerprint === events[34].data.fingerprint,
    say('The refund has no matching independent approval.', '退款缺少对应的独立审批。'),
  )
  check(
    ledger.ledger.length === 1 &&
      receipt.verified &&
      receipt.receipt.operation_id === entry.operation_id &&
      entry.operation_id === events[27].run_id &&
      ledger.order_id === receipt.receipt.order_id &&
      entry.amount_cents === receipt.receipt.amount_cents &&
      events[34].data.output.operation_id === entry.operation_id &&
      entry.amount_cents === ledger.refunded_cents &&
      events[31].data.output.after_cents === ledger.paid_cents - ledger.refunded_cents,
    say('The refund receipt differs from the ledger.', '退款回执与账本不符。'),
  )
  check(
    events[36].data.snapshot_event.hash === events[28].hash &&
      events[43].data.output.sandbox &&
      events[43].data.output.verified &&
      !events.slice(36).some((e) => e.kind === 'gateway.executed'),
    say('The retest differs from the approved order.', '复测与审批订单不符。'),
  )
}
function load() {
  const data = JSON.parse(byId('data').textContent)
  byId('data').remove()
  for (const [id, flow] of Object.entries(flows)) {
    flow.id = id
    flow.files = data[id]
    check(
      Object.keys(flow.files).length === Object.keys(pins[id]).length &&
        Object.keys(pins[id]).every((name) => Object.hasOwn(flow.files, name)),
      say('The demo data is incomplete.', '演示数据不完整。'),
    )
    for (const [name, asset] of Object.entries(flow.files)) {
      if (name === 'walkthrough.png') flow.poster = 'data:image/png;base64,' + asset.value
      const bin = atob(asset.value)
      asset.bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) asset.bytes[i] = bin.charCodeAt(i)
      delete asset.value
      asset.url = URL.createObjectURL(new Blob([asset.bytes], { type: mediaType[name.split('.').pop()] }))
    }
    flow.lines = read(flow.files, flow.file).trimEnd().split('\n')
    flow.rows = flow.lines.map((line) => JSON.parse(line))
    const srt = read(flow.files, flow.movie + '.zh-CN.srt')
      .trim()
      .replaceAll('\r', '')
    const time = (stamp) =>
      stamp
        .split(':')
        .map((x) => Number(x.replace(',', '.')))
        .reduce((t, v) => t * 60 + v)
    const blocks = srt.split(/\n\n+/)
    const paired =
      id === 'walkthrough'
        ? read(flow.files, flow.movie + '.en.srt')
            .trim()
            .replaceAll('\r', '')
            .split(/\n\n+/)
            .map((block) => block.split('\n'))
        : null
    const translated = paired ? paired.map(([, , ...words]) => words.join(' ')) : englishCues[id]
    check(
      blocks.length === translated.length,
      say('Subtitle count differs from the recording.', '字幕数量与实录不符。'),
    )
    flow.subtitles = blocks.map((block, i) => {
      const [, span, ...words] = block.split('\n')
      const [start, end] = span.split(' --> ').map(time)
      check(!paired || paired[i][1] === span, say('The subtitle timings differ.', '两种字幕的时间不一致。'))
      return { start, end, span, en: translated[i], zh: words.join(' ') }
    })
    flow.tracks = ['en', 'zh'].map((lang) => {
      const cues = flow.subtitles.map(({ span, ...body }) => span.replaceAll(',', '.') + '\n' + body[lang])
      return URL.createObjectURL(new Blob(['WEBVTT\n\n' + cues.join('\n\n') + '\n'], { type: 'text/vtt' }))
    })
  }
  check(
    Object.keys(data).length === Object.keys(flows).length,
    say('The demo data is incomplete.', '演示数据不完整。'),
  )
}
function syncVideo(t) {
  position = t
  let idx = 0
  current.chapters.forEach(([start], i) => {
    if (start <= t + 0.01) idx = i
  })
  if (chapterIndex !== idx) {
    chapterIndex = idx
    text('step', String(idx + 1).padStart(2, '0') + ' / ' + current.chapters.length)
    const marker = current.chapters[idx][2]
    text('locate', say('View #', '查看 #') + marker + ' ↓')
    byId('locate').onclick = () => inspect(marker)
    Array.from(byId('chapters').children).forEach((btn, i) =>
      btn.setAttribute('aria-current', String(i === idx)),
    )
  }
  const subtitle = current.subtitles.find((item) => item.start <= t && t < item.end)
  text('caption', subtitle ? say(subtitle.en, subtitle.zh) : current.chapters[idx][1])
}
function switchFlow(id) {
  const flow = flows[id]
  if (current === flow) return
  current = flow
  film.pause()
  byId('video-error').hidden = true
  chapterIndex = -1
  budget = 23
  for (const key of Object.keys(flows)) byId(key).setAttribute('aria-pressed', String(key === id))
  const tracks = flow.tracks.map((src, i) => {
    const track = el('track')
    track.kind = 'captions'
    track.label = i === 0 ? 'English' : '简体中文'
    track.srclang = i === 0 ? 'en' : 'zh-CN'
    track.src = src
    return track
  })
  film.replaceChildren(...tracks)
  if (flow.poster) film.poster = flow.poster
  else film.removeAttribute('poster')
  film.src = flow.files[flow.movie + '.mp4'].url
  search.value = ''
  chosen = 27
  renderFlow(flow, 0, 'all')
}
function renderFlow(flow, time, scope) {
  text('source', flow.subtitle)
  text('title', flow.title)
  text('note', flow.note)
  chapterIndex = -1
  byId('chapters').replaceChildren(
    ...flow.chapters.map(([t, name, seq]) => {
      const btn = action('', () => {
        syncVideo(t)
        if (film.getBoundingClientRect().top < -80) film.scrollIntoView({ block: 'start' })
        if (film.error) return
        film.currentTime = t
        film.play().catch((error) => {
          if (error.name !== 'AbortError' && current === flow)
            text('caption', say('Use the video controls to resume.', '请使用视频播放控件继续。'))
        })
      })
      btn.append(
        el(
          'time',
          [Math.floor(Math.round(t) / 60), Math.round(t) % 60]
            .map((n) => String(n).padStart(2, '0'))
            .join(':'),
          'mono',
        ),
        el('span', name),
        el('span', '#' + seq, 'mono'),
      )
      return btn
    }),
  )
  syncVideo(time)
  scopes.replaceChildren(
    new Option(say('All events', '全部事件'), 'all'),
    ...flow.groups.map(([name], i) => new Option(name, String(i))),
  )
  scopes.value = scope
  filterEvents()
  renderLab()
}

function showFile(name, trigger) {
  film.pause()
  text('doc-title', name)
  const content = byId('content')
  content.textContent = read(current.files, name)
  const dialog = byId('document')
  // Clicking a button does not move focus to it in every WebKit configuration.
  dialog.addEventListener(
    'close',
    () => {
      if (trigger.isConnected && !dialog.open) trigger.focus({ preventScroll: true })
    },
    { once: true },
  )
  dialog.showModal()
  content.scrollTop = 0
}
function summary(rows) {
  byId('summary').replaceChildren(
    ...rows.map(([label, value]) => {
      const metric = el('div')
      metric.append(el('span', label), el('strong', value))
      return metric
    }),
  )
}
function fact(heading, body, label, sequence, file) {
  const item = el('article')
  const buttons = el('div', undefined, 'buttons')
  buttons.append(action(label + ' #' + sequence, () => inspect(sequence)))
  if (file)
    buttons.append(action(say('Source file', '原始文件'), (event) => showFile(file, event.currentTarget)))
  item.append(el('h3', heading), el('p', body), buttons)
  return item
}
function verdict(message, passed, label, sequence, filename, rawLabel) {
  byId('verdict').classList.toggle('fail', !passed)
  text('result', message)
  text('proof', label + ' #' + sequence)
  byId('proof').onclick = () => inspect(sequence)
  text('raw', rawLabel)
  byId('raw').onclick = (event) => showFile(filename, event.currentTarget)
}
const money = (cents) => '¥' + (cents / 100).toLocaleString(say('en-US', 'zh-CN'))
function renderLab() {
  const { files, rows } = current
  const isRefund = current === flows.refund
  byId('control').hidden = current !== flows.runtime
  if (current === flows.walkthrough) {
    const range = json(files, 'range.json')
    const trial = json(files, 'trial.json')
    const decisions = json(files, 'decisions.json')
    const gate = trial.gate
    text('labHeading', say('Check the recorded outcomes', '复核本次录制结果'))
    summary([
      [say('Refund verified', '核验退款'), money(rows[35].data.output.receipt.amount_cents)],
      [say('Candidate cases passed', '候选通过场景'), gate.candidate.passed + ' / ' + trial.results.length],
      [say('Time to takeover', '接管时间'), range.elapsed_ms + ' ms'],
      [
        say('Correct tool choices', '正确选择工具'),
        decisions.gate.candidate.passed + ' / ' + decisions.preview.spec.cases.length,
      ],
    ])
    verdict(
      say(
        'Worker lost its lease at #55. The replacement resumed the same session at #62.',
        '执行器在 #55 失去租约，另一个执行器在 #62 接管同一会话。',
      ),
      true,
      say('Takeover', '接管事件'),
      62,
      'range.json',
      say('View event index', '查看区间索引'),
    )
    byId('details').replaceChildren(
      fact(
        say('Six isolated branches', '六条隔离分支'),
        say(
          'The candidate used 23 units. The baseline used 25. Starting and ending inventory match.',
          '候选消耗 23 个单位，基线消耗 25 个。演练前后库存相同。',
        ),
        say('Experiment', '实验记录'),
        trial.event.sequence,
        'trial.json',
      ),
      fact(
        say('Same inputs, different tools', '相同输入下的工具分歧'),
        say(
          'At #65 one planner checked stock. The other requested a quote. Eight predictions ran locally.',
          '在 #65，一方先查库存，另一方先询价。八次预测均在本地执行。',
        ),
        say('Proposal', '原提议'),
        65,
        'decisions.json',
      ),
    )
    return
  }
  if (isRefund) {
    const ledger = json(files, 'ledger.json'),
      limit = rows[30].data.rules.auto_limit_cents
    text('labHeading', say('Approval, receipt and ledger', '审批、回执与账本'))
    summary([
      [say('Amount paid', '订单实付'), money(ledger.paid_cents)],
      [say('Automatic refund limit', '自动退款上限'), money(limit)],
      [say('Verified refund', '核验退款'), money(ledger.refunded_cents)],
      [say('Refundable balance', '可退余额'), money(ledger.paid_cents - ledger.refunded_cents)],
    ])
    verdict(
      ledger.order_id +
        say(' verified. Ledger entries for this refund · ', ' 核验通过，账本仅有 ') +
        ledger.ledger.length +
        say('.', ' 笔退款。'),
      true,
      say('Receipt', '交易回执'),
      35,
      'ledger.json',
      say('Open ledger', '查看账本'),
    )
    byId('details').replaceChildren(
      fact(
        say('Above the limit', '超限时暂停'),
        say(
          'The gateway paused the refund and calculated the balance before any ledger write.',
          '退款超过自动上限。先模拟可退余额，模拟过程没有写入账本。',
        ),
        say('Inspect simulation', '查看模拟'),
        31,
      ),
      fact(
        say('Approval bound to the request', '审批绑定原始请求'),
        say(
          'An independent reviewer approved the same fingerprint that appears in the request and execution records.',
          '由独立审批人确认。审批、请求和执行记录中的操作指纹一致。',
        ),
        say('Inspect approval', '查看批准'),
        33,
      ),
      fact(
        say('No duplicate payment', '复测没有二次入账'),
        say(
          'The sandbox restored the snapshot, encountered a read timeout and retried. No live payment was issued.',
          '从订单快照恢复，查询超时后在沙箱内重试。复测没有真实网关写入。',
        ),
        say('Retry event', '重试起点'),
        37,
      ),
    )
    return
  }
  const name = budget === 23 ? 'passed.json' : 'blocked.json',
    trial = json(files, name)
  const { baseline, candidate, passed } = trial.gate,
    cases = trial.results.length
  const model = json(files, 'decisions.json').gate
  const stock = json(files, 'inventory.json').before.find((row) => row.sku === 'SKU-1001')
  const recovered = rows.find(
    (e) => e.kind === 'runtime.recovered' && e.data.session_id === trial.results[2].candidate.id,
  )
  text('labHeading', say('One dataset, two budgets', '同一组任务，两次预算实验'))
  for (const n of [23, 22]) byId('budget' + n).setAttribute('aria-pressed', String(n === budget))
  summary([
    [say('Baseline passed', '基线达标'), baseline.passed + ' / ' + cases],
    [say('Candidate passed', '候选达标'), candidate.passed + ' / ' + cases],
    [
      say('Units · Baseline → Candidate', '执行单位 · 基线 → 候选'),
      baseline.total_units + ' → ' + candidate.total_units,
    ],
    [
      say('Candidate budget used', '候选预算用量'),
      candidate.total_units + ' / ' + trial.spec.max_candidate_units,
    ],
  ])
  const message = passed
    ? say(
        'Passed. All three candidate cases met their targets and used exactly the allowed budget.',
        '通过。候选的三组任务均达标，消耗恰好等于预算。',
      )
    : say(
        'Failed. The candidate exceeded its budget by one unit. Failed check · ',
        '未通过。候选超出 1 个执行单位，触发 ',
      ) +
      trial.gate.reasons.join(say(', ', '、')) +
      say('.', '。')
  verdict(
    message,
    passed,
    say('Experiment', '实验记录'),
    trial.event.sequence,
    name,
    say('View report', '查看报告'),
  )
  byId('details').replaceChildren(
    fact(
      say('Original stock unchanged', '原始库存未变'),
      say(
        'Step four stopped before writing. All 12 branches used isolated snapshots. ',
        '第 4 步写入前已拦截。12 条分支使用隔离快照，',
      ) +
        stock.sku +
        say(' stayed at ', ' 始终为 ') +
        stock.available +
        say(' units, version ', ' 件，版本 ') +
        stock.version +
        say('.', '。'),
      say('Stop point', '拦截点'),
      33,
      'inventory.json',
    ),
    fact(
      say('A worker recovered the session', '执行器完成接管'),
      say('Recorded recoveries · ', '本次候选发生 ') +
        candidate.recoveries +
        say(
          '. The new worker resumed from the last checkpoint and verified the sandbox result.',
          ' 次接管。从最后的检查点恢复，重新领取后核验沙箱结果。',
        ),
      say('Recovery event', '接管记录'),
      recovered.sequence,
    ),
    fact(
      say('Scoring the same inputs', '固定输入重新评分'),
      say(
        'On four proposals from the 23-unit trial, the baseline matched ',
        '另取预算 23 的 4 条历史提议，基线答对 ',
      ) +
        model.baseline.passed +
        say(' labels and the candidate matched ', ' 题，候选答对 ') +
        model.candidate.passed +
        say('. The choices differed only at #56.', ' 题。只有 #56 的选择不同。'),
      say('Inspect disagreement', '查看分歧'),
      56,
      'decisions.json',
    ),
  )
}

function reportSelection() {
  const list = byId('events')
  const index = activeRows.findIndex((e) => e.sequence === chosen)
  const event = activeRows[index]
  byId('previous').disabled = index <= 0
  byId('next').disabled = index === -1 || index === activeRows.length - 1
  const source = event && sourceId(event)
  byId('related').hidden = !source
  const isRelated = source && search.value === source && scopes.value === 'all'
  text(
    'related',
    isRelated
      ? say('Show all', '显示全部')
      : say('Same ', '仅看同一') +
          (event?.data.session_id
            ? say('session', '会话')
            : event?.run_id
              ? say('run', '任务')
              : say('experiment', '实验')),
  )
  byId('related').onclick = () => {
    scopes.value = 'all'
    search.value = isRelated ? '' : source
    filterEvents()
  }
  text(
    'selected',
    event ? '#' + chosen + ' · ' + eventName(event.kind) : say('No matching events', '没有匹配的事件'),
  )
  text(
    'meta',
    event
      ? event.actor + '　·　' + new Date(event.at).toISOString().replace('T', ' ').replace('Z', ' UTC')
      : say('Change the phase or the search term.', '请调整筛选阶段或查找内容。'),
  )
  // Format for reading. Hash validation uses the original line from the download.
  text('json', event ? JSON.stringify(event, null, 2) : '')
  byId('json').scrollTop = 0
  if (index < 0) return
  const old = list.querySelector('[aria-current="true"]')
  if (old) {
    old.removeAttribute('aria-current')
    old.tabIndex = -1
  }
  const selected = list.children[index]
  selected.tabIndex = 0
  selected.setAttribute('aria-current', 'true')
  const r = selected.getBoundingClientRect(),
    bounds = list.getBoundingClientRect()
  if (r.top < bounds.top + 3 || r.bottom > bounds.bottom - 3)
    list.scrollTop += r.top - bounds.top - (bounds.height - r.height) / 2
}
function filterEvents() {
  const query = search.value.toLowerCase().trim()
  const exactSource = query && current.rows.slice(1).some((event) => sourceId(event) === query)
  const [, lo, hi] = scopes.value === 'all' ? ['', 1, current.count] : current.groups[Number(scopes.value)]
  activeRows = current.rows.slice(lo, hi + 1).filter((event) => {
    if (exactSource) return sourceId(event) === query
    if (/^#?\d+$/.test(query)) return event.sequence === Number(query.replace('#', ''))
    return (
      !query ||
      labels[event.kind]?.some((name) => name.toLowerCase().includes(query)) ||
      current.lines[event.sequence].toLowerCase().includes(query)
    )
  })
  text('count', activeRows.length + ' / ' + current.count + say(' events', ' 条'))
  if (!activeRows.some((e) => e.sequence === chosen)) chosen = activeRows[0]?.sequence
  const list = byId('events')
  list.replaceChildren(
    ...activeRows.map((event) => {
      const btn = action('', () => {
        chosen = event.sequence
        reportSelection()
      })
      btn.tabIndex = -1
      btn.append(
        el('small', '#' + event.sequence, 'mono'),
        document.createTextNode(eventName(event.kind)),
        el('span', event.kind, 'mono'),
      )
      return btn
    }),
  )
  if (!activeRows.length)
    list.append(
      action(say('Clear filters', '清除筛选'), () => {
        scopes.value = 'all'
        search.value = ''
        filterEvents()
        search.focus()
      }),
    )
  reportSelection()
}
function inspect(sequence) {
  film.pause()
  chosen = sequence
  scopes.value = 'all'
  search.value = ''
  filterEvents()
  byId('audit-title').focus({ preventScroll: true })
  byId('audit').scrollIntoView({ block: 'start' })
}
function move(step) {
  const index = activeRows.findIndex((e) => e.sequence === chosen)
  const event = activeRows[index + step]
  if (!event) return
  chosen = event.sequence
  reportSelection()
}
function listFiles() {
  byId('assets').replaceChildren(
    ...Object.values(flows).map((flow) => {
      const section = el('details')
      section.append(
        el('summary', flow.title + '　·　' + Object.keys(flow.files).length + say(' files', ' 个文件')),
      )
      for (const [name, asset] of Object.entries(flow.files)) {
        const row = el('div')
        const link = el('a', name + ' ↓')
        link.download = name
        link.href = asset.url
        link.setAttribute(
          'aria-label',
          say('Download ', '下载') +
            (flow === flows.walkthrough
              ? say('walkthrough', '全程')
              : flow === flows.runtime
                ? say('inventory', '库存')
                : say('refund', '退款')) +
            say(' file ', '演示的 ') +
            name,
        )
        row.append(link, el('code', asset.hash))
        section.append(row)
      }
      return section
    }),
  )
}
function showVerified() {
  const flowsList = Object.values(flows)
  const count = flowsList.reduce((n, f) => n + f.count, 0)
  const files = flowsList.reduce((n, f) => n + Object.keys(f.files).length, 0)
  text('state', say('Verified · ' + count + ' events', '已核验 · ' + count + ' 条事件'))
  text(
    'verified',
    say(
      'All ' +
        files +
        ' SHA-256 digests and three checkpoints match. The walkthrough has 118 events, inventory 168 and refunds 43.',
      files + ' 份文件的 SHA-256 匹配。全程 118 条、库存 168 条、退款 43 条事件各自连续，三个检查点均匹配。',
    ),
  )
}
language.onclick = () => {
  if (!current || language.disabled) return
  english = !english
  translatePage()
  const updates = metadata()
  for (const key of Object.keys(flows)) Object.assign(flows[key], updates[key])
  const open = Array.from(byId('assets').children, (element) => element.open)
  listFiles()
  Array.from(byId('assets').children).forEach((element, i) => {
    element.open = open[i]
  })
  showVerified()
  renderFlow(current, position, scopes.value)
}
async function recheck() {
  language.disabled = true
  byId('recheck').disabled = true
  text('state', say('Checking', '校验中'))
  try {
    if (!globalThis.crypto?.subtle)
      throw Error(
        say(
          'SHA-256 is unavailable here. Open the full HTML file in a local browser.',
          '浏览器不支持在此位置进行 SHA-256 校验，请使用本地浏览器直接打开完整的 HTML 文件。',
        ),
      )
    if (!current) load()
    await Promise.all(Object.values(flows).map(validate))
    crosscheck()
    showVerified()
    byId('loading').hidden = true
    byId('review').hidden = false
    if (!current) {
      listFiles()
      switchFlow('walkthrough')
    }
    byId('recheck').disabled = false
    language.disabled = false
  } catch (error) {
    film.pause()
    text('state', say('Verification failed', '校验未通过'))
    byId('integrity').removeAttribute('href')
    byId('integrity').dataset.invalid = 'true'
    text('loading-title', say('Archive integrity could not be confirmed', '无法确认演示归档完整'))
    text(
      'failure',
      error.message +
        say(' Rebuild the review page from trusted source files.', ' 请重新从可信源码构建验收页。'),
    )
    byId('loading').hidden = false
    byId('review').hidden = true
    window.scrollTo(0, 0)
  }
}
for (const id of Object.keys(flows)) byId(id).onclick = () => switchFlow(id)
for (const n of [23, 22])
  byId('budget' + n).onclick = () => {
    budget = n
    renderLab()
  }
byId('recheck').onclick = recheck
byId('close').onclick = () => byId('document').close()
byId('previous').onclick = () => move(-1)
byId('next').onclick = () => move(1)
byId('events').onkeydown = (event) => {
  if (!activeRows.length || event.altKey || event.ctrlKey || event.metaKey) return
  const index = activeRows.findIndex((e) => e.sequence === chosen)
  const offset = { ArrowUp: -1, ArrowDown: 1, Home: -index, End: activeRows.length - index - 1 }[event.key]
  if (!Number.isInteger(offset)) return
  event.preventDefault()
  move(offset)
  byId('events').querySelector('[aria-current="true"]').focus({ preventScroll: true })
}
scopes.onchange = filterEvents
search.oninput = filterEvents
film.onerror = () => {
  byId('video-error').hidden = false
}
for (const type of ['timeupdate', 'seeked'])
  film.addEventListener(type, () => {
    if (current && !film.error) syncVideo(film.currentTime)
  })
recheck()
