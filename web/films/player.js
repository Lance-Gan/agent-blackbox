// A standalone player. Media and bilingual transcripts are bundled at build time.
'use strict'

const films = {
  trailer: {
    src: 'product-film.mp4',
    title: ['A ¥5,000 decision', '一笔 5,000 元的退款'],
    description: [
      'An AI agent proposes a refund above its limit. Follow the approval, then see how a second worker takes over an interrupted inventory task.',
      '智能体申请的退款超过自动额度。先看人工审批如何把关，再看执行器失联后，另一台执行器如何接管库存任务。',
    ],
    chapters: [
      [0, 'The refund request', '退款申请'],
      [4, 'The automatic limit', '自动退款额度'],
      [12, 'Independent review', '独立审批'],
      [18, 'Receipt verification', '回执核验'],
      [22, 'Simulate a failure', '模拟执行器失联'],
      [30, 'Measure the takeover', '测量接管时间'],
      [36, 'Compare two planners', '对比两种规划策略'],
      [43.5, 'Verify the archive', '离线核验归档'],
    ],
  },
  demo: {
    src: 'walkthrough.mp4',
    title: ['Inside the console', '从审批到故障演练'],
    description: [
      'Follow a recorded run in the English console. Check a refund, inspect the recovery interval and compare tool choices. This recording is silent.',
      '跟随英文工作台实录，核对一笔退款，定位执行器接管区间，再比较工具选择。演示原片无声，可根据字幕跟练。',
    ],
    chapters: [
      [0, 'Start a refund', '提交退款'],
      [5.32, 'Inspect the policy', '检查拦截原因'],
      [13.84, 'Review the balance', '核对退款前后余额'],
      [20.4, 'Verify the receipt', '查看执行回执'],
      [23.92, 'Capture inventory', '采集库存快照'],
      [28, 'Inspect six branches', '查看六条模拟分支'],
      [36.4, 'Check the budget', '核对执行预算'],
      [40, 'Replay the takeover', '回放失联与接管'],
      [54.36, 'Find the first difference', '定位首次分歧'],
      [59.72, 'Reuse the same inputs', '复用相同输入'],
      [67.72, 'Compare tool choices', '比较工具选择'],
    ],
  },
}
const $ = (id) => document.getElementById(id)
const captions = JSON.parse($('captions').textContent)
const video = $('screen')
const cover = $('cover')
const nav = [...document.querySelectorAll('[data-film]')]
const pad = (n) => String(n).padStart(2, '0')
const timecode = (s) => pad(Math.floor(s / 60)) + ':' + pad(Math.floor(s % 60))
const pick = (en, zh) => (lang === 'zh' ? zh : en)

let film
let lang
let pending = null
let chapter = -1
let caption = -1
let subtitles = true
let fullscreen = false
let clearMessage
const tracks = {}

function url(name, t = 0, share = false) {
  // Do not share local paths, unrelated query parameters or URL fragments.
  const here =
    share && location.protocol === 'file:' ? 'https://lance-gan.github.io/agent-blackbox/' : location.href
  const link = new URL(here)
  link.hash = ''
  link.search = ''
  link.searchParams.set('film', name)
  if (t > 0) link.searchParams.set('t', String(Math.round(t * 1000) / 1000))
  if (lang === 'zh') link.searchParams.set('lang', 'zh')
  return link.href
}

function remember(position, push = false) {
  // Some browsers prohibit URL replacement for local files.
  if (location.protocol === 'file:') return
  if (push) history.pushState(null, '', url(film, position))
  else history.replaceState(null, '', url(film, position))
}

function chooseActive(list, previous, current) {
  const rows = $(list).children
  if (previous > -1) rows[previous]?.firstElementChild.removeAttribute('aria-current')
  if (current > -1) rows[current].firstElementChild.setAttribute('aria-current', 'true')
}

function paint() {
  const s = Math.max(0, pending ?? video.currentTime)
  const lines = captions[film]
  const chapters = films[film].chapters
  const which = chapters.findLastIndex(([at]) => at <= s)
  const ms = Math.round(s * 1000)
  const cue = lines.findIndex((row) => row.start <= ms && ms < row.end)
  if (which !== chapter) {
    chooseActive('chapters', chapter, which)
    chapter = which
    $('ordinal').textContent = pad(chapter + 1) + ' / ' + pad(chapters.length)
  }
  if (cue !== caption) {
    chooseActive('transcript', caption, cue)
    caption = cue
  }
  const visible = subtitles && cue >= 0
  const next = visible ? lines[cue][lang] : pick(...chapters[which].slice(1))
  if ($('caption').textContent !== next) $('caption').textContent = next
  $('caption').classList.toggle('quiet', !visible)
  $('share-time').textContent = timecode(sharePosition())
}

function sharePosition() {
  const last = captions[film].at(-1)
  // At the very end, replay the last caption rather than link to an empty frame.
  const at = pending ?? video.currentTime
  return Math.round(at * 1000) >= last.end ? last.start / 1000 : at
}

function syncTracks() {
  for (const [code, track] of Object.entries(tracks)) {
    track.mode = fullscreen && subtitles && lang === code ? 'showing' : 'disabled'
  }
}

function prepareTracks() {
  // Outside fullscreen the strip leaves approval controls and evidence unobstructed.
  if (!window.VTTCue || !video.addTextTrack) return
  for (const code of ['en', 'zh']) {
    const track = (tracks[code] ??= video.addTextTrack(
      'subtitles',
      code === 'en' ? 'English' : '中文',
      code === 'en' ? 'en' : 'zh-CN',
    ))
    track.mode = 'hidden'
    for (const cue of [...(track.cues || [])]) track.removeCue(cue)
    for (const row of captions[film]) track.addCue(new VTTCue(row.start / 1000, row.end / 1000, row[code]))
  }
  syncTracks()
}

function jump(position, play) {
  cover.hidden = true
  if (video.readyState >= 1 && video.duration > 0) {
    pending = null
    video.currentTime = Math.min(position, video.duration - 0.04)
  } else pending = position
  paint()
  if (play) start()
}

function buttons(id, entries) {
  const list = $(id)
  list.replaceChildren()
  for (const [at, label] of entries) {
    const li = document.createElement('li')
    const button = document.createElement('button')
    button.type = 'button'
    const stamp = document.createElement('time')
    stamp.dateTime = 'PT' + at + 'S'
    stamp.textContent = timecode(at)
    const title = document.createElement('span')
    title.textContent = label
    button.append(stamp, title)
    if (id === 'chapters') {
      const bars = document.createElement('span')
      bars.className = 'playhead'
      bars.setAttribute('aria-hidden', 'true')
      for (let n = 0; n < 4; n++) bars.append(document.createElement('i'))
      button.append(bars)
    }
    button.addEventListener('click', () => {
      jump(at, true)
      remember(at)
      if (!matchMedia('(min-width:901px)').matches || id === 'transcript') {
        $('screen').scrollIntoView({ block: 'center' })
        video.focus({ preventScroll: true })
      }
    })
    li.append(button)
    list.append(li)
  }
}

function translate() {
  document.documentElement.lang = pick('en', 'zh-CN')
  document.querySelectorAll('[data-en]').forEach((el) => {
    el.textContent = el.dataset[lang]
  })
  $('videos').setAttribute('aria-label', pick('Videos', '视频'))
  $('language').setAttribute('aria-label', pick('切换至中文', 'Switch to English'))
  $('language').lang = pick('zh-CN', 'en')
  $('title').textContent = pick(...films[film].title)
  document.title = $('title').textContent + ' · Agent Blackbox'
  $('description').textContent = pick(...films[film].description)
  $('cc').setAttribute('aria-label', pick('CC · Captions', 'CC · 字幕'))
  $('manual').setAttribute('aria-label', pick('Video link', '视频链接'))
  $('guide').href =
    'https://github.com/Lance-Gan/agent-blackbox' +
    pick('#run-the-local-demo', '/blob/codex/english-console/README.zh-CN.md#快速启动')
  cover.setAttribute('aria-label', pick('Play ', '播放') + $('title').textContent)
  for (const a of nav) {
    if (film === a.dataset.film) a.setAttribute('aria-current', 'page')
    else a.removeAttribute('aria-current')
    a.href = url(a.dataset.film)
  }
  const next = film === 'demo' ? 'trailer' : 'demo'
  $('next').href = url(next)
  $('next').firstElementChild.textContent =
    next === 'demo' ? pick('Play walkthrough', '播放操作演示') : pick('Play product film', '播放宣传片')
  buttons(
    'chapters',
    films[film].chapters.map(([s, en, zh]) => [s, pick(en, zh)]),
  )
  buttons(
    'transcript',
    captions[film].map((row) => [row.start / 1000, row[lang]]),
  )
  chapter = -1
  caption = -1
  syncTracks()
  paint()
  notice()
}

function notice(message = '', manual = '') {
  clearTimeout(clearMessage)
  $('feedback').textContent = message
  $('manual').hidden = !manual
  if (manual) {
    $('manual').value = manual
    $('manual').focus()
    $('manual').select()
  } else if (message) {
    clearMessage = setTimeout(() => notice(), 3500)
  }
}

function openFilm(name, at = 0) {
  const end = captions[name].at(-1).end / 1000
  const pos = Number.isFinite(at) && at >= 0 && at < end ? at : 0
  if (film !== name) {
    video.pause()
    film = name
    document.body.dataset.film = film
    $('error').hidden = true
    $('save').href = films[film].src
    cover.firstElementChild.src = film + '.webp'
    video.src = films[film].src
    prepareTracks()
  }
  if (pos === 0) video.pause()
  pending = pos
  cover.hidden = pos > 0 || !!video.error
  video.tabIndex = cover.hidden ? 0 : -1
  translate()
  if (video.readyState >= 1) {
    video.currentTime = pos
    pending = null
  }
}

function restore() {
  const params = new URLSearchParams(location.search)
  lang = params.get('lang') === 'zh' ? 'zh' : 'en'
  openFilm(params.get('film') === 'demo' ? 'demo' : 'trailer', Number(params.get('t')))
}

function start() {
  cover.hidden = true
  video.tabIndex = 0
  video.play().catch((e) => {
    if (e.name === 'NotAllowedError') notice(pick('Use the video controls to play.', '请使用视频控件播放。'))
  })
}

for (const link of [...nav, $('next')]) {
  link.addEventListener('click', (e) => {
    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    if (link.dataset.film === film) return
    openFilm(link.dataset.film || (film === 'demo' ? 'trailer' : 'demo'))
    remember(0, true)
    if (link === $('next')) {
      start()
      video.focus({ preventScroll: true })
      video.scrollIntoView({ block: 'center' })
    }
  })
}
$('language').addEventListener('click', () => {
  lang = pick('zh', 'en')
  translate()
  remember(pending ?? video.currentTime)
})
$('cc').addEventListener('click', () => {
  subtitles = !subtitles
  $('cc').setAttribute('aria-pressed', String(subtitles))
  syncTracks()
  paint()
})
$('speed').addEventListener('change', () => {
  video.playbackRate = Number($('speed').value)
})
cover.addEventListener('click', () => {
  start()
  video.focus({ preventScroll: true })
})
$('share').addEventListener('click', async () => {
  const link = url(film, sharePosition(), true)
  try {
    await navigator.clipboard.writeText(link)
    notice(pick('Video link copied.', '已复制视频链接。'))
  } catch {
    notice(pick('Copy this link to share the video.', '复制下方链接即可分享。'), link)
  }
})
video.addEventListener('play', () => {
  cover.hidden = true
  video.tabIndex = 0
  document.body.classList.add('playing')
})
video.addEventListener('pause', () => document.body.classList.remove('playing'))
video.addEventListener('timeupdate', paint)
video.addEventListener('seeked', paint)
video.addEventListener('loadedmetadata', () => {
  if (pending !== null) video.currentTime = pending
  pending = null
  video.playbackRate = Number($('speed').value)
  paint()
})
video.addEventListener('error', () => {
  cover.hidden = true
  video.tabIndex = 0
  $('error').hidden = false
})
document.addEventListener('fullscreenchange', () => {
  fullscreen = document.fullscreenElement === video
  syncTracks()
})
video.addEventListener('webkitbeginfullscreen', () => {
  fullscreen = true
  syncTracks()
})
video.addEventListener('webkitendfullscreen', () => {
  fullscreen = false
  syncTracks()
})
window.addEventListener('popstate', restore)
restore()
document.querySelector('main').hidden = false
