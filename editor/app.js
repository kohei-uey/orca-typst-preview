// The PDF and Editor | PDF views of a `.typ` file. Orca owns the buffer; this frame reads it with
// `orca.document.session()`, edits it in the split view, and sends its text to the Typst worker,
// which compiles it (unsaved edits included) and streams back the PDF.
import { renderLayout } from './layout.js'
import { createViewer } from './viewer.js'

const MODE = document.body.dataset.mode // 'pdf' | 'split'
renderLayout(document.getElementById('app'), MODE)

const $ = (id) => document.getElementById(id)
const els = Object.fromEntries(
  [
    'source', 'divider', 'status', 'mainToggle', 'mainName', 'mainMenu', 'page', 'pageInput', 'pageCount', 'zoomOut', 'zoomIn',
    'zoomLabel', 'zoomGroup', 'recompile', 'emptyRecompile', 'more', 'moreMenu', 'outline', 'problems', 'findBar', 'findInput', 'findCount', 'findPrev', 'findNext',
    'findClose', 'buildEdge', 'viewer', 'empty'
  ].map((id) => [id, $(id)])
)
const menuItem = (action) => els.moreMenu.querySelector(`[data-action="${action}"]`)

/** A build that ends sooner than this shows no progress at all. */
const BUSY_DELAY_MS = 300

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
  pageInput: els.pageInput,
  pageCount: els.pageCount,
  zoomLabel: els.zoomLabel,
  onChange: () => {
    menuItem('save').ariaDisabled = 'false'
    renderBuild()
  },
  onFind: (result) => showFindResult(result)
})

const app = {
  doc: null,
  editor: null,
  sessionId: null,
  attaching: null,
  file: null,
  relToRoot: null,
  main: null,
  polling: false,
  closed: false,
  /** The worker's latest build snapshot. */
  state: null,
  since: 0,
  shownRev: 0,
  loadingRev: 0,
  bytes: null,
  project: null,
  projectKey: null,
  /** Files to choose from when the text matched more than one. */
  candidates: null,
  /** A message that replaces the build status until it is cleared: { text, title }. */
  notice: null,
  problemsOpen: false,
  userToggledProblems: false,
  busyShown: false,
  busyTimer: 0
}

const slashes = (file) => String(file).replace(/\\/g, '/')
const baseName = (file) => slashes(file).replace(/^.*\//, '')
const sameFile = (a, b) => slashes(a).toLowerCase() === slashes(b).toLowerCase()
const formatMs = (ms) => (ms < 100 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`)
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

// ------------------------------------------------------------------ build state

/** Building, or fetching and painting the PDF the build produced: both read as "compiling". */
function isBusy() {
  const state = app.state
  return !state || state.status === 'compiling' || (state.status === 'idle' && !state.result) || app.loadingRev !== 0
}

/** Shows "compiling" only once a build has run for BUSY_DELAY_MS, and hides it the moment it ends. */
function syncBusy() {
  if (isBusy()) {
    if (!app.busyShown && !app.busyTimer) {
      app.busyTimer = setTimeout(() => {
        app.busyTimer = 0
        app.busyShown = true
        renderBuild()
      }, BUSY_DELAY_MS)
    }
  } else {
    clearTimeout(app.busyTimer)
    app.busyTimer = 0
    app.busyShown = false
  }
  renderBuild()
}

function notice(text, title = '', ms = 0) {
  app.notice = text ? { text, title } : null
  if (title) console.warn(title)
  renderBuild()
  if (text && ms) {
    const shown = app.notice
    setTimeout(() => {
      if (app.notice === shown) notice(null)
    }, ms)
  }
}

const issuesOf = (severity) => (app.state?.result?.issues ?? []).filter((issue) => issue.severity === severity)

/** Status, progress/stale edge and empty state, all from the one build state. */
function renderBuild() {
  const state = app.state
  const result = state?.result
  const errors = issuesOf('error')
  const warnings = issuesOf('warning')
  const stale = state?.status === 'failed' && viewer.hasDocument
  const missing = errors.find((issue) => issue.code === 'typst-missing')
  let kind = 'idle'
  let text = ''
  if (app.notice) {
    kind = 'error'
    text = app.notice.text
  } else if (app.busyShown) {
    kind = 'compiling'
    text = 'Compiling…'
  } else if (missing) {
    kind = 'error'
    text = 'Typst not found'
  } else if (result && errors.length === 1) {
    kind = 'error'
    const [error] = errors
    text = error.line && targetsThisFile(error) ? `Error on line ${error.line}` : error.file ? `Error in ${baseName(error.file)}` : 'Error'
  } else if (result && errors.length > 1) {
    kind = 'error'
    text = plural(errors.length, 'error')
  } else if (result && warnings.length) {
    kind = 'warning'
    text = plural(warnings.length, 'warning')
  } else if (result) {
    kind = 'ok'
    text = formatMs(result.durationMs)
  }
  const status = els.status
  status.dataset.state = kind
  status.textContent = text
  status.title = app.notice
    ? app.notice.title || app.notice.text
    : [
        result && `Built in ${formatMs(result.durationMs)}`,
        stale && 'Showing the last good build',
        state && `Main file: ${slashes(state.root)}`,
        (errors.length || warnings.length) && 'Click to show problems'
      ]
        .filter(Boolean)
        .join('\n')
  const clickable = Boolean(result?.issues.length)
  status.classList.toggle('has-problems', clickable)
  status.tabIndex = clickable ? 0 : -1
  status.ariaExpanded = String(clickable && app.problemsOpen)

  els.buildEdge.dataset.state = app.busyShown ? 'progress' : stale ? 'stale' : ''
  const emptyAction = Boolean(missing) && !viewer.hasDocument
  els.recompile.hidden = state?.status !== 'failed' || app.busyShown || emptyAction
  els.emptyRecompile.hidden = !emptyAction || app.busyShown
  els.zoomGroup.hidden = !viewer.hasDocument
  renderEmpty(missing)
}

function renderEmpty(missing) {
  const empty = els.empty
  const choices = empty.querySelector('.empty-choices')
  let title = ''
  let text = ''
  if (missing && !viewer.hasDocument) {
    title = 'Typst not found'
    text = 'Install Typst, or set “Typst executable path” in the plugin settings, then recompile.'
  } else if (app.candidates) {
    title = app.candidates.length ? 'Choose the file this view shows' : 'File not found'
    text = app.candidates.length ? '' : 'No .typ file in your workspaces has this text. Save the file, then reopen this view.'
  } else if (!viewer.hasDocument && app.state?.result && !app.state.rev && !app.busyShown) {
    title = 'No PDF yet'
    text = 'Fix the errors to see the document.'
  }
  empty.hidden = !title || viewer.hasDocument
  empty.querySelector('.empty-title').textContent = title
  empty.querySelector('.empty-text').textContent = text
  empty.querySelector('.empty-text').hidden = !text
  const command = empty.querySelector('.empty-command')
  command.textContent = missing?.install ?? ''
  command.hidden = !missing?.install || viewer.hasDocument
  if (!app.candidates) choices.textContent = ''
}

function applyState(state) {
  if (!state) return
  if (state.jump) jumpToLine(state.jump.line)
  if (app.notice && state.version !== app.state?.version) app.notice = null
  app.state = state
  app.since = state.version
  if (state.result && state.status !== 'compiling') renderProblems(state.result)
  if (state.status !== 'compiling' && app.projectKey !== state.version) {
    app.projectKey = state.version
    void refreshProject()
  }
  if (state.rev && state.rev !== app.shownRev && state.rev !== app.loadingRev) void loadPdf(state.rev, state.chunks, state.pdfSize)
  syncBusy()
}

// ------------------------------------------------------------------ problems

function targetsThisFile(issue) {
  if (!app.relToRoot) return false
  if (!issue.file) return app.relToRoot === app.state?.name
  const file = slashes(issue.file).replace(/^\.\//, '')
  return sameFile(file, app.relToRoot) || sameFile(file, app.file)
}

const isProjectFile = (file) => !/^(?:[A-Za-z]:)?\//.test(slashes(file))

function renderProblems(result) {
  const issues = result.issues
  // The empty state already explains a missing typst; other errors without a PDF open the list.
  const explained = issues.some((issue) => issue.code === 'typst-missing')
  if (!app.userToggledProblems) app.problemsOpen = !explained && issues.some((issue) => issue.severity === 'error') && !viewer.hasDocument
  if (issues.length === 0) app.problemsOpen = false
  els.problems.textContent = ''
  if (app.state?.status === 'failed' && viewer.hasDocument) {
    const header = document.createElement('div')
    header.className = 'problems-header'
    header.textContent = 'Showing the last good build'
    els.problems.append(header)
  }
  for (const issue of issues) {
    const here = issue.line && targetsThisFile(issue) && app.editor
    const elsewhere = !here && issue.line && issue.file && isProjectFile(issue.file)
    const row = document.createElement(here || elsewhere ? 'button' : 'div')
    row.className = 'problem'
    row.dataset.severity = issue.severity
    const add = (className, text) => {
      const part = document.createElement('span')
      part.className = className
      part.textContent = text
      row.append(part)
    }
    add('problem-dot', '')
    add('problem-message', issue.message)
    for (const hint of issue.hints ?? []) add('problem-hint', `Hint: ${hint}`)
    const where = [issue.file && baseName(issue.file), issue.line].filter(Boolean).join(':')
    if (where) add('problem-location', where)
    if (here) row.addEventListener('click', () => app.editor.goToLine(issue.line, issue.column ?? 1))
    if (elsewhere) row.addEventListener('click', () => void openSource(issue.file, issue.line))
    if (row.tagName === 'BUTTON') row.type = 'button'
    els.problems.append(row)
  }
  if (result.logTail) {
    const log = document.createElement('details')
    log.className = 'problems-log'
    const summary = document.createElement('summary')
    summary.textContent = 'Show compiler output'
    const output = document.createElement('pre')
    output.textContent = result.logTail
    log.append(summary, output)
    els.problems.append(log)
  }
  els.problems.hidden = !app.problemsOpen
  app.editor?.showDiagnostics(issues.filter((issue) => issue.line && targetsThisFile(issue)))
}

els.status.addEventListener('click', () => {
  if (!app.state?.result?.issues.length) return
  app.userToggledProblems = true
  renderProblems(app.state.result)
  app.problemsOpen = !app.problemsOpen
  els.problems.hidden = !app.problemsOpen
  renderBuild()
})

// ------------------------------------------------------------------ session with the worker

async function attach(choice) {
  if (app.attaching) return app.attaching
  app.attaching = (async () => {
    const input = await withText({ ...choice }, app.doc.value)
    const answer = await request('typst.attach', input, 120000)
    if (!answer.sessionId) {
      showChoices(answer.candidates)
      return false
    }
    app.candidates = null
    app.sessionId = answer.sessionId
    app.file = answer.file
    app.relToRoot = answer.relToRoot
    app.main = answer.main
    applyState(answer.state)
    renderMain()
    if (answer.jump) jumpToLine(answer.jump.line)
    return true
  })()
  try {
    return await app.attaching
  } catch (error) {
    notice('Could not start', error.message)
    return false
  } finally {
    app.attaching = null
  }
}

function showChoices(candidates) {
  app.candidates = candidates
  renderBuild()
  const list = els.empty.querySelector('.empty-choices')
  list.textContent = ''
  for (const candidate of candidates) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'empty-choice'
    button.textContent = candidate.label
    button.title = candidate.path
    button.addEventListener('click', async () => {
      if (await attach({ path: candidate.path, workspaceId: candidate.workspaceId })) void poll()
    })
    list.append(button)
  }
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
      if (app.notice?.text === 'Disconnected') app.notice = null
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
        notice('Disconnected', `Lost contact with the Typst worker: ${error.message}`)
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
    notice('Could not recompile', error.message, 5000)
  }
}

// ------------------------------------------------------------------ main file

/** Relative path from this file's folder to `file`, for labels. */
function fromHere(file) {
  const here = slashes(app.file).split('/').slice(0, -1)
  const there = slashes(file).split('/')
  let common = 0
  while (common < here.length && common < there.length - 1 && here[common].toLowerCase() === there[common].toLowerCase()) common += 1
  return [...here.slice(common).map(() => '..'), ...there.slice(common)].join('/')
}

/** The main-file switcher: only when this file is, or could be, part of another document. */
function renderMain() {
  const main = app.main
  const root = app.state?.root
  const standalone = root && sameFile(root, app.file)
  els.mainToggle.hidden = !main || (standalone && main.mains.length === 0 && main.via !== 'pinned')
  const menu = els.mainMenu
  menu.textContent = ''
  if (els.mainToggle.hidden) return
  els.mainName.textContent = baseName(root)
  els.mainToggle.title = `Compiling ${fromHere(root)}`
  if (main.via === 'comment') {
    const note = document.createElement('div')
    note.className = 'menu-note'
    note.textContent = 'Set by a typst-root comment in this file'
    menu.append(note)
    return
  }
  const pinned = main.via === 'pinned'
  const add = (label, hint, choice, checked) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'menu-item'
    button.setAttribute('role', 'menuitemradio')
    button.ariaChecked = String(checked)
    const name = document.createElement('span')
    name.className = 'menu-label'
    name.textContent = label
    button.append(name)
    if (hint) {
      const where = document.createElement('span')
      where.className = 'menu-hint'
      where.textContent = hint
      button.append(where)
    }
    button.addEventListener('click', () => {
      menu.hidePopover()
      void switchMain(choice)
    })
    menu.append(button)
  }
  add('Automatic', main.mains[0] ? fromHere(main.mains[0]) : 'this file', 'auto', !pinned)
  for (const file of main.mains) add(baseName(file), fromHere(file), file, pinned && sameFile(file, root))
  add('This file alone', '', app.file, pinned && sameFile(app.file, root))
}

async function switchMain(choice) {
  const old = app.sessionId
  app.sessionId = null
  await request('typst.detach', { sessionId: old }).catch(() => undefined)
  if (await attach({ path: app.file, main: choice })) void poll()
}

// ------------------------------------------------------------------ project: outline, completions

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
  if (els.outline.matches(':popover-open')) void renderOutline()
}

function relToRoot(file) {
  const rootDir = slashes(app.state?.root ?? '').replace(/\/[^/]*$/, '')
  const normalized = slashes(file)
  return rootDir && normalized.toLowerCase().startsWith(`${rootDir.toLowerCase()}/`) ? normalized.slice(rootDir.length + 1) : normalized
}

async function renderOutline() {
  const list = els.outline
  list.textContent = ''
  const items = app.project?.outline ?? []
  if (items.length === 0) {
    const note = document.createElement('div')
    note.className = 'menu-note'
    note.textContent = app.project ? 'No headings yet' : 'Reading the document…'
    list.append(note)
    return
  }
  const top = Math.min(...items.map((item) => item.level))
  const seen = new Map()
  const rows = []
  for (const item of items) {
    const key = item.title.replace(/\s+/g, ' ').trim().toLowerCase()
    const occurrence = seen.get(key) ?? 0
    seen.set(key, occurrence + 1)
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'menu-item outline-item'
    button.setAttribute('role', 'menuitem')
    button.style.setProperty('--level', String(item.level - top))
    const label = document.createElement('span')
    label.className = 'menu-label'
    label.textContent = item.title
    const page = document.createElement('span')
    page.className = 'menu-hint'
    button.append(label, page)
    rows.push({ button, page, item, occurrence })
    const rel = relToRoot(item.file)
    const here = sameFile(rel, app.relToRoot ?? '')
    button.addEventListener('click', () => {
      els.outline.hidePopover()
      if (app.editor && here) app.editor.goToLine(item.line)
      else if (app.editor) void openSource(rel, item.line)
      void viewer.goToHeading(item.title, occurrence)
    })
    list.append(button)
  }
  // Pages come from the PDF's own outline. The current section is the first heading on the
  // current page, or else the last one before it.
  const current = viewer.currentPage
  let active = null
  for (const row of rows) {
    const index = await viewer.headingPage(row.item.title, row.occurrence)
    if (index === null) continue
    row.page.textContent = `p. ${index + 1}`
    if (index < current || (index === current && active?.index !== current)) active = { ...row, index }
  }
  active?.button.classList.add('is-current')
}

function toggleOutline() {
  if (els.outline.matches(':popover-open')) return els.outline.hidePopover()
  els.moreMenu.hidePopover()
  void renderOutline()
  els.outline.showPopover()
}

// ------------------------------------------------------------------ menus

for (const [menu, invoker] of [[els.moreMenu, els.more], [els.outline, els.more], [els.mainMenu, els.mainToggle]]) {
  menu.addEventListener('toggle', (event) => {
    invoker.classList.toggle('is-active', event.newState === 'open')
    if (event.newState === 'open') {
      menu.querySelector('.menu-item:not([aria-disabled="true"])')?.focus()
    } else if (menu.contains(document.activeElement) || document.activeElement === document.body) {
      invoker.focus()
    }
  })
  menu.addEventListener('keydown', (event) => {
    const items = [...menu.querySelectorAll('.menu-item')].filter((item) => item.offsetParent && item.ariaDisabled !== 'true')
    const at = items.indexOf(document.activeElement)
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[event.key]
    if (next === undefined || items.length === 0) return
    event.preventDefault()
    items[(next + items.length) % items.length].focus()
  })
}

const actions = {
  find: () => openFind(),
  outline: () => toggleOutline(),
  recompile: () => void recompile(),
  save: () => void savePdf()
}
els.moreMenu.addEventListener('click', (event) => {
  const item = event.target.closest('[data-action]')
  if (!item || item.ariaDisabled === 'true') return
  if (item.dataset.action !== 'outline') els.moreMenu.hidePopover()
  actions[item.dataset.action]()
})
menuItem('save').ariaDisabled = 'true'
if (!orca.files?.saveAs) menuItem('save').hidden = true

async function savePdf() {
  if (!app.bytes || !orca.files?.saveAs) return
  const name = (app.state?.name ?? 'document.typ').replace(/\.[^.]+$/, '.pdf')
  try {
    await orca.files.saveAs({ suggestedName: name, mimeType: 'application/pdf', data: app.bytes.slice().buffer })
  } catch (error) {
    notice('Could not save the PDF', error.message, 5000)
  }
}

// ------------------------------------------------------------------ navigation

const jumpToLine = (line) => app.editor?.flashLine(line)

async function openSource(file, line) {
  let problem = null
  try {
    const answer = await request('typst.open', { sessionId: app.sessionId, file, line })
    if (answer.reason === 'outside') problem = `${file} is outside this workspace.`
    else if (['unsupported', 'permission_denied', 'capability_denied'].includes(answer.reason)) {
      problem = `To open ${file} from here, allow the plugin to open files in Settings → Plugins.`
    } else if (!answer.opened) problem = answer.message ?? `Could not open ${file}.`
  } catch (error) {
    problem = error.message
  }
  if (problem) notice(`Could not open ${baseName(file)}`, problem, 5000)
}

// ------------------------------------------------------------------ PDF transfer

function decodeInto(text, into, offset) {
  const binary = atob(text)
  for (let i = 0; i < binary.length; i += 1) into[offset + i] = binary.charCodeAt(i)
  return binary.length
}

async function loadPdf(rev, chunks, size) {
  app.loadingRev = rev
  syncBusy()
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
  } catch (error) {
    if (error.code !== 'conflict') notice('Could not show the PDF', error.message)
  } finally {
    if (app.loadingRev === rev) app.loadingRev = 0
    syncBusy()
  }
}

// ------------------------------------------------------------------ find in PDF

function showFindResult({ query, count, index, capped }) {
  if (!query.trim()) els.findCount.textContent = ''
  else if (!count) els.findCount.textContent = 'No matches'
  else els.findCount.textContent = `${index + 1} of ${count.toLocaleString()}${capped ? '+' : ''}`
  els.findInput.classList.toggle('no-match', Boolean(query.trim()) && !count)
  els.findPrev.disabled = els.findNext.disabled = count < 2
}

function openFind() {
  els.findBar.hidden = false
  const selection = window.getSelection()
  const selected = selection?.toString().trim()
  if (selected && selected.length < 200 && els.viewer.contains(selection.anchorNode)) els.findInput.value = selected
  els.findInput.focus()
  els.findInput.select()
  if (els.findInput.value) void viewer.find(els.findInput.value)
}

function closeFind() {
  els.findBar.hidden = true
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
els.findPrev.addEventListener('click', () => viewer.findPrevious())
els.findNext.addEventListener('click', () => viewer.findNext())
els.findClose.addEventListener('click', closeFind)

// ------------------------------------------------------------------ controls

els.recompile.addEventListener('click', () => void recompile())
els.emptyRecompile.addEventListener('click', () => void recompile())
els.zoomIn.addEventListener('click', () => viewer.stepZoom(1))
els.zoomOut.addEventListener('click', () => viewer.stepZoom(-1))
els.zoomLabel.addEventListener('click', () => viewer.setZoom('fit'))

window.addEventListener(
  'keydown',
  (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return
    const key = event.key.toLowerCase()
    const inEditor = app.editor?.hasFocus()
    const handle = (run) => {
      event.preventDefault()
      event.stopPropagation()
      run()
    }
    if (key === 'enter') handle(() => void recompile())
    else if (key === 'o' && event.shiftKey) handle(toggleOutline)
    else if (inEditor || event.shiftKey) return
    else if (key === 'f') handle(openFind)
    else if (key === '=' || key === '+') handle(() => viewer.stepZoom(1))
    else if (key === '-') handle(() => viewer.stepZoom(-1))
    else if (key === '0') handle(() => viewer.setZoom('fit'))
  },
  true
)

function setupDivider() {
  const rootEl = $('app')
  let saved = 46
  try {
    saved = Number(localStorage.getItem('split')) || 46
  } catch {
    // Storage unavailable: use the default split.
  }
  const current = () => parseFloat(rootEl.style.getPropertyValue('--split')) || 46
  const apply = (percent) => rootEl.style.setProperty('--split', `${Math.min(80, Math.max(20, percent))}%`)
  const store = () => {
    try {
      localStorage.setItem('split', String(current()))
    } catch {
      // Storage unavailable.
    }
  }
  apply(saved)
  let dragging = false
  els.divider.addEventListener('pointerdown', (event) => {
    dragging = true
    els.divider.classList.add('dragging')
    els.divider.setPointerCapture(event.pointerId)
  })
  els.divider.addEventListener('pointermove', (event) => {
    if (dragging) apply((event.clientX / window.innerWidth) * 100)
  })
  const stop = () => {
    if (!dragging) return
    dragging = false
    els.divider.classList.remove('dragging')
    store()
  }
  els.divider.addEventListener('pointerup', stop)
  els.divider.addEventListener('pointercancel', stop)
  els.divider.addEventListener('dblclick', () => {
    apply(50)
    store()
  })
  els.divider.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft') apply(current() - 2)
    else if (event.key === 'ArrowRight') apply(current() + 2)
    else return
    store()
  })
}

// ------------------------------------------------------------------ start

async function start() {
  syncBusy()
  if (MODE === 'split') {
    setupDivider()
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
  if (await attach()) void poll()
}

window.addEventListener('pagehide', () => {
  app.closed = true
  if (app.sessionId) void request('typst.detach', { sessionId: app.sessionId }).catch(() => undefined)
})

start().catch((error) => notice('Could not start', error.message))
