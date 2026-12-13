'use strict'

// This viewer operates on the two published samples only. It never fetches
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
  ndjson: 'application/x-ndjson',
  json: 'application/json',
  srt: 'text/plain;charset=utf-8',
}
const pins = __BB_PINS__
const flows = {
  runtime: {
    title: '当库存预留被拦截',
    subtitle: '库存演练　/　0.3.0　·　168 条事件',
    note: '画面结束于 #109。另用相同输入将预算降至 22，生成 #110–168，作为未达标对照。',
    file: 'history.ndjson',
    movie: 'blackbox-runtime',
    count: 168,
    chapters: [
      [0, '申请预留 1 件商品', 27],
      [5.073, '拦截第 4 步写入', 33],
      [8.961, '运行 6 条隔离分支', 40],
      [14.979, '核对接管后的结果', 92],
      [18.487, '回到租约接管时刻', 51],
      [22.493, '对比缺货时的选择', 60],
      [30.059, '固定 4 条历史提议', 42],
      [34.308, '检查当时的输入', 56],
      [39.063, '定位唯一的分歧', 56],
      [48.031, '校验模型对照报告', 109],
    ],
    groups: [
      ['初始化记录', 1, 26],
      ['采集与拦截', 27, 33],
      ['预算 23 · 通过', 34, 92],
      ['固定输入对照', 93, 109],
      ['预算 22 · 未通过', 110, 168],
    ],
  },
  refund: {
    title: '一笔 ¥5,000 退款如何入账',
    subtitle: '退款演练　/　0.1.0　·　43 条事件',
    note: '录像使用本地测试账本。#27–35 是审批与入账，#36–43 是从原快照发起的隔离复测。',
    file: 'events.ndjson',
    movie: 'blackbox',
    count: 43,
    chapters: [
      [0, '接收退款任务', 27],
      [3.795, '检查自动额度', 30],
      [8.916, '核对模拟余额', 31],
      [15.334, '核验退款回执', 35],
      [18.229, '回看审批证据', 32],
      [23.51, '注入查询超时', 36],
      [32.089, '确认沙箱复测', 43],
      [34.81, '对比退款规划器', 26],
      [39.782, '检查候选版本', 26],
      [44.491, '校验审计链', 43],
    ],
    groups: [
      ['初始化记录', 1, 26],
      ['审批与入账', 27, 35],
      ['超时复测', 36, 43],
    ],
  },
}
const labels = {
  'run.queued': '接收任务',
  'order.read': '读取订单',
  'plan.created': '生成提议',
  'policy.checked': '检查策略',
  'policy.blocked': '策略拦截',
  'run.succeeded': '执行已核验',
  'approval.requested': '请求审批',
  'approval.approved': '审核人批准',
  'step.retry': '安排重试',
  'simulation.completed': '模拟完成',
  'gateway.executed': '网关执行',
  'sandbox.applied': '应用模拟结果',
  'evaluation.queued': '提交评估',
  'evaluation.completed': '完成评估',
  'runtime.started': '创建会话',
  'runtime.observed': '读取工具结果',
  'runtime.proposed': '选择下一步工具',
  'runtime.blocked': '拦截后续执行',
  'runtime.succeeded': '核验沙箱结果',
  'runtime.experiment_created': '创建成对实验',
  'runtime.simulated': '模拟写入',
  'runtime.lease_lost': '模拟执行器失联',
  'runtime.recovered': '执行器接管',
  'runtime.benchmark_created': '创建模型对照',
  'runtime.benchmark_claimed': '领取对照题目',
  'runtime.benchmark_scored': '记录预测结果',
  'runtime.benchmark_completed': '完成模型对照',
}
const film = byId('film')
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
      name + ' 文件摘要不匹配。',
    )
  }
  const head = json(files, 'head.json')
  check(
    head.tenant === 'demo' &&
      head.format === 'agent-blackbox-audit-v1' &&
      head.sequence === count &&
      rows.length === count + 1 &&
      read(files, 'head.json').trim() === lines[0],
    '归档头与检查点不一致。',
  )
  let prev = '0'.repeat(64)
  for (let i = 1; i <= count; i++) {
    const e = rows[i],
      line = lines[i]
    check(
      e.sequence === i && e.tenant === head.tenant && e.previous_hash === prev,
      '事件 #' + i + ' 未连接上一个摘要。',
    )
    // Remove just the top-level hash from the canonical export. Reserializing
    // the JSON could change Python's original floating point notation.
    const field = ',"hash":"' + e.hash + '"'
    const pos = line.lastIndexOf(field + ',"kind":')
    check(
      pos >= 0 &&
        (await sha256(encoder.encode(line.slice(0, pos) + line.slice(pos + field.length)))) === e.hash,
      '事件 #' + i + ' 摘要不匹配。',
    )
    prev = e.hash
  }
  check(prev === head.hash, '最终事件与检查点不符。')
}
function crosscheck() {
  const { rows, files } = flows.runtime
  const pass = json(files, 'passed.json'),
    blocked = json(files, 'blocked.json'),
    decisions = json(files, 'decisions.json'),
    stock = json(files, 'inventory.json')
  check(pass.dataset_hash === blocked.dataset_hash && pass.id !== blocked.id, '预算对照使用了不同数据集。')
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
      '实验没有对应的创建记录。',
    )
    const total = report.results.reduce((n, row) => n + row.candidate.spent, 0)
    check(
      report.spec.max_candidate_units === limit &&
        total === 23 &&
        total === report.gate.candidate.total_units &&
        report.gate.passed === total <= limit,
      '预算门槛与分支消耗不符。',
    )
    for (const result of report.results) {
      for (const side of ['baseline', 'candidate']) {
        const branch = result[side],
          end = rows[branch.event.sequence]
        check(
          end.data.sandbox === true && end.data.session_id === branch.id && end.hash === branch.event.hash,
          '沙箱分支缺少对应的结束事件。',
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
    '原始库存或拦截点不一致。',
  )
  check(
    rows[109].hash === decisions.event.hash &&
      rows[109].data.report_hash === decisions.report_hash &&
      decisions.predictions.length === 8 &&
      decisions.gate.disagreements === 1,
    '决策报告未与历史匹配。',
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
    '退款缺少对应的独立审批。',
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
    '退款回执与账本不符。',
  )
  check(
    events[36].data.snapshot_event.hash === events[28].hash &&
      events[43].data.output.sandbox &&
      events[43].data.output.verified &&
      !events.slice(36).some((e) => e.kind === 'gateway.executed'),
    '复测与审批订单不符。',
  )
}
function load() {
  const data = JSON.parse(byId('data').textContent)
  byId('data').remove()
  for (const [id, flow] of Object.entries(flows)) {
    flow.id = id
    flow.files = data[id]
    for (const [name, asset] of Object.entries(flow.files)) {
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
    flow.subtitles = srt.split(/\n\n+/).map((block) => {
      const [, span, ...words] = block.split('\n')
      const [start, end] = span.split(' --> ').map(time)
      return { start, end, body: words.join(' ') }
    })
    const vtt = 'WEBVTT\n\n' + srt.replace(/(\d\d:\d\d:\d\d),(\d{3})/g, '$1.$2') + '\n'
    flow.track = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }))
  }
  check(
    Object.keys(flows.runtime.files).length === 8 && Object.keys(flows.refund.files).length === 5,
    '演示数据不完整。',
  )
}
function syncVideo(t) {
  let idx = 0
  current.chapters.forEach(([start], i) => {
    if (start <= t + 0.01) idx = i
  })
  if (chapterIndex !== idx) {
    chapterIndex = idx
    text('step', String(idx + 1).padStart(2, '0') + ' / ' + current.chapters.length)
    const marker = current.chapters[idx][2]
    text('locate', '查看 #' + marker + ' ↓')
    byId('locate').onclick = () => inspect(marker)
    Array.from(byId('chapters').children).forEach((btn, i) =>
      btn.setAttribute('aria-current', String(i === idx)),
    )
  }
  const subtitle = current.subtitles.find((item) => item.start <= t && t < item.end)
  text('caption', subtitle?.body || current.chapters[idx][1])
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
  text('source', flow.subtitle)
  text('title', flow.title)
  text('note', flow.note)
  const track = el('track')
  track.kind = 'captions'
  track.label = '简体中文'
  track.srclang = 'zh-CN'
  track.src = flow.track
  film.replaceChildren(track)
  film.src = flow.files[flow.movie + '.mp4'].url
  byId('chapters').replaceChildren(
    ...flow.chapters.map(([t, name, seq]) => {
      const btn = action('', () => {
        syncVideo(t)
        if (film.getBoundingClientRect().top < -80) film.scrollIntoView({ block: 'start' })
        if (film.error) return
        film.currentTime = t
        film.play().catch((error) => {
          if (error.name !== 'AbortError' && current === flow) text('caption', '请使用视频播放控件继续。')
        })
      })
      btn.append(
        el('time', '00:' + String(Math.round(t)).padStart(2, '0'), 'mono'),
        el('span', name),
        el('span', '#' + seq, 'mono'),
      )
      return btn
    }),
  )
  syncVideo(0)
  scopes.replaceChildren(
    new Option('全部事件', 'all'),
    ...flow.groups.map(([name], i) => new Option(name, String(i))),
  )
  search.value = ''
  chosen = 27
  filterEvents()
  renderLab()
}

function showFile(name) {
  film.pause()
  text('doc-title', name)
  const content = byId('content')
  content.textContent = read(current.files, name)
  byId('document').showModal()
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
  if (file) buttons.append(action('原始文件', () => showFile(file)))
  item.append(el('h3', heading), el('p', body), buttons)
  return item
}
function verdict(message, passed, label, sequence, filename, rawLabel) {
  byId('verdict').classList.toggle('fail', !passed)
  text('result', message)
  text('proof', label + ' #' + sequence)
  byId('proof').onclick = () => inspect(sequence)
  text('raw', rawLabel)
  byId('raw').onclick = () => showFile(filename)
}
const money = (cents) => '¥' + (cents / 100).toLocaleString('zh-CN')
function renderLab() {
  const { files, rows } = current
  const isRefund = current === flows.refund
  byId('control').hidden = isRefund
  if (isRefund) {
    const ledger = json(files, 'ledger.json'),
      limit = rows[30].data.rules.auto_limit_cents
    text('labHeading', '审批、回执与账本')
    summary([
      ['订单实付', money(ledger.paid_cents)],
      ['自动退款上限', money(limit)],
      ['核验退款', money(ledger.refunded_cents)],
      ['可退余额', money(ledger.paid_cents - ledger.refunded_cents)],
    ])
    verdict(
      ledger.order_id + ' 核验通过，账本仅有 ' + ledger.ledger.length + ' 笔退款。',
      true,
      '交易回执',
      35,
      'ledger.json',
      '查看账本',
    )
    byId('details').replaceChildren(
      fact('超限时暂停', '退款超过自动上限。先模拟可退余额，模拟过程没有写入账本。', '查看模拟', 31),
      fact('审批绑定原始请求', '由独立审批人确认。审批、请求和执行记录中的操作指纹一致。', '查看批准', 33),
      fact(
        '复测没有二次入账',
        '从订单快照恢复，查询超时后在沙箱内重试。复测没有真实网关写入。',
        '重试起点',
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
  text('labHeading', '同一组任务，两次预算实验')
  for (const n of [23, 22]) byId('budget' + n).setAttribute('aria-pressed', String(n === budget))
  summary([
    ['基线达标', baseline.passed + ' / ' + cases],
    ['候选达标', candidate.passed + ' / ' + cases],
    ['执行单位 · 基线 → 候选', baseline.total_units + ' → ' + candidate.total_units],
    ['候选预算用量', candidate.total_units + ' / ' + trial.spec.max_candidate_units],
  ])
  const message = passed
    ? '通过。候选的三组任务均达标，消耗恰好等于预算。'
    : '未通过。候选超出 1 个执行单位，触发 ' + trial.gate.reasons.join('、') + '。'
  verdict(message, passed, '实验记录', trial.event.sequence, name, '查看报告')
  byId('details').replaceChildren(
    fact(
      '原始库存未变',
      '第 4 步写入前已拦截。12 条分支使用隔离快照，' +
        stock.sku +
        ' 始终为 ' +
        stock.available +
        ' 件，版本 ' +
        stock.version +
        '。',
      '拦截点',
      33,
      'inventory.json',
    ),
    fact(
      '执行器完成接管',
      '本次候选发生 ' + candidate.recoveries + ' 次接管。从最后的检查点恢复，重新领取后核验沙箱结果。',
      '接管记录',
      recovered.sequence,
    ),
    fact(
      '固定输入重新评分',
      '另取预算 23 的 4 条历史提议，基线答对 ' +
        model.baseline.passed +
        ' 题，候选答对 ' +
        model.candidate.passed +
        ' 题。只有 #56 的选择不同。',
      '查看分歧',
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
    isRelated ? '显示全部' : '仅看同一' + (event?.data.session_id ? '会话' : event?.run_id ? '任务' : '实验'),
  )
  byId('related').onclick = () => {
    scopes.value = 'all'
    search.value = isRelated ? '' : source
    filterEvents()
  }
  text('selected', event ? '#' + chosen + ' · ' + (labels[event.kind] || event.kind) : '没有匹配的事件')
  text(
    'meta',
    event
      ? event.actor + '　·　' + new Date(event.at).toISOString().replace('T', ' ').replace('Z', ' UTC')
      : '请调整筛选阶段或查找内容。',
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
      labels[event.kind]?.includes(query) ||
      current.lines[event.sequence].toLowerCase().includes(query)
    )
  })
  text('count', activeRows.length + ' / ' + current.count + ' 条')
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
        document.createTextNode(labels[event.kind] || event.kind),
        el('span', event.kind, 'mono'),
      )
      return btn
    }),
  )
  if (!activeRows.length)
    list.append(
      action('清除筛选', () => {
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
      section.append(el('summary', flow.title + '　·　' + Object.keys(flow.files).length + ' 个文件'))
      for (const [name, asset] of Object.entries(flow.files)) {
        const row = el('div')
        const link = el('a', name + ' ↓')
        link.download = name
        link.href = asset.url
        link.setAttribute(
          'aria-label',
          '下载' + (flow === flows.runtime ? '库存' : '退款') + '演示的 ' + name,
        )
        row.append(link, el('code', asset.hash))
        section.append(row)
      }
      return section
    }),
  )
}
async function recheck() {
  byId('recheck').disabled = true
  text('state', '校验中')
  try {
    if (!globalThis.crypto?.subtle)
      throw Error('浏览器不支持在此位置进行 SHA-256 校验，请使用本地浏览器直接打开完整的 HTML 文件。')
    if (!current) load()
    await Promise.all(Object.values(flows).map(validate))
    crosscheck()
    text('state', '已核验 · 211 条事件')
    text('verified', '13 份文件的 SHA-256 匹配。库存 168 条、退款 43 条事件各自连续，两个检查点均匹配。')
    byId('loading').hidden = true
    byId('review').hidden = false
    if (!current) {
      listFiles()
      switchFlow('runtime')
    }
    byId('recheck').disabled = false
  } catch (error) {
    film.pause()
    text('state', '校验未通过')
    byId('integrity').removeAttribute('href')
    byId('integrity').dataset.invalid = 'true'
    text('loading-title', '无法确认演示归档完整')
    text('failure', error.message + ' 请重新从可信源码构建验收页。')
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
