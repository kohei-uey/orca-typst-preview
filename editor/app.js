// Controller for the PDF and Editor | PDF custom editor frames.
import { renderLayout } from './layout.js'
import { createViewer } from './viewer.js'

const MODE = document.body.dataset.mode
renderLayout(document.getElementById('app'), MODE)

const els = new Proxy({}, { get: (_, id) => document.getElementById(id) })
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props)
  if (kids.length) node.append(...kids)
  return node
}
const menuItem = (action) => els.moreMenu.querySelector(`[data-action="${action}"]`)
const request = (name, input = {}, timeoutMs = 30000) => orca.plugin.request(name, input, { timeoutMs })
const utf8 = new TextEncoder()
const jsonBytes = (text) => utf8.encode(JSON.stringify(text)).length

// Orca refuses editor requests over 64 KiB, so larger texts upload in parts first.
async function withText(input, text) {
  if (jsonBytes(text) <= 48 * 1024) return { ...input, text }
  const parts = []
  for (let start = 0; start < text.length;) {
    let end = Math.min(text.length, start + 16384)
    if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) {
      end -= 1
    }
    while (end - start > 1 && jsonBytes(text.slice(start, end)) > 48 * 1024) {
      end = start + Math.floor((end - start) / 2)
    }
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
    if (app.sessionId) {
      await request('typst.update', await withText({ sessionId: app.sessionId }, app.doc.value))
    }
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
  onFind: showFindResult
})

const app = {
  doc: null, editor: null, sessionId: null, attaching: null, file: null, relToRoot: null,
  main: null, polling: false, closed: false, state: null, since: 0, shownRev: 0, loadingRev: 0,
  bytes: null, project: null, projectKey: null, candidates: null, notice: null,
  problemsOpen: false, userToggledProblems: false, busyShown: false, busyTimer: 0
}

const slashes = (f) => String(f).replace(/\\/g, '/')
const baseName = (f) => slashes(f).replace(/^.*\//, '')
const sameFile = (a, b) => slashes(a).toLowerCase() === slashes(b).toLowerCase()
const formatMs = (ms) => (ms < 100 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`)
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`
const isBusy = () =>
  !app.state || app.state.status === 'compiling' || (app.state.status === 'idle' && !app.state.result)
  || app.loadingRev !== 0

// Show "Compiling…" only after 300ms so fast builds stay calm.
function syncBusy() {
  if (isBusy()) {
    if (!app.busyShown && !app.busyTimer) {
      app.busyTimer = setTimeout(() => {
        app.busyTimer = 0
        app.busyShown = true
        renderBuild()
      }, 300)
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
    setTimeout(() => { if (app.notice === shown) notice(null) }, ms)
  }
}

function renderBuild() {
  const state = app.state
  const result = state?.result
  const issues = result?.issues ?? []
  const errors = issues.filter((i) => i.severity === 'error')
  const warnings = issues.filter((i) => i.severity === 'warning')
  const stale = state?.status === 'failed' && viewer.hasDocument
  const missing = errors.find((i) => i.code === 'typst-missing')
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
    const [e] = errors
    text = e.line && targetsThisFile(e)
      ? `Error on line ${e.line}`
      : e.file ? `Error in ${baseName(e.file)}` : 'Error'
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
    ? (app.notice.title || app.notice.text)
    : [
        result && `Built in ${formatMs(result.durationMs)}`,
        stale && 'Showing the last good build',
        state && `Main file: ${slashes(state.root)}`,
        issues.length && 'Click to show problems'
      ].filter(Boolean).join('\n')
  const clickable = Boolean(issues.length)
  status.classList.toggle('has-problems', clickable)
  status.tabIndex = clickable ? 0 : -1
  status.ariaExpanded = String(clickable && app.problemsOpen)

  els.buildEdge.dataset.state = app.busyShown ? 'progress' : stale ? 'stale' : ''
  const emptyAction = Boolean(missing) && !viewer.hasDocument
  els.recompile.hidden = state?.status !== 'failed' || app.busyShown || emptyAction
  els.emptyRecompile.hidden = !emptyAction || app.busyShown
  els.zoomGroup.hidden = !viewer.hasDocument

  const empty = els.empty
  let title = ''
  let msg = ''
  if (missing && !viewer.hasDocument) {
    title = 'Typst not found'
    msg = 'Install Typst, or set “Typst executable path” in the plugin settings, then recompile.'
  } else if (app.candidates) {
    title = app.candidates.length ? 'Choose the file this view shows' : 'File not found'
    msg = app.candidates.length
      ? ''
      : 'No .typ file in your workspaces has this text. Save the file, then reopen this view.'
  } else if (!viewer.hasDocument && result && !state.rev && !app.busyShown) {
    title = 'No PDF yet'
    msg = 'Fix the errors to see the document.'
  }
  empty.hidden = !title || viewer.hasDocument
  empty.querySelector('.empty-title').textContent = title
  const msgEl = empty.querySelector('.empty-text')
  msgEl.textContent = msg
  msgEl.hidden = !msg
  const cmdEl = empty.querySelector('.empty-command')
  cmdEl.textContent = missing?.install ?? ''
  cmdEl.hidden = !missing?.install || viewer.hasDocument
  if (!app.candidates) empty.querySelector('.empty-choices').textContent = ''
}

function applyState(state) {
  if (!state) return
  if (state.jump) app.editor?.flashLine(state.jump.line)
  if (app.notice && state.version !== app.state?.version) app.notice = null
  app.state = state
  app.since = state.version
  if (state.result && state.status !== 'compiling') renderProblems(state.result)
  if (state.status !== 'compiling' && app.projectKey !== state.version) {
    app.projectKey = state.version
    void refreshProject()
  }
  if (state.rev && state.rev !== app.shownRev && state.rev !== app.loadingRev) {
    void loadPdf(state.rev, state.chunks, state.pdfSize)
  }
  syncBusy()
}

function targetsThisFile(issue) {
  if (!app.relToRoot) return false
  if (!issue.file) return app.relToRoot === app.state?.name
  const file = slashes(issue.file).replace(/^\.\//, '')
  return sameFile(file, app.relToRoot) || sameFile(file, app.file)
}

function renderProblems(result) {
  const issues = result.issues
  const explained = issues.some((i) => i.code === 'typst-missing')
  if (!app.userToggledProblems) {
    app.problemsOpen = !explained && issues.some((i) => i.severity === 'error') && !viewer.hasDocument
  }
  if (issues.length === 0) app.problemsOpen = false
  els.problems.textContent = ''
  if (app.state?.status === 'failed' && viewer.hasDocument) {
    els.problems.append(el('div', { className: 'problems-header', textContent: 'Showing the last good build' }))
  }
  for (const issue of issues) {
    const here = issue.line && targetsThisFile(issue) && app.editor
    const elsewhere = !here && issue.line && issue.file && !/^(?:[A-Za-z]:)?\//.test(slashes(issue.file))
    const row = el(here || elsewhere ? 'button' : 'div', { className: 'problem' })
    row.dataset.severity = issue.severity
    if (row.tagName === 'BUTTON') row.type = 'button'
    const add = (className, textContent) => row.append(el('span', { className, textContent }))
    add('problem-dot', '')
    add('problem-message', issue.message)
    for (const h of issue.hints ?? []) add('problem-hint', `Hint: ${h}`)
    const where = [issue.file && baseName(issue.file), issue.line].filter(Boolean).join(':')
    if (where) add('problem-location', where)
    if (here) row.addEventListener('click', () => app.editor.goToLine(issue.line, issue.column ?? 1))
    if (elsewhere) row.addEventListener('click', () => void openSource(issue.file, issue.line))
    els.problems.append(row)
  }
  if (result.logTail) {
    els.problems.append(
      el(
        'details',
        { className: 'problems-log' },
        el('summary', { textContent: 'Show compiler output' }),
        el('pre', { textContent: result.logTail })
      )
    )
  }
  els.problems.hidden = !app.problemsOpen
  app.editor?.showDiagnostics(issues.filter((i) => i.line && targetsThisFile(i)))
}

els.status.addEventListener('click', () => {
  if (!app.state?.result?.issues.length) return
  app.userToggledProblems = true
  renderProblems(app.state.result)
  app.problemsOpen = !app.problemsOpen
  els.problems.hidden = !app.problemsOpen
  renderBuild()
})

async function attach(choice) {
  if (app.attaching) return app.attaching
  app.attaching = (async () => {
    const answer = await request('typst.attach', await withText({ ...choice }, app.doc.value), 120000)
    if (!answer.sessionId) {
      app.candidates = answer.candidates
      renderBuild()
      const list = els.empty.querySelector('.empty-choices')
      list.textContent = ''
      for (const c of answer.candidates) {
        const btn = el('button', {
          type: 'button', className: 'empty-choice', textContent: c.label, title: c.path
        })
        btn.addEventListener('click', async () => {
          if (await attach({ path: c.path, workspaceId: c.workspaceId })) void poll()
        })
        list.append(btn)
      }
      return false
    }
    app.candidates = null
    app.sessionId = answer.sessionId
    app.file = answer.file
    app.relToRoot = answer.relToRoot
    app.main = answer.main
    applyState(answer.state)
    renderMain()
    if (answer.jump) app.editor?.flashLine(answer.jump.line)
    return true
  })()
  try {
    return await app.attaching
  } catch (e) {
    notice('Could not start', e.message)
    return false
  } finally {
    app.attaching = null
  }
}

async function poll() {
  if (app.polling) return
  app.polling = true
  try {
    while (!app.closed && app.sessionId) {
      const sid = app.sessionId
      try {
        const state = await request('typst.wait', { sessionId: sid, since: app.since }, 60000)
        if (app.notice?.text === 'Disconnected') app.notice = null
        if (sid === app.sessionId) applyState(state)
      } catch (e) {
        if (app.closed) return
        if (sid !== app.sessionId) continue
        if (String(e.message).includes('session_lost')) {
          app.sessionId = null
          if (await attach()) continue
          return
        }
        if (e.code !== 'timeout') {
          notice('Disconnected', `Lost contact with the Typst worker: ${e.message}`)
          await new Promise((r) => setTimeout(r, 2000))
        }
      }
    }
  } finally {
    app.polling = false
  }
}

let updateTimer = 0
let projectTimer = 0
function textChanged() {
  clearTimeout(updateTimer)
  updateTimer = setTimeout(async () => {
    if (!app.sessionId) return
    try {
      await sendText()
      clearTimeout(projectTimer)
      projectTimer = setTimeout(() => void refreshProject(), 1000)
    } catch (e) {
      if (String(e.message).includes('session_lost')) {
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
  } catch (e) {
    notice('Could not recompile', e.message, 5000)
  }
}

function fromHere(file) {
  const here = slashes(app.file).split('/').slice(0, -1)
  const there = slashes(file).split('/')
  let c = 0
  while (c < here.length && c < there.length - 1 && here[c].toLowerCase() === there[c].toLowerCase()) {
    c += 1
  }
  return [...here.slice(c).map(() => '..'), ...there.slice(c)].join('/')
}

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
    menu.append(el('div', { className: 'menu-note', textContent: 'Set by a typst-root comment in this file' }))
    return
  }
  const pinned = main.via === 'pinned'
  const add = (label, hint, choice, checked) => {
    const btn = el(
      'button',
      { type: 'button', className: 'menu-item', ariaChecked: String(checked) },
      el('span', { className: 'menu-label', textContent: label }),
      ...(hint ? [el('span', { className: 'menu-hint', textContent: hint })] : [])
    )
    btn.setAttribute('role', 'menuitemradio')
    btn.addEventListener('click', async () => {
      menu.hidePopover()
      const old = app.sessionId
      app.sessionId = null
      await request('typst.detach', { sessionId: old }).catch(() => {})
      if (await attach({ path: app.file, main: choice })) void poll()
    })
    menu.append(btn)
  }
  add('Automatic', main.mains[0] ? fromHere(main.mains[0]) : 'this file', 'auto', !pinned)
  for (const f of main.mains) add(baseName(f), fromHere(f), f, pinned && sameFile(f, root))
  add('This file alone', '', app.file, pinned && sameFile(app.file, root))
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
  const norm = slashes(file)
  return rootDir && norm.toLowerCase().startsWith(`${rootDir.toLowerCase()}/`)
    ? norm.slice(rootDir.length + 1)
    : norm
}

async function renderOutline() {
  const list = els.outline
  list.textContent = ''
  const items = app.project?.outline ?? []
  if (!items.length) {
    list.append(el('div', {
      className: 'menu-note',
      textContent: app.project ? 'No headings yet' : 'Reading the document…'
    }))
    return
  }
  const top = Math.min(...items.map((i) => i.level))
  const seen = new Map()
  const rows = []
  for (const item of items) {
    const key = item.title.replace(/\s+/g, ' ').trim().toLowerCase()
    const occ = seen.get(key) ?? 0
    seen.set(key, occ + 1)
    const page = el('span', { className: 'menu-hint' })
    const btn = el(
      'button',
      { type: 'button', className: 'menu-item outline-item' },
      el('span', { className: 'menu-label', textContent: item.title }),
      page
    )
    btn.setAttribute('role', 'menuitem')
    btn.style.setProperty('--level', String(item.level - top))
    rows.push({ btn, page, item, occ })
    const rel = relToRoot(item.file)
    const here = sameFile(rel, app.relToRoot ?? '')
    btn.addEventListener('click', () => {
      els.outline.hidePopover()
      if (app.editor && here) app.editor.goToLine(item.line)
      else if (app.editor) void openSource(rel, item.line)
      void viewer.goToHeading(item.title, occ)
    })
    list.append(btn)
  }
  const current = viewer.currentPage
  let active = null
  for (const row of rows) {
    const index = await viewer.headingPage(row.item.title, row.occ)
    if (index === null) continue
    row.page.textContent = `p. ${index + 1}`
    if (index < current || (index === current && active?.index !== current)) active = { ...row, index }
  }
  active?.btn.classList.add('is-current')
}

function toggleOutline() {
  if (els.outline.matches(':popover-open')) return els.outline.hidePopover()
  els.moreMenu.hidePopover()
  void renderOutline()
  els.outline.showPopover()
}

for (const [menu, invoker] of [
  [els.moreMenu, els.more], [els.outline, els.more], [els.mainMenu, els.mainToggle]
]) {
  menu.addEventListener('toggle', (e) => {
    invoker.classList.toggle('is-active', e.newState === 'open')
    if (e.newState === 'open') menu.querySelector('.menu-item:not([aria-disabled="true"])')?.focus()
    else if (menu.contains(document.activeElement) || document.activeElement === document.body) invoker.focus()
  })
  menu.addEventListener('keydown', (e) => {
    const items = [...menu.querySelectorAll('.menu-item')]
      .filter((i) => i.offsetParent && i.ariaDisabled !== 'true')
    const at = items.indexOf(document.activeElement)
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[e.key]
    if (next === undefined || !items.length) return
    e.preventDefault()
    items[(next + items.length) % items.length].focus()
  })
}

const actions = { find: openFind, outline: toggleOutline, recompile: () => void recompile(), save: savePdf }
els.moreMenu.addEventListener('click', (e) => {
  const item = e.target.closest('[data-action]')
  if (!item || item.ariaDisabled === 'true') return
  if (item.dataset.action !== 'outline') els.moreMenu.hidePopover()
  actions[item.dataset.action]()
})
menuItem('save').ariaDisabled = 'true'
if (!orca.files?.saveAs) menuItem('save').hidden = true

async function savePdf() {
  if (!app.bytes || !orca.files?.saveAs) return
  const suggestedName = (app.state?.name ?? 'document.typ').replace(/\.[^.]+$/, '.pdf')
  try {
    await orca.files.saveAs({ suggestedName, mimeType: 'application/pdf', data: app.bytes.slice().buffer })
  } catch (e) {
    notice('Could not save the PDF', e.message, 5000)
  }
}

async function openSource(file, line) {
  try {
    const a = await request('typst.open', { sessionId: app.sessionId, file, line })
    if (!a.opened) notice(`Could not open ${baseName(file)}`, a.message ?? a.reason ?? `Could not open ${file}.`, 5000)
  } catch (e) {
    notice(`Could not open ${baseName(file)}`, e.message, 5000)
  }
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
      const bin = atob(data)
      for (let i = 0; i < bin.length; i += 1) bytes[offset + i] = bin.charCodeAt(i)
      offset += bin.length
    }
    app.bytes = bytes.slice()
    await viewer.show(bytes)
    app.shownRev = rev
  } catch (e) {
    if (e.code !== 'conflict') notice('Could not show the PDF', e.message)
  } finally {
    if (app.loadingRev === rev) app.loadingRev = 0
    syncBusy()
  }
}

function showFindResult({ query, count, index, capped }) {
  els.findCount.textContent = !query.trim()
    ? ''
    : !count ? 'No matches' : `${index + 1} of ${count.toLocaleString()}${capped ? '+' : ''}`
  els.findInput.classList.toggle('no-match', Boolean(query.trim()) && !count)
  els.findPrev.disabled = els.findNext.disabled = count < 2
}

function openFind() {
  els.findBar.hidden = false
  const sel = window.getSelection()
  const text = sel?.toString().trim()
  if (text && text.length < 200 && els.viewer.contains(sel.anchorNode)) els.findInput.value = text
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
els.findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault()
    clearTimeout(findTimer)
    if (viewer.findQuery !== els.findInput.value) void viewer.find(els.findInput.value)
    else if (e.shiftKey) viewer.findPrevious()
    else viewer.findNext()
  } else if (e.key === 'Escape') {
    e.preventDefault()
    closeFind()
  }
})
els.findPrev.addEventListener('click', () => viewer.findPrevious())
els.findNext.addEventListener('click', () => viewer.findNext())
els.findClose.addEventListener('click', closeFind)
els.recompile.addEventListener('click', () => void recompile())
els.emptyRecompile.addEventListener('click', () => void recompile())
els.zoomIn.addEventListener('click', () => viewer.stepZoom(1))
els.zoomOut.addEventListener('click', () => viewer.stepZoom(-1))
els.zoomLabel.addEventListener('click', () => viewer.setZoom('fit'))

window.addEventListener(
  'keydown',
  (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return
    const key = e.key.toLowerCase()
    const run = (fn) => { e.preventDefault(); e.stopPropagation(); fn() }
    if (key === 'enter') run(() => void recompile())
    else if (key === 'o' && e.shiftKey) run(toggleOutline)
    else if (app.editor?.hasFocus() || e.shiftKey) return
    else if (key === 'f') run(openFind)
    else if (key === '=' || key === '+') run(() => viewer.stepZoom(1))
    else if (key === '-') run(() => viewer.stepZoom(-1))
    else if (key === '0') run(() => viewer.setZoom('fit'))
  },
  true
)

function setupDivider() {
  const rootEl = els.app
  const cur = () => parseFloat(rootEl.style.getPropertyValue('--split')) || 46
  const apply = (p) => rootEl.style.setProperty('--split', `${Math.min(80, Math.max(20, p))}%`)
  const store = () => { try { localStorage.setItem('split', String(cur())) } catch {} }
  try { apply(Number(localStorage.getItem('split')) || 46) } catch { apply(46) }
  let dragging = false
  els.divider.addEventListener('pointerdown', (e) => {
    dragging = true
    els.divider.classList.add('dragging')
    els.divider.setPointerCapture(e.pointerId)
  })
  els.divider.addEventListener('pointermove', (e) => {
    if (dragging) apply((e.clientX / window.innerWidth) * 100)
  })
  const stop = () => {
    if (!dragging) return
    dragging = false
    els.divider.classList.remove('dragging')
    store()
  }
  els.divider.addEventListener('pointerup', stop)
  els.divider.addEventListener('pointercancel', stop)
  els.divider.addEventListener('dblclick', () => { apply(50); store() })
  els.divider.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') apply(cur() - 2)
    else if (e.key === 'ArrowRight') apply(cur() + 2)
    else return
    store()
  })
}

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
      onChange: (text) => { app.doc.change(text); textChanged() }
    })
    app.doc.onReplace((text) => { app.editor.replace(text); textChanged() })
    requestAnimationFrame(() => app.editor.focus())
  } else {
    app.doc = await orca.document.session()
    app.doc.onReplace(() => textChanged())
  }
  if (await attach()) void poll()
}

window.addEventListener('pagehide', () => {
  app.closed = true
  if (app.sessionId) void request('typst.detach', { sessionId: app.sessionId }).catch(() => {})
})
start().catch((e) => notice('Could not start', e.message))
