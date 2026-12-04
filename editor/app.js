// The PDF and Editor | PDF views of a `.typ` file. Orca owns the buffer; this frame reads it with
// `orca.document.session()`, edits it in the split view, and sends its text to the Typst worker,
// which compiles it (unsaved edits included) and streams back the PDF.
import { createViewer } from './viewer.js'

const MODE = document.body.dataset.mode // 'pdf' | 'split'
const $ = (id) => document.getElementById(id)
const els = {
  source: $('source'),
  divider: $('divider'),
  status: $('status'),
  toolbar: document.querySelector('.toolbar'),
  issuesToggle: $('issuesToggle'),
  issues: $('issues'),
  page: $('page'),
  zoomOut: $('zoomOut'),
  zoomIn: $('zoomIn'),
  zoomLabel: $('zoomLabel'),
  download: $('download'),
  compile: $('compile'),
  viewer: $('viewer'),
  empty: $('empty'),
  words: $('words'),
  outlineToggle: $('outlineToggle'),
  outline: $('outline'),
  findToggle: $('findToggle'),
  findBar: $('findBar'),
  findInput: $('findInput'),
  findCount: $('findCount'),
  findPrev: $('findPrev'),
  findNext: $('findNext'),
  findClose: $('findClose'),
  mainToggle: $('mainToggle'),
  mainMenu: $('mainMenu')
}

const request = (name, input = {}, timeoutMs = 30000) => orca.plugin.request(name, input, { timeoutMs })

// Orca refuses a request from an editor over 64 KiB, so longer text goes ahead in parts.
const PART_BYTES = 48 * 1024
const utf8 = new TextEncoder()
const jsonBytes = (text) => utf8.encode(JSON.stringify(text)).length

async function withText(input, text) {
  if (jsonBytes(text) <= PART_BYTES) return { ...input, text }
  const parts = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(text.length, start + PART_BYTES / 2)
    while (end - start > 1 && jsonBytes(text.slice(start, end)) > PART_BYTES) end = start + Math.floor((end - start) / 2)
    const last = text.charCodeAt(end - 1)
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end -= 1
    parts.push(text.slice(start, end))
    start = end
  }
  const uploadId = crypto.randomUUID()
  for (let index = 0; index < parts.length; index += 1) {
    await request('typst.text', { uploadId, index, count: parts.length, part: parts[index] })
  }
  return { ...input, textId: uploadId }
}

let sending = Promise.resolve()
function sendText() {
  const run = sending.then(async () => {
    if (!app.sessionId) return
    await request('typst.update', await withText({ sessionId: app.sessionId }, app.doc.value))
  })
  sending = run.catch(() => {})
  return run
}

const viewer = createViewer({
  scroller: els.viewer,
  pageInput: $('pageInput'),
  pageCount: $('pageCount'),
  zoomLabel: els.zoomLabel,
  onChange: () => {
    els.empty.hidden = true
    els.download.disabled = false
  },
  onFind: (result) => showFindResult(result)
})

const app = {
  doc: null,
  sessionId: null,
  attaching: null,
  file: null,
  relToRoot: null,
  main: null,
  polling: false,
  state: null,
  since: 0,
  shownRev: 0,
  loadingRev: 0,
  bytes: null,
  issuesOpen: false,
  userToggledIssues: false,
  editor: null,
  project: null,
  projectKey: null,
  closed: false
}

// ------------------------------------------------------------------ messages

function setEmpty(title, text) {
  if (viewer.hasDocument) return
  els.empty.hidden = false
  els.empty.querySelector('.title').textContent = title
  els.empty.querySelector('.muted').textContent = text ?? ''
  els.empty.querySelector('.choices')?.remove()
}

function showBanner(message) {
  if (message) console.warn(message)
  els.viewer.querySelector('.banner')?.remove()
  if (!message) return
  const banner = document.createElement('p')
  banner.className = 'banner'
  banner.textContent = message
  els.viewer.prepend(banner)
}

function setStatus(kind, text, title = '') {
  els.status.className = `status ${kind}`
  const label = document.createElement('span')
  label.textContent = text
  els.status.replaceChildren(label)
  els.status.dataset.title = title || text
  renderStatusTitle()
}

/** The status tooltip carries the full build details, plus the word count that narrow panes hide. */
function renderStatusTitle() {
  const words = els.words.hidden ? '' : els.words.textContent
  els.status.title = [els.status.dataset.title, words].filter(Boolean).join('\n')
}

const formatMs = (ms) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`)
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

// ------------------------------------------------------------------ reading position

const placeKey = () => (app.file ? `place:${MODE}:${app.file}` : null)

function savePlace() {
  const key = placeKey()
  if (!key) return
  try {
    const before = JSON.parse(localStorage.getItem(key) ?? 'null')
    const split = MODE === 'split' ? parseFloat(document.getElementById('app').style.getPropertyValue('--split')) || null : null
    const place = { pdf: viewer.getPlace() ?? before?.pdf ?? null, source: app.editor?.getPlace() ?? null, split, at: Date.now() }
    if (!place.pdf && !place.source) return
    localStorage.setItem(key, JSON.stringify(place))
  } catch {
    // Storage unavailable: positions are best-effort.
  }
}

function restorePlace() {
  let place = null
  try {
    place = JSON.parse(localStorage.getItem(placeKey()) ?? 'null')
  } catch {
    return
  }
  if (!place) return
  if (place.pdf) viewer.setPlace(place.pdf)
  if (place.split && app.applySplit) app.applySplit(place.split)
  if (place.source && app.editor) app.editor.setPlace(place.source)
}

let placeTimer = 0
function placeChanged() {
  if (placeTimer) return
  placeTimer = setTimeout(() => {
    placeTimer = 0
    savePlace()
  }, 300)
}

function trackPlace() {
  document.addEventListener('scroll', placeChanged, { capture: true, passive: true })
  for (const type of ['keyup', 'pointerup']) document.addEventListener(type, placeChanged, true)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') savePlace()
  })
  pruneStoredPlaces()
}

function pruneStoredPlaces() {
  try {
    const entries = []
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i)
      if (key?.startsWith('place:')) entries.push([key, JSON.parse(localStorage.getItem(key))?.at ?? 0])
    }
    entries.sort((a, b) => b[1] - a[1])
    for (const [key] of entries.slice(200)) localStorage.removeItem(key)
  } catch {
    // Ignore storage errors.
  }
}

// ------------------------------------------------------------------ session with the worker

async function attach(choice) {
  if (app.attaching) return app.attaching
  app.attaching = (async () => {
    setStatus('compiling', 'Finding this file in your workspaces…')
    const input = await withText({ ...choice }, app.doc.value)
    const answer = await request('typst.attach', input, 120000)
    if (!answer.sessionId) {
      showChoices(answer.candidates)
      return false
    }
    app.sessionId = answer.sessionId
    const firstAttach = !app.file
    app.file = answer.file
    if (firstAttach) restorePlace()
    app.relToRoot = answer.relToRoot
    app.main = answer.main
    els.compile.disabled = false
    applyState(answer.state)
    renderMain()
    if (answer.jump) jumpToLine(answer.jump.line)
    return true
  })()
  try {
    return await app.attaching
  } catch (error) {
    setStatus('failed', 'Could not start the preview')
    showBanner(error.message)
    return false
  } finally {
    app.attaching = null
  }
}

function showChoices(candidates) {
  setStatus('', 'Which file is this?')
  els.empty.hidden = false
  els.empty.querySelector('.title').textContent = candidates.length ? 'Which file is this?' : 'File not found'
  els.empty.querySelector('.muted').textContent = candidates.length
    ? 'Orca does not tell plugin editors where a file lives, and this text matches more than one file (or has unsaved edits). Pick it:'
    : 'No .typ file in your workspaces matches this text. Save the file, then reopen this view.'
  els.empty.querySelector('.choices')?.remove()
  const list = document.createElement('div')
  list.className = 'choices'
  for (const candidate of candidates) {
    const button = document.createElement('button')
    button.textContent = candidate.label
    button.title = candidate.path
    button.addEventListener('click', async () => {
      list.remove()
      if (await attach({ path: candidate.path, workspaceId: candidate.workspaceId })) void poll()
    })
    list.append(button)
  }
  els.empty.append(list)
}

async function poll() {
  if (app.polling) return
  app.polling = true
  try {
    await pollLoop()
  } finally {
    app.polling = false
  }
}

async function pollLoop() {
  while (!app.closed && app.sessionId) {
    const sessionId = app.sessionId
    try {
      const state = await request('typst.wait', { sessionId, since: app.since }, 60000)
      if (app.lostContact) {
        app.lostContact = false
        showBanner('')
      }
      if (sessionId === app.sessionId) applyState(state)
    } catch (error) {
      if (app.closed) return
      if (sessionId !== app.sessionId) continue // Switched to another main file meanwhile.
      if (String(error.message).includes('session_lost')) {
        app.sessionId = null
        if (await attach()) continue
        return
      }
      if (error.code !== 'timeout') {
        app.lostContact = true
        showBanner(`Lost contact with the Typst worker: ${error.message}`)
        await new Promise((resolve) => setTimeout(resolve, 2000))
      }
    }
  }
}

let updateTimer = 0
function textChanged() {
  clearTimeout(updateTimer)
  updateTimer = setTimeout(async () => {
    if (!app.sessionId) return
    try {
      await sendText()
      scheduleProjectRefresh()
    } catch (error) {
      if (String(error.message).includes('session_lost')) {
        app.sessionId = null
        if (await attach()) void poll()
      }
    }
  }, 120)
}

async function recompile() {
  if (!app.sessionId) return
  clearTimeout(updateTimer)
  try {
    await sendText()
    applyState(await request('typst.compile', { sessionId: app.sessionId }))
  } catch (error) {
    showBanner(error.message)
  }
}

// ------------------------------------------------------------------ main file

const baseName = (file) => slashes(file).replace(/^.*\//, '')

/** Relative path from this file's folder to `file`, for labels. */
function fromHere(file) {
  const here = slashes(app.file).split('/').slice(0, -1)
  const there = slashes(file).split('/')
  let common = 0
  while (common < here.length && common < there.length - 1 && here[common].toLowerCase() === there[common].toLowerCase()) common += 1
  return [...here.slice(common).map(() => '..'), ...there.slice(common)].join('/')
}

/** The chip naming the main file: shown only when this file is, or could be, part of another document. */
function renderMain() {
  const main = app.main
  const root = app.state?.root
  const standalone = root && slashes(root).toLowerCase() === slashes(app.file).toLowerCase()
  els.mainToggle.hidden = !main || (standalone && main.mains.length === 0 && main.via !== 'pinned')
  if (els.mainToggle.hidden) return
  els.mainToggle.textContent = standalone ? 'standalone' : `in ${baseName(root)}`
  const how = { comment: 'set by its typst-root comment', pinned: 'picked by you', auto: 'it includes this file', self: 'nothing includes this file' }[main.via]
  els.mainToggle.title = standalone
    ? `Compiling this file on its own (${how}). Click to change.`
    : `Compiling ${fromHere(root)} (${how}). Click to change.`
}

function renderMainMenu() {
  const menu = els.mainMenu
  menu.textContent = ''
  const current = slashes(app.state?.root ?? '').toLowerCase()
  const add = (label, where, choice, checked) => {
    const button = document.createElement('button')
    button.className = 'item'
    button.setAttribute('role', 'menuitemradio')
    button.setAttribute('aria-checked', String(checked))
    button.textContent = `${checked ? '✓ ' : ' '}${label}`
    if (where) {
      const span = document.createElement('span')
      span.className = 'where'
      span.textContent = where
      button.append(span)
    }
    button.addEventListener('click', () => {
      closeMainMenu()
      void switchMain(choice)
    })
    menu.append(button)
  }
  const pinned = app.main.via === 'pinned'
  if (app.main.via === 'comment') {
    const note = document.createElement('div')
    note.className = 'empty-note'
    note.textContent = 'This file names its main file in a typst-root comment.'
    menu.append(note)
    return
  }
  add('Automatic', app.main.mains[0] ? fromHere(app.main.mains[0]) : 'this file', 'auto', !pinned)
  for (const file of app.main.mains) add(baseName(file), fromHere(file), file, pinned && slashes(file).toLowerCase() === current)
  add('This file alone', '', app.file, pinned && slashes(app.file).toLowerCase() === current)
}

async function switchMain(choice) {
  const old = app.sessionId
  app.sessionId = null
  await request('typst.detach', { sessionId: old }).catch(() => undefined)
  if (await attach({ path: app.file, main: choice })) void poll()
}

function closeMainMenu() {
  els.mainMenu.hidden = true
  els.mainToggle.setAttribute('aria-expanded', 'false')
}
els.mainToggle.addEventListener('click', (event) => {
  event.stopPropagation()
  if (!els.mainMenu.hidden) return closeMainMenu()
  renderMainMenu()
  placePopover(els.mainMenu)
  els.mainToggle.setAttribute('aria-expanded', 'true')
  els.mainMenu.querySelector('button')?.focus()
})
document.addEventListener('click', (event) => {
  if (!els.mainMenu.hidden && !els.mainMenu.contains(event.target)) closeMainMenu()
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !els.mainMenu.hidden) closeMainMenu()
})

// ------------------------------------------------------------------ build state

function applyState(state) {
  if (!state) return
  if (state.jump) jumpToLine(state.jump.line)
  app.state = state
  app.since = state.version
  const result = state.result
  if (state.status === 'compiling' || (state.status === 'idle' && !result)) {
    setStatus('compiling', 'Compiling…', `Compiling ${state.name}…\n${state.root}`)
  } else if (result) {
    const errors = result.issues.filter((issue) => issue.severity === 'error').length
    const warnings = result.issues.filter((issue) => issue.severity === 'warning').length
    const time = formatMs(result.durationMs)
    const summary =
      state.status === 'ok'
        ? `Compiled in ${time}`
        : state.status === 'warnings'
          ? `Compiled (${plural(warnings, 'warning')}) in ${time}`
          : errors
            ? `Build failed (${plural(errors, 'error')})`
            : 'Build failed'
    const title = `${summary}\n${state.root}\nRoot: ${state.typstRoot}\nOutput: ${state.outDir}`
    setStatus(state.status, state.status === 'failed' ? 'Failed' : time, title)
    renderIssues(result)
    if (!state.rev && !viewer.hasDocument) setEmpty('The build produced no PDF', 'See the diagnostics above.')
  }
  if (state.status !== 'compiling' && app.projectKey !== state.version) {
    app.projectKey = state.version
    void refreshProject()
  }
  if (state.rev && state.rev !== app.shownRev && state.rev !== app.loadingRev) {
    void loadPdf(state.rev, state.chunks, state.pdfSize)
  }
}

const slashes = (file) => String(file).replace(/\\/g, '/')

function issueTargetsThisFile(issue) {
  if (!app.relToRoot) return false
  if (!issue.file) return app.relToRoot === app.state?.name
  const file = slashes(issue.file).replace(/^\.\//, '')
  return file.toLowerCase() === slashes(app.relToRoot).toLowerCase() || file.toLowerCase() === slashes(app.file).toLowerCase()
}

function renderIssues(result) {
  const issues = result?.issues ?? []
  const errors = issues.filter((issue) => issue.severity === 'error').length
  const warnings = issues.filter((issue) => issue.severity === 'warning').length
  els.issuesToggle.hidden = !result
  els.issuesToggle.className = `chip ${errors ? 'error' : warnings ? 'warning' : ''}`
  els.issuesToggle.textContent = errors
    ? warnings
      ? `${plural(errors, 'error')}, ${plural(warnings, 'warning')}`
      : plural(errors, 'error')
    : warnings
      ? plural(warnings, 'warning')
      : 'Log'
  els.issuesToggle.title = 'Show or hide diagnostics and raw output'
  if (!app.userToggledIssues) app.issuesOpen = errors > 0

  els.issues.textContent = ''
  for (const issue of issues) {
    const row = document.createElement('div')
    row.className = `issue ${issue.severity}`
    const dot = document.createElement('span')
    dot.className = 'dot'
    const body = document.createElement('div')
    const where = document.createElement('div')
    where.className = 'where'
    const loc = issue.line ? (issue.column ? `line ${issue.line}:${issue.column}` : `line ${issue.line}`) : null
    where.textContent = [issue.file, loc].filter(Boolean).join(', ') || issue.severity
    const message = document.createElement('div')
    message.className = 'message'
    message.textContent = issue.message
    body.append(where, message)
    row.append(dot, body)
    if (issue.line && issueTargetsThisFile(issue) && app.editor) {
      row.classList.add('jump')
      row.title = `Go to line ${issue.line}`
      row.addEventListener('click', () => app.editor.goToLine(issue.line, issue.column ?? 1))
    } else if (issue.line && issue.file && isProjectFile(issue.file)) {
      row.classList.add('jump')
      row.title = `Open ${issue.file} at line ${issue.line}`
      row.addEventListener('click', () => void openSource(issue.file, issue.line))
    }
    els.issues.append(row)
  }
  if (result?.logTail) {
    const details = document.createElement('details')
    const summary = document.createElement('summary')
    summary.textContent = 'Compiler output'
    const pre = document.createElement('pre')
    pre.textContent = result.logTail
    details.append(summary, pre)
    els.issues.append(details)
  }
  els.issues.hidden = !app.issuesOpen || !result
  app.editor?.markErrors(
    issues.filter((issue) => issue.severity === 'error' && issue.line && issueTargetsThisFile(issue)).map((issue) => issue.line)
  )
}

els.issuesToggle.addEventListener('click', () => {
  app.userToggledIssues = true
  app.issuesOpen = !app.issuesOpen
  els.issues.hidden = !app.issuesOpen
})

// ------------------------------------------------------------------ project: outline, words, completions

let projectTimer = 0
function scheduleProjectRefresh() {
  clearTimeout(projectTimer)
  projectTimer = setTimeout(() => void refreshProject(), 1000)
}

async function refreshProject() {
  if (!app.sessionId) return
  try {
    app.project = await request('typst.project', { sessionId: app.sessionId })
  } catch {
    return
  }
  app.editor?.projectChanged()
  const words = app.project.words ?? 0
  els.words.hidden = !words
  els.words.textContent = `${words.toLocaleString()} words`
  els.words.title = 'Approximate word/character count in the document body (without math, code, or comments)'
  renderStatusTitle()
  if (!els.outline.hidden) renderOutline()
}

function renderOutline() {
  const list = els.outline
  list.textContent = ''
  const items = app.project?.outline ?? []
  if (items.length === 0) {
    const note = document.createElement('div')
    note.className = 'empty-note'
    note.textContent = app.project ? 'No headings (= Heading) in this document.' : 'Reading the document…'
    list.append(note)
    return
  }
  const top = Math.min(...items.map((item) => item.level))
  const seenTitles = new Map()
  for (const item of items) {
    const normTitle = item.title.replace(/\s+/g, ' ').trim().toLowerCase()
    const occurrence = seenTitles.get(normTitle) ?? 0
    seenTitles.set(normTitle, occurrence + 1)

    const button = document.createElement('button')
    button.className = 'item'
    button.setAttribute('role', 'menuitem')
    button.style.paddingLeft = `${10 + (item.level - top) * 14}px`
    if (item.level === top) button.style.fontWeight = '600'
    button.textContent = item.title
    const rel = relToRoot(item.file)
    if (rel.toLowerCase() !== String(app.relToRoot ?? '').toLowerCase()) {
      const where = document.createElement('span')
      where.className = 'where'
      where.textContent = rel
      button.append(where)
    }
    button.title = `${rel}, line ${item.line}`
    button.addEventListener('click', () => {
      closeOutline()
      if (app.editor && rel.toLowerCase() === String(app.relToRoot ?? '').toLowerCase()) {
        app.editor.goToLine(item.line)
      } else if (app.editor) {
        void openSource(rel, item.line)
      }
      void viewer.goToHeading(item.title, occurrence)
    })
    list.append(button)
  }
}

function relToRoot(file) {
  const rootDir = slashes(app.state?.root ?? '').replace(/\/[^/]*$/, '')
  const normalized = slashes(file)
  return rootDir && normalized.toLowerCase().startsWith(`${rootDir.toLowerCase()}/`)
    ? normalized.slice(rootDir.length + 1)
    : normalized
}

/** Popovers open just below the toolbar, which wraps onto a second row in very narrow panes. */
function placePopover(popover) {
  popover.style.top = `${els.toolbar.offsetHeight + 2}px`
  popover.hidden = false
}

function openOutline() {
  placePopover(els.outline)
  els.outlineToggle.setAttribute('aria-expanded', 'true')
  renderOutline()
  els.outline.querySelector('button')?.focus()
}
function closeOutline() {
  els.outline.hidden = true
  els.outlineToggle.setAttribute('aria-expanded', 'false')
}
els.outlineToggle.addEventListener('click', (event) => {
  event.stopPropagation()
  if (els.outline.hidden) openOutline()
  else closeOutline()
})
document.addEventListener('click', (event) => {
  if (!els.outline.hidden && !els.outline.contains(event.target)) closeOutline()
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !els.outline.hidden) closeOutline()
})

// ------------------------------------------------------------------ navigation helpers

function toast(message) {
  document.querySelector('.toast')?.remove()
  const note = document.createElement('div')
  note.className = 'toast'
  note.textContent = message
  document.querySelector('.preview').append(note)
  setTimeout(() => note.remove(), 3500)
}

function isProjectFile(file) {
  const name = slashes(file)
  return !/^(?:[A-Za-z]:)?\//.test(name)
}

function jumpToLine(line) {
  if (app.editor) app.editor.flashLine(line)
}

async function openSource(file, line) {
  try {
    const answer = await request('typst.open', { sessionId: app.sessionId, file, line })
    if (answer.opened) toast(`Opened ${answer.rel}, line ${line}`)
    else if (answer.reason === 'outside') toast(`${file}, line ${line} (outside this workspace)`)
    else if (answer.reason === 'unsupported' || answer.reason === 'permission_denied' || answer.reason === 'capability_denied') {
      toast(`${file}, line ${line}. To open it from here, allow the plugin to open files in Settings → Plugins.`)
    } else toast(`${file}, line ${line}${answer.message ? ` (could not open it: ${answer.message})` : ''}`)
  } catch (error) {
    toast(`${file}, line ${line} (could not open it: ${error.message})`)
  }
}

// ------------------------------------------------------------------ PDF transfer

function decodeInto(text, into, offset) {
  const binary = atob(text)
  for (let i = 0; i < binary.length; i += 1) into[offset + i] = binary.charCodeAt(i)
  return binary.length
}

async function loadPdf(rev, chunks, size) {
  app.loadingRev = rev
  try {
    const bytes = new Uint8Array(size)
    let offset = 0
    for (let index = 0; index < chunks; index += 1) {
      const { data } = await request('typst.chunk', { sessionId: app.sessionId, rev, index }, 60000)
      if (app.loadingRev !== rev) return
      offset += decodeInto(data, bytes, offset)
    }
    app.bytes = bytes.slice()
    await viewer.show(bytes)
    app.shownRev = rev
    showBanner('')
  } catch (error) {
    if (error.code !== 'conflict') showBanner(`Could not load the PDF: ${error.message}`)
  } finally {
    if (app.loadingRev === rev) app.loadingRev = 0
  }
}

// ------------------------------------------------------------------ find in PDF

function showFindResult({ query, count, index, capped }) {
  if (!query.trim()) els.findCount.textContent = ''
  else if (!count) els.findCount.textContent = 'No matches'
  else els.findCount.textContent = `${index + 1} of ${count.toLocaleString()}${capped ? '+' : ''}`
  els.findInput.classList.toggle('none', Boolean(query.trim()) && !count)
  els.findPrev.disabled = els.findNext.disabled = count < 2
}

function openFind() {
  els.findBar.hidden = false
  els.findToggle.setAttribute('aria-expanded', 'true')
  const selected = window.getSelection()?.toString().trim()
  if (selected && selected.length < 200 && els.viewer.contains(window.getSelection().anchorNode)) els.findInput.value = selected
  els.findInput.focus()
  els.findInput.select()
  if (els.findInput.value) void viewer.find(els.findInput.value)
}

function closeFind() {
  els.findBar.hidden = true
  els.findToggle.setAttribute('aria-expanded', 'false')
  void viewer.clearFind()
  els.viewer.focus()
}

let findTimer = 0
els.findInput.addEventListener('input', () => {
  clearTimeout(findTimer)
  findTimer = setTimeout(() => void viewer.find(els.findInput.value), 200)
})
els.findInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault()
    clearTimeout(findTimer)
    if (viewer.findQuery !== els.findInput.value) void viewer.find(els.findInput.value)
    else if (event.shiftKey) viewer.findPrevious()
    else viewer.findNext()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    closeFind()
  }
})
els.findToggle.addEventListener('click', () => (els.findBar.hidden ? openFind() : closeFind()))
els.findPrev.addEventListener('click', () => viewer.findPrevious())
els.findNext.addEventListener('click', () => viewer.findNext())
els.findClose.addEventListener('click', closeFind)

// ------------------------------------------------------------------ controls

els.compile.addEventListener('click', () => void recompile())
els.zoomIn.addEventListener('click', () => viewer.stepZoom(1))
els.zoomOut.addEventListener('click', () => viewer.stepZoom(-1))
els.zoomLabel.addEventListener('click', () => viewer.setZoom('fit'))
els.download.addEventListener('click', async () => {
  if (!app.bytes || !orca.files?.saveAs) return
  const name = (app.state?.name ?? 'document.typ').replace(/\.[^.]+$/, '.pdf')
  try {
    await orca.files.saveAs({ suggestedName: name, mimeType: 'application/pdf', data: app.bytes.slice().buffer })
  } catch (error) {
    showBanner(`Could not save: ${error.message}`)
  }
})
if (!orca.files?.saveAs) els.download.hidden = true

window.addEventListener(
  'keydown',
  (event) => {
    const mod = event.ctrlKey || event.metaKey
    if (!mod) return
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      void recompile()
    } else if (!app.editor?.hasFocus() && !event.altKey && (event.key === 'f' || event.key === 'F')) {
      event.preventDefault()
      event.stopPropagation()
      openFind()
    } else if (!app.editor?.hasFocus() && (event.key === '=' || event.key === '+')) {
      event.preventDefault()
      viewer.stepZoom(1)
    } else if (!app.editor?.hasFocus() && event.key === '-') {
      event.preventDefault()
      viewer.stepZoom(-1)
    } else if (!app.editor?.hasFocus() && event.key === '0') {
      event.preventDefault()
      viewer.setZoom('fit')
    }
  },
  true
)

function setupDivider() {
  const rootEl = document.getElementById('app')
  const saved = (() => {
    try {
      return Number(localStorage.getItem('split')) || 50
    } catch {
      return 50
    }
  })()
  const apply = (percent) => rootEl.style.setProperty('--split', `${Math.min(80, Math.max(20, percent))}%`)
  apply(saved)
  let dragging = false
  els.divider.addEventListener('pointerdown', (event) => {
    dragging = true
    els.divider.classList.add('dragging')
    els.divider.setPointerCapture(event.pointerId)
  })
  els.divider.addEventListener('pointermove', (event) => {
    if (!dragging) return
    apply((event.clientX / window.innerWidth) * 100)
  })
  const stop = () => {
    if (!dragging) return
    dragging = false
    els.divider.classList.remove('dragging')
    try {
      localStorage.setItem('split', String(parseFloat(rootEl.style.getPropertyValue('--split'))))
    } catch {
      // Storage unavailable.
    }
  }
  els.divider.addEventListener('pointerup', stop)
  els.divider.addEventListener('pointercancel', stop)
  els.divider.addEventListener('dblclick', () => apply(50))
  els.divider.addEventListener('keydown', (event) => {
    const current = parseFloat(rootEl.style.getPropertyValue('--split')) || 50
    if (event.key === 'ArrowLeft') apply(current - 2)
    if (event.key === 'ArrowRight') apply(current + 2)
  })
  return apply
}

// ------------------------------------------------------------------ start

async function start() {
  if (MODE === 'split') {
    app.applySplit = setupDivider()
    const { createSourceEditor } = await import('./source-editor.js')
    app.doc = await orca.document.session({ debounceMs: 150 })
    app.editor = createSourceEditor(els.source, {
      text: app.doc.value,
      readOnly: app.doc.readOnly,
      getProject: () => app.project,
      onChange: (text) => {
        app.doc.change(text)
        textChanged()
      }
    })
    app.doc.onReplace((text) => {
      app.editor.replace(text)
      textChanged()
    })
    requestAnimationFrame(() => app.editor.focus())
  } else {
    app.doc = await orca.document.session()
    app.doc.onReplace(() => textChanged())
  }
  trackPlace()
  if (await attach()) void poll()
}

window.addEventListener('pagehide', () => {
  savePlace()
  app.closed = true
  if (app.sessionId) void request('typst.detach', { sessionId: app.sessionId }).catch(() => undefined)
})

start().catch((error) => {
  setStatus('failed', 'Could not start')
  showBanner(error.message)
})
