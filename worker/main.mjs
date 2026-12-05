// Typst Preview worker. The PDF and Editor | PDF custom editors open one session each; a session
// belongs to the build of its main `.typ` document, which compiles the editors' current (possibly
// unsaved) text over the project files and streams the PDF back in chunks. In `onSave` mode a
// long-lived `typst watch` builds the saved files; unsaved text (onType, Recompile) goes through
// one `typst compile` each.
//
// Orca gives custom editors the document text but never its path, so `typst.attach` finds the
// file by matching that text against the `.typ` files of the local workspaces.
import { createHash, randomUUID } from 'node:crypto'
import { watch } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { compileDocument } from './compile.mjs'
import { findMains, inside, pathKey, resolveRoot, samePath, scanTypst } from './discover.mjs'
import { scanProject } from './project.mjs'
import { detectTypst } from './tools.mjs'
import { startWatch } from './watch.mjs'

const CHUNK_BYTES = 600 * 1024 // 800 KiB of base64, inside the 1 MiB answer limit.
const WAIT_MS = 25_000
const SESSION_TTL_MS = 90_000
const BUILD_LINGER_MS = 60_000
const INDEX_TTL_MS = 20_000
const TEXT_TTL_MS = 60_000
const JUMP_TTL_MS = 60_000
const DEBOUNCE_MS = 200
const CACHE_ROOT = path.join(
  process.platform === 'win32'
    ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    : process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Caches')
      : process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'),
  'orca-typst-preview'
)
const PINS_FILE = path.join(CACHE_ROOT, 'pins.json')
const DEFAULTS = { compileMode: 'onSave', typstPath: '' }

const hash = (text) => createHash('sha256').update(text).digest('hex')
const coded = (code, message) => Object.assign(new Error(message), { code })
/** @type {Set<() => Promise<unknown>>} stops each activated worker's builds */
const stops = new Set()

/** Orca awaits this before it stops the worker: close the watchers and cancel running builds. */
export async function deactivate() {
  const stopping = [...stops].map((stop) => stop())
  stops.clear()
  await Promise.all(stopping)
}

/** @param {import('orca/worker').OrcaWorkerApi} orca */
export default async function activate(orca) {
  const readSettings = async () => {
    const stored = Object.entries(await orca.settings.get()).filter(([, value]) => value !== null && value !== undefined)
    return { ...DEFAULTS, ...Object.fromEntries(stored) }
  }
  let settings = await readSettings()
  /** `onSave` builds when a file changes on disk, `onType` also while typing. */
  const typing = () => settings.compileMode === 'onType'
  let typst = await detectTypst(settings.typstPath)
  orca.log(`node ${process.version}; typst ${typst.typst ?? 'not found'}`)
  orca.settings.onDidChange(async () => {
    const before = settings
    settings = await readSettings()
    if (settings.typstPath !== before.typstPath) typst = await detectTypst(settings.typstPath)
    if (settings.typstPath === before.typstPath && settings.compileMode === before.compileMode) return
    for (const build of builds.values()) {
      stopWatch(build)
      scheduleBuild(build, 0, 'settings changed')
    }
  })

  /** @type {Map<string, any>} pathKey(main document) -> build */
  const builds = new Map()
  stops.add(() => {
    clearInterval(sweep)
    return Promise.all([...builds.values()].map((build) => dropBuild(build)))
  })
  /** @type {Map<string, any>} session id -> { id, file, build, lastSeen, jump } */
  const sessions = new Map()
  /** @type {Map<string, { parts: (string | null)[], at: number }>} long texts arriving in parts */
  const texts = new Map()
  /** @type {Map<string, { line: number, at: number }>} pathKey(file) -> line to show once it opens */
  const pendingJumps = new Map()
  let pdfRev = 0
  /** @type {Record<string, string>} pathKey(file) -> main file the user picked for it (or the file itself) */
  const pins = JSON.parse(await readFile(PINS_FILE, 'utf8').catch(() => '{}'))

  // ------------------------------------------------------------------ finding the file

  async function workspaces() {
    const [list, context] = await Promise.all([
      orca.host.call('workspace.list', {}),
      orca.host.call('workspace.readContext', {}).catch(() => null)
    ])
    const local = list.workspaces.filter((workspace) => !workspace.hostId || workspace.hostId === 'local')
    const named = context ? local.filter((workspace) => workspace.name === context.displayName) : []
    const focused = named.find((workspace) => !context.branch || workspace.branch === context.branch) ?? named[0] ?? null
    return { focused, all: focused ? [focused, ...local.filter((workspace) => workspace !== focused)] : local }
  }

  const indexCache = new Map()
  async function typstFiles(workspace) {
    const cached = indexCache.get(workspace.path)
    if (cached && Date.now() - cached.at < INDEX_TTL_MS) return cached.files
    const files = await scanTypst(workspace.path)
    indexCache.set(workspace.path, { at: Date.now(), files })
    return files
  }

  /** Share of lines `a` and `b` have in common, 0..1. */
  function similarity(a, b) {
    const left = a.split('\n')
    const right = b.split('\n')
    const counts = new Map()
    for (const line of right) counts.set(line, (counts.get(line) ?? 0) + 1)
    let shared = 0
    for (const line of left) {
      const count = counts.get(line)
      if (count) {
        shared += 1
        counts.set(line, count - 1)
      }
    }
    return shared / Math.max(left.length, right.length, 1)
  }

  /** The file whose text is `text`, or the likeliest candidates when that is ambiguous. */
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
      label: `${path.basename(workspace.path)}/${path.relative(workspace.path, file).split(path.sep).join('/')}`,
      workspaceId: workspace.id
    })
    if (exact.length === 1) return { match: exact[0] }
    if (exact.length > 1) {
      const inFocus = exact.filter((entry) => entry.workspace === focused)
      return inFocus.length === 1 ? { match: inFocus[0] } : { candidates: exact.map(describe) }
    }
    scored.sort((a, b) => b.score - a.score)
    const [best, second] = scored
    if (best && best.score >= 0.6 && (!second || best.score - second.score >= 0.15)) return { match: best }
    return { candidates: scored.filter((entry) => entry.score > 0.05).slice(0, 12).map(describe) }
  }

  async function workspaceFor(file, workspaceId) {
    const { all } = await workspaces()
    return all.find((workspace) => workspace.id === workspaceId) ?? all.find((workspace) => inside(file, workspace.path)) ?? null
  }

  // ------------------------------------------------------------------ builds

  function snapshot(build) {
    const r = build.result
    return {
      version: build.version,
      root: build.root,
      name: path.basename(build.root),
      status: build.status,
      rev: build.pdf?.rev ?? 0,
      pdfSize: build.pdf?.bytes.length ?? 0,
      chunks: build.pdf ? Math.ceil(build.pdf.bytes.length / CHUNK_BYTES) : 0,
      result: r && { ok: r.ok, produced: r.produced, durationMs: r.durationMs, issues: r.issues, logTail: r.logTail.slice(-8000) }
    }
  }

  /** Wakes every `typst.wait` on this build. */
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
    build = {
      key,
      root,
      rootDir,
      projectDir: workspace && inside(root, workspace.path) ? workspace.path : rootDir,
      workspace,
      cacheDir,
      overlayDir: path.join(cacheDir, 'overlay'),
      status: 'idle',
      startedAt: 0,
      version: 1,
      pdf: null,
      result: null,
      compiling: false,
      queued: false,
      runAbort: null,
      overlays: new Map(), // file -> unsaved text
      compiled: new Map(), // file -> overlay text the latest build compiled
      saved: new Map(), // file -> text an overlay had when it was saved to disk
      sessions: new Set(),
      waiters: []
    }
    build.outDir = path.join(cacheDir, 'out')
    build.watchDir = path.join(cacheDir, 'watch')
    build.watch = null
    build.watchFailed = false
    build.typstRoot = build.projectDir
    build.watcher = watch(build.projectDir, { recursive: true }, (_event, filename) => void diskChanged(build, filename ? String(filename) : ''))
    build.watcher.on('error', (error) => orca.log(`watch error: ${error.message}`))
    builds.set(key, build)
    return build
  }

  /** Resolves once its typst watch has exited. */
  function dropBuild(build) {
    clearTimeout(build.debounce)
    clearTimeout(build.linger)
    build.runAbort?.abort()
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
      void runBuild(build)
    }, delay)
  }

  /** `typst watch` builds the saved files when unsaved text is not wanted in the PDF. */
  const watching = (build) => !typing() && typst.typst && !build.watchFailed

  function stopWatch(build) {
    const exited = build.watch?.stop()
    build.watch = null
    return exited
  }

  /** Records a finished build, from `typst compile` or `typst watch`. */
  async function finishBuild(build, result, trigger = build.trigger) {
    if (result.produced) {
      const bytes = await readFile(result.pdfPath).catch((error) => {
        result = { ...result, ok: false, produced: false, issues: [...result.issues, { severity: 'error', file: null, line: null, column: null, message: `Could not read the PDF: ${error.message}`, hints: [] }] }
        return null
      })
      if (bytes) build.pdf = { rev: ++pdfRev, bytes }
    }
    if (!builds.has(build.key)) return
    build.result = result
    build.status = !result.ok ? 'failed' : result.issues.length > 0 ? 'warnings' : 'ok'
    orca.log(`${path.basename(build.root)}: ${build.status} in ${result.durationMs} ms, ${result.issues.length} issues (${trigger})`)
    changed(build)
  }

  async function ensureWatch(build) {
    if (build.watch) return
    const watch = (build.watch = { stop: async () => {} })
    const started = await startWatch({
      root: build.root,
      typstRoot: build.typstRoot,
      typst: typst.typst,
      outDir: build.watchDir,
      onCompiling() {
        build.status = 'compiling'
        build.startedAt = Date.now()
        changed(build)
      },
      onResult(result) {
        void finishBuild(build, result, build.trigger)
        build.trigger = 'watch'
      },
      onExit(output) {
        if (build.watch === watch || build.watch === started) build.watch = null
        // Fall back to one `typst compile` per build rather than restarting a typst that fails.
        build.watchFailed = true
        orca.log(`typst watch stopped: ${output.slice(-500)}`)
        if (builds.has(build.key)) scheduleBuild(build, 0, 'typst watch stopped')
      }
    }).catch((error) => {
      build.watchFailed = true
      orca.log(`typst watch did not start: ${error.message}`)
      return null
    })
    if (build.watch !== watch) started?.stop() // Stopped or replaced while starting.
    else build.watch = started
    if (!started && builds.has(build.key)) void runBuild(build)
  }

  async function runBuild(build) {
    if (!builds.has(build.key)) return
    // typst watch rebuilds by itself on every change on disk; only Recompile compiles unsaved text.
    if (watching(build) && build.trigger !== 'recompile') return ensureWatch(build)
    if (build.compiling) {
      // Stale: stop it, and build the newest text when it has stopped.
      build.queued = true
      build.runAbort?.abort()
      return
    }
    build.compiling = true
    build.startedAt = Date.now()
    build.queued = false
    build.status = 'compiling'
    const runAbort = (build.runAbort = new AbortController())
    changed(build)

    build.compiled = new Map(build.overlays)
    let result
    try {
      result = await compileDocument({
        root: build.root,
        typstRoot: build.typstRoot,
        typst: typst.typst,
        configuredPath: typst.configured,
        outDir: build.outDir,
        overlayDir: build.overlayDir,
        overlays: build.compiled,
        signal: runAbort.signal
      })
    } catch (error) {
      result = {
        ok: false,
        produced: false,
        aborted: false,
        durationMs: 0,
        issues: [{ severity: 'error', file: null, line: null, column: null, message: `Build crashed: ${error.message}`, hints: [] }],
        logTail: String(error.stack ?? error)
      }
    }
    build.compiling = false
    build.runAbort = null
    if (!builds.has(build.key)) return
    if (!result.aborted) await finishBuild(build, result)
    if (build.queued) void runBuild(build)
  }

  function isSourceChange(build, name) {
    if (!name) return true
    if (/(^|[\\/])(\.git|node_modules)([\\/]|$)/.test(name)) return false
    if (/(~|\.(tmp|swp|swo|bak))$|(^|[\\/])\.[#~]/i.test(name)) return false
    const full = path.resolve(build.projectDir, name)
    return !inside(full, build.outDir) && !samePath(full, build.root.replace(/\.[^.\\/]+$/, '.pdf'))
  }

  async function diskChanged(build, name) {
    if (!builds.has(build.key) || !isSourceChange(build, name)) return
    const full = path.resolve(build.projectDir, name)
    // typst reading a file can update its access time, which Windows reports as a change.
    const info = await stat(full).catch(() => null)
    if (info && (info.isDirectory() || info.mtimeMs < build.startedAt)) return
    // macOS reports a change to the watched folder itself under the folder's own name.
    if (!info && name === path.basename(build.projectDir)) return
    if (build.overlays.has(full) || build.saved.has(full)) {
      const disk = await readFile(full, 'utf8').catch(() => null)
      if (disk !== null && disk === build.saved.get(full)) return // Another event for a save already handled.
      if (disk !== null && disk === build.overlays.get(full)) {
        // An editor saving its text: it is on disk now. Skip the build only if the PDF already shows it.
        build.overlays.delete(full)
        build.saved.set(full, disk)
        if (build.compiled.get(full) === disk) return
      } else build.saved.delete(full)
    }
    if (build.watch) {
      build.trigger = `changed on disk: ${name}` // typst watch builds it; this names the build.
      return
    }
    scheduleBuild(build, DEBOUNCE_MS, `changed on disk: ${name}`)
  }

  // ------------------------------------------------------------------ sessions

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
    // End its pending `typst.wait` now, so an editor switching main files is not held up by it.
    for (const resolve of build.waiters.splice(0)) resolve()
    if (![...build.sessions].some((id) => sessions.get(id)?.file === session.file)) build.overlays.delete(session.file)
    if (build.sessions.size === 0) {
      clearTimeout(build.linger)
      build.linger = setTimeout(() => build.sessions.size === 0 && dropBuild(build), BUILD_LINGER_MS)
    }
  }

  const sweep = setInterval(() => {
    const now = Date.now()
    for (const session of sessions.values()) if (now - session.lastSeen > SESSION_TTL_MS) detach(session)
    for (const [id, upload] of texts) if (now - upload.at > TEXT_TTL_MS) texts.delete(id)
    for (const [key, jump] of pendingJumps) if (now - jump.at > JUMP_TTL_MS) pendingJumps.delete(key)
  }, 15_000).unref()

  function takeText({ text, textId }) {
    if (textId === undefined) return text
    const upload = texts.get(textId)
    texts.delete(textId)
    if (!upload || upload.parts.includes(null)) throw coded('invalid_params', 'The document text did not arrive in full; try again.')
    return upload.parts.join('')
  }

  /** Records the editor's text for `file`; `changed` when it differs from the text known before. */
  async function setOverlay(build, file, text) {
    const disk = await readFile(file, 'utf8').catch(() => null)
    const before = build.overlays.get(file) ?? disk
    build.saved.delete(file)
    if (disk === text) build.overlays.delete(file)
    else build.overlays.set(file, text)
    // The latest build compiled other unsaved text for this file, which is now the disk text.
    const stale = disk === text && build.compiled.has(file) && build.compiled.get(file) !== text
    return { changed: before !== text, stale }
  }

  // ------------------------------------------------------------------ requests from the editors

  // Orca refuses editor requests over 64 KiB, so a long text arrives in parts first.
  orca.panels.handle('typst.text', ({ uploadId, index, count, part }) => {
    let upload = texts.get(uploadId)
    if (!upload) texts.set(uploadId, (upload = { parts: new Array(count).fill(null), at: Date.now() }))
    upload.parts[index] = part
    return { ok: true }
  })

  /** Picks the main file for `file`; `choice` is a path to pin, `'auto'` to unpin, or undefined. */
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

  orca.panels.handle('typst.attach', async (input) => {
    const text = takeText(input)
    let file
    let workspace
    if (input.path) {
      file = path.resolve(input.path)
      workspace = await workspaceFor(file, input.workspaceId)
    } else {
      const { match, candidates } = await locate(text)
      if (!match) return { sessionId: null, candidates }
      file = match.file
      workspace = match.workspace
    }
    const main = await mainFor(file, workspace, input.main)
    const root = main.root
    const build = getBuild(root, workspace)
    const session = { id: randomUUID(), file, build, lastSeen: Date.now(), jump: null }
    sessions.set(session.id, session)
    build.sessions.add(session.id)
    const { changed: edited } = await setOverlay(build, file, text)
    if (edited || (!build.result && !build.compiling)) scheduleBuild(build, 0, `opened ${path.basename(file)}`)
    orca.log(`attached ${file} (main ${root})`)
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

  orca.panels.handle('typst.update', async (input) => {
    const session = sessionOf(input.sessionId)
    const build = session.build
    const { changed: edited, stale } = await setOverlay(build, session.file, takeText(input))
    if (typing() ? edited : stale) {
      scheduleBuild(build, DEBOUNCE_MS, `edited ${path.basename(session.file)}`)
    }
    return { ok: true }
  })

  orca.panels.handle('typst.wait', async ({ sessionId, since }, { signal }) => {
    const session = sessionOf(sessionId)
    const build = session.build
    if (build.version === since) {
      await new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer)
          resolve()
        }
        const timer = setTimeout(done, WAIT_MS)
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

  /** Shows `file` at `line`: in an open view of it, else in Orca's editor. */
  orca.panels.handle('typst.open', async ({ sessionId, file, line }) => {
    const session = sessionOf(sessionId)
    const build = session.build
    const target = path.resolve(build.rootDir, String(file))
    const jump = { line: Math.max(1, Number(line) || 1), at: Date.now() }
    const views = [...sessions.values()].filter((other) => other !== session && samePath(other.file, target))
    for (const other of views) other.jump = jump
    if (views.length > 0) changed(build)
    else pendingJumps.set(pathKey(target), jump)
    const workspace = build.workspace ?? (await workspaceFor(target))
    if (!workspace || !inside(target, workspace.path)) return { opened: false, reason: 'outside', rel: path.basename(target) }
    const rel = path.relative(workspace.path, target).split(path.sep).join('/')
    try {
      await orca.host.call('editor.open', { workspaceId: workspace.id, path: rel })
      return { opened: true, rel }
    } catch (error) {
      return { opened: false, reason: error.code ?? 'failed', message: error.message, rel }
    }
  })

  orca.panels.handle('typst.compile', async ({ sessionId }) => {
    const build = sessionOf(sessionId).build
    typst = await detectTypst(settings.typstPath) // Typst may have been installed since.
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
    const session = sessionOf(sessionId)
    const build = session.build
    const key = `${build.version}|${build.overlays.get(session.file)?.length ?? -1}`
    if (build.project?.key !== key) build.project = { key, data: await scanProject(build) }
    return build.project.data
  })
}
