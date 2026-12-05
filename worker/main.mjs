// Typst Preview worker: manages long-lived `typst watch` builds on saved files,
// sessions, chunked PDF streaming, and workspace file discovery.
import { createHash, randomUUID } from 'node:crypto'
import { watch } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { findMains, inside, pathKey, resolveRoot, samePath, scanTypst } from './discover.mjs'
import { scanProject } from './project.mjs'
import { detectTypst, installCommand, missingTypstMessage } from './tools.mjs'
import { startWatch } from './watch.mjs'

const CHUNK_BYTES = 600 * 1024
const CACHE_ROOT = path.join(
  process.platform === 'win32'
    ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    : process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Caches')
      : process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'),
  'orca-typst-preview'
)
const PINS_FILE = path.join(CACHE_ROOT, 'pins.json')
const hash = (text) => createHash('sha256').update(text).digest('hex')
const coded = (code, message) => Object.assign(new Error(message), { code })
const stops = new Set()

export async function deactivate() {
  const stopping = [...stops].map((stop) => stop())
  stops.clear()
  await Promise.all(stopping)
}

/** @param {import('orca/worker').OrcaWorkerApi} orca */
export default async function activate(orca) {
  const readTypstPath = async () => (await orca.settings.get())?.typstPath ?? ''
  let typstPath = await readTypstPath()
  let typst = await detectTypst(typstPath)
  orca.log(`node ${process.version}; typst ${typst.typst ?? 'not found'}`)

  const builds = new Map()
  const sessions = new Map()
  const texts = new Map()
  const pendingJumps = new Map()
  const indexCache = new Map()
  let pdfRev = 0
  const pins = JSON.parse(await readFile(PINS_FILE, 'utf8').catch(() => '{}'))

  orca.settings.onDidChange(async () => {
    const nextPath = await readTypstPath()
    if (nextPath === typstPath) return
    typstPath = nextPath
    typst = await detectTypst(typstPath)
    for (const build of builds.values()) {
      await stopWatch(build)
      build.watchFailed = false
      scheduleBuild(build, 0, 'settings changed')
    }
  })

  stops.add(() => {
    clearInterval(sweep)
    return Promise.all([...builds.values()].map(dropBuild))
  })

  async function workspaces() {
    const [list, context] = await Promise.all([
      orca.host.call('workspace.list', {}),
      orca.host.call('workspace.readContext', {}).catch(() => null)
    ])
    const local = list.workspaces.filter((w) => !w.hostId || w.hostId === 'local')
    const named = context ? local.filter((w) => w.name === context.displayName) : []
    const focused = named.find((w) => !context.branch || w.branch === context.branch) ?? named[0] ?? null
    return { focused, all: focused ? [focused, ...local.filter((w) => w !== focused)] : local }
  }

  async function typstFiles(workspace) {
    const cached = indexCache.get(workspace.path)
    if (cached && Date.now() - cached.at < 20_000) return cached.files
    const files = await scanTypst(workspace.path)
    indexCache.set(workspace.path, { at: Date.now(), files })
    return files
  }

  function similarity(a, b) {
    const left = new Set(a.split('\n'))
    const right = b.split('\n')
    let shared = 0
    for (const line of right) if (left.has(line)) shared += 1
    return shared / Math.max(left.size, right.length, 1)
  }

  // Orca custom editors receive document text without a path, so attach matches text against workspaces.
  async function locate(text) {
    const { focused, all } = await workspaces()
    const exact = []
    const scored = []
    for (const workspace of all) {
      for (const file of await typstFiles(workspace)) {
        const content = await readFile(file, 'utf8').catch(() => null)
        if (content === null) continue
        if (content === text) exact.push({ file, workspace })
        else if (exact.length === 0) scored.push({ file, workspace, score: similarity(text, content) })
      }
      if (exact.length > 0 && workspace === focused) break
    }
    const describe = ({ file, workspace }) => ({
      path: file,
      workspaceId: workspace.id,
      label: `${path.basename(workspace.path)}/${path.relative(workspace.path, file).split(path.sep).join('/')}`
    })
    if (exact.length === 1) return { match: exact[0] }
    if (exact.length > 1) {
      const inFocus = exact.filter((e) => e.workspace === focused)
      return inFocus.length === 1 ? { match: inFocus[0] } : { candidates: exact.map(describe) }
    }
    scored.sort((a, b) => b.score - a.score)
    const [best, second] = scored
    if (best && best.score >= 0.6 && (!second || best.score - second.score >= 0.15)) return { match: best }
    return { candidates: scored.filter((e) => e.score > 0.05).slice(0, 12).map(describe) }
  }

  async function workspaceFor(file, workspaceId) {
    const { all } = await workspaces()
    return all.find((w) => w.id === workspaceId) ?? all.find((w) => inside(file, w.path)) ?? null
  }

  const snapshot = (build) => ({
    version: build.version,
    root: build.root,
    name: path.basename(build.root),
    status: build.status,
    rev: build.pdf?.rev ?? 0,
    pdfSize: build.pdf?.bytes.length ?? 0,
    chunks: build.pdf ? Math.ceil(build.pdf.bytes.length / CHUNK_BYTES) : 0,
    result: build.result && {
      ok: build.result.ok,
      produced: build.result.produced,
      durationMs: build.result.durationMs,
      issues: build.result.issues,
      logTail: build.result.logTail.slice(-8000)
    }
  })

  function changed(build) {
    build.version += 1
    for (const resolve of build.waiters.splice(0)) resolve()
  }

  function getBuild(root, workspace) {
    const key = pathKey(root)
    let build = builds.get(key)
    if (build) {
      clearTimeout(build.linger)
      return build
    }
    const rootDir = path.dirname(root)
    const cacheDir = path.join(CACHE_ROOT, hash(key).slice(0, 16))
    const projectDir = workspace && inside(root, workspace.path) ? workspace.path : rootDir
    build = {
      key, root, rootDir, projectDir, workspace, cacheDir,
      watchDir: path.join(cacheDir, 'watch'),
      status: 'idle', startedAt: 0, version: 1, pdf: null, result: null,
      watch: null, watchFailed: false,
      sessions: new Set(), waiters: [], trigger: 'watch'
    }
    build.watcher = watch(projectDir, { recursive: true }, (_, name) =>
      void diskChanged(build, name ? String(name) : '')
    )
    build.watcher.on('error', (error) => orca.log(`watch error: ${error.message}`))
    builds.set(key, build)
    return build
  }

  function dropBuild(build) {
    clearTimeout(build.debounce)
    clearTimeout(build.linger)
    const exited = stopWatch(build)
    build.watcher.close()
    builds.delete(build.key)
    changed(build)
    return exited
  }

  function scheduleBuild(build, delay, trigger) {
    clearTimeout(build.debounce)
    build.debounce = setTimeout(() => {
      build.trigger = trigger
      void ensureWatch(build)
    }, delay)
  }

  function stopWatch(build) {
    const exited = build.watch?.stop()
    build.watch = null
    return exited
  }

  const errorResult = (message, logTail = message, extra = {}) => ({
    ok: false,
    produced: false,
    aborted: false,
    pdfPath: null,
    issues: [{ severity: 'error', file: null, line: null, column: null, message, hints: [], ...extra }],
    logTail,
    durationMs: 0
  })

  async function finishBuild(build, result, trigger = build.trigger) {
    if (result.produced) {
      const bytes = await readFile(result.pdfPath).catch((e) => {
        const msg = `Could not read the PDF: ${e.message}`
        const issue = {
          severity: 'error', file: null, line: null, column: null, message: msg, hints: []
        }
        result = { ...result, ok: false, produced: false, issues: [...result.issues, issue] }
        return null
      })
      if (bytes) build.pdf = { rev: ++pdfRev, bytes }
    }
    if (!builds.has(build.key)) return
    build.result = result
    build.status = !result.ok ? 'failed' : result.issues.length > 0 ? 'warnings' : 'ok'
    orca.log(`${path.basename(build.root)}: ${build.status} in ${result.durationMs} ms (${trigger})`)
    changed(build)
  }

  async function ensureWatch(build) {
    if (!builds.has(build.key) || build.watch) return
    if (!typst.typst) {
      const message = missingTypstMessage(typst.configured)
      await finishBuild(
        build,
        errorResult(message, message, { code: 'typst-missing', install: installCommand() })
      )
      return
    }
    if (build.watchFailed) return
    const placeholder = (build.watch = { stop: async () => {} })
    const started = await startWatch({
      root: build.root,
      typstRoot: build.projectDir,
      typst: typst.typst,
      outDir: build.watchDir,
      onCompiling() { build.status = 'compiling'; build.startedAt = Date.now(); changed(build) },
      onResult(result) { void finishBuild(build, result, build.trigger); build.trigger = 'watch' },
      onExit(output) {
        if (build.watch === placeholder || build.watch === started) build.watch = null
        build.watchFailed = true
        orca.log(`typst watch stopped: ${output.slice(-500)}`)
        if (builds.has(build.key)) {
          const msg = output.slice(-2000) || 'typst watch stopped unexpectedly.'
          void finishBuild(build, errorResult(msg, output.slice(-16384)), 'typst watch stopped')
        }
      }
    }).catch((e) => {
      if (build.watch === placeholder) build.watch = null
      build.watchFailed = true
      orca.log(`typst watch did not start: ${e.message}`)
      if (builds.has(build.key)) {
        void finishBuild(
          build,
          errorResult(`typst watch did not start: ${e.message}`, String(e.stack ?? e)),
          'typst watch failed'
        )
      }
      return null
    })
    if (build.watch !== placeholder) started?.stop()
    else build.watch = started
  }

  function isSourceChange(build, name) {
    if (!name) return true
    if (/(^|[\\/])(\.git|node_modules)([\\/]|$)|(~|\.(tmp|swp|swo|bak))$|(^|[\\/])\.[#~]/i.test(name)) {
      return false
    }
    const full = path.resolve(build.projectDir, name)
    return !samePath(full, build.root.replace(/\.[^.\\/]+$/, '.pdf'))
  }

  async function diskChanged(build, name) {
    if (!builds.has(build.key) || !isSourceChange(build, name)) return
    const full = path.resolve(build.projectDir, name)
    const info = await stat(full).catch(() => null)
    // typst reading a file can bump atime on Windows; ignore events older than the active build.
    if (info && (info.isDirectory() || info.mtimeMs < build.startedAt)) return
    if (!info && name === path.basename(build.projectDir)) return
    if (build.watch) build.trigger = `changed on disk: ${name}`
  }

  function sessionOf(id) {
    const session = sessions.get(id)
    if (!session) throw coded('invalid_params', 'session_lost: the worker restarted.')
    session.lastSeen = Date.now()
    return session
  }

  function detach(session) {
    sessions.delete(session.id)
    const build = session.build
    build.sessions.delete(session.id)
    for (const resolve of build.waiters.splice(0)) resolve()
    if (build.sessions.size === 0) {
      clearTimeout(build.linger)
      build.linger = setTimeout(() => build.sessions.size === 0 && dropBuild(build), 60_000)
    }
  }

  const sweep = setInterval(() => {
    const now = Date.now()
    for (const s of sessions.values()) if (now - s.lastSeen > 90_000) detach(s)
    for (const [id, u] of texts) if (now - u.at > 60_000) texts.delete(id)
  }, 15_000).unref()

  function takeText({ text, textId }) {
    if (textId === undefined) return text
    const upload = texts.get(textId)
    texts.delete(textId)
    if (!upload || upload.parts.includes(null)) {
      throw coded('invalid_params', 'The document text did not arrive in full; try again.')
    }
    return upload.parts.join('')
  }

  async function mainFor(file, workspace, choice) {
    if (choice !== undefined) {
      if (choice === 'auto') delete pins[pathKey(file)]
      else pins[pathKey(file)] = path.resolve(choice)
      await mkdir(CACHE_ROOT, { recursive: true })
      await writeFile(PINS_FILE, JSON.stringify(pins, null, 1))
    }
    const mains = workspace ? await findMains(file, await typstFiles(workspace), workspace.path) : []
    return { ...(await resolveRoot(file, { mains, pinned: pins[pathKey(file)] })), mains }
  }

  orca.panels.handle('typst.text', ({ uploadId, index, count, part }) => {
    let upload = texts.get(uploadId)
    if (!upload) texts.set(uploadId, (upload = { parts: new Array(count).fill(null), at: Date.now() }))
    upload.parts[index] = part
    return { ok: true }
  })

  orca.panels.handle('typst.attach', async (input) => {
    const text = takeText(input)
    let file
    let workspace
    if (input.path) {
      file = path.resolve(input.path)
      workspace = await workspaceFor(file, input.workspaceId)
    } else {
      const found = await locate(text)
      if (!found.match) return { sessionId: null, candidates: found.candidates }
      file = found.match.file
      workspace = found.match.workspace
    }
    const main = await mainFor(file, workspace, input.main)
    const build = getBuild(main.root, workspace)
    const session = { id: randomUUID(), file, build, lastSeen: Date.now(), jump: null }
    sessions.set(session.id, session)
    build.sessions.add(session.id)
    if (!build.result && !build.watch) scheduleBuild(build, 0, `opened ${path.basename(file)}`)
    orca.log(`attached ${file} (main ${main.root})`)
    const pending = pendingJumps.get(pathKey(file))
    pendingJumps.delete(pathKey(file))
    return {
      sessionId: session.id,
      file,
      relToRoot: path.relative(build.rootDir, file).split(path.sep).join('/'),
      state: snapshot(build),
      main: { via: main.via, mains: main.mains },
      jump: pending ? { line: pending.line } : null
    }
  })

  orca.panels.handle('typst.wait', async ({ sessionId, since }, { signal }) => {
    const session = sessionOf(sessionId)
    const build = session.build
    if (build.version === since) {
      await new Promise((resolve) => {
        const done = () => { clearTimeout(timer); resolve() }
        const timer = setTimeout(done, 25_000)
        build.waiters.push(done)
        signal.addEventListener('abort', done, { once: true })
      })
    }
    session.lastSeen = Date.now()
    const state = snapshot(build)
    state.jump = session.jump
    session.jump = null
    return state
  })

  orca.panels.handle('typst.open', async ({ sessionId, file, line }) => {
    const session = sessionOf(sessionId)
    const build = session.build
    const target = path.resolve(build.rootDir, String(file))
    const jump = { line: Math.max(1, Number(line) || 1) }
    const views = [...sessions.values()].filter((other) => other !== session && samePath(other.file, target))
    for (const other of views) other.jump = jump
    if (views.length > 0) changed(build)
    else pendingJumps.set(pathKey(target), jump)
    const workspace = build.workspace ?? (await workspaceFor(target))
    if (!workspace || !inside(target, workspace.path)) {
      return { opened: false, reason: 'outside', rel: path.basename(target) }
    }
    const rel = path.relative(workspace.path, target).split(path.sep).join('/')
    try {
      await orca.host.call('editor.open', { workspaceId: workspace.id, path: rel })
      return { opened: true, rel }
    } catch (e) {
      return { opened: false, reason: e.code ?? 'failed', message: e.message, rel }
    }
  })

  orca.panels.handle('typst.compile', async ({ sessionId }) => {
    const build = sessionOf(sessionId).build
    typst = await detectTypst(typstPath)
    await stopWatch(build)
    build.watchFailed = false
    scheduleBuild(build, 0, 'recompile')
    return snapshot(build)
  })

  orca.panels.handle('typst.detach', ({ sessionId }) => {
    const session = sessions.get(sessionId)
    if (session) detach(session)
    return { ok: true }
  })

  orca.panels.handle('typst.chunk', ({ sessionId, rev, index }) => {
    const pdf = sessionOf(sessionId).build.pdf
    if (!pdf || pdf.rev !== rev) throw coded('conflict', 'That PDF was replaced by a newer build.')
    const start = index * CHUNK_BYTES
    return { data: pdf.bytes.subarray(start, start + CHUNK_BYTES).toString('base64') }
  })

  orca.panels.handle('typst.project', async ({ sessionId }) => {
    const build = sessionOf(sessionId).build
    if (build.project?.key !== build.version) {
      build.project = { key: build.version, data: await scanProject(build) }
    }
    return build.project.data
  })
}
