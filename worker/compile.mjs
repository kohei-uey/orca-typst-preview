// Runs one `typst compile` of a `.typ` document, using a shadow copy for unsaved overlays.
import { spawn } from 'node:child_process'
import { copyFile, link, mkdir, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseDiagnostics } from './diagnostics.mjs'
import { inside, pathKey } from './discover.mjs'
import { installCommand, missingTypstMessage } from './tools.mjs'

const BUILD_TIMEOUT_MS = 120_000
const LOG_TAIL_CHARS = 16 * 1024
const isWin = process.platform === 'win32'

export const canonical = (dir) => realpath(dir).catch(() => dir)
export const pdfPathFor = (root, outDir) => path.join(outDir, path.basename(root).replace(/\.[^.]+$/, '.pdf'))

function runTypst(command, args, { cwd, signal }) {
  return new Promise((resolve) => {
    let output = ''
    const child = spawn(command, args, {
      cwd,
      signal,
      timeout: BUILD_TIMEOUT_MS,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const collect = (chunk) => {
      output += chunk.toString('utf8')
      if (output.length > 4 * LOG_TAIL_CHARS) output = output.slice(-LOG_TAIL_CHARS)
    }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    child.on('error', (err) => { if (err.name !== 'AbortError') output += `\n${err.message}` })
    child.on('close', (code, killedBy) =>
      resolve({ code, output, aborted: Boolean(signal?.aborted), timedOut: Boolean(killedBy) && !signal?.aborted })
    )
  })
}

export async function prepareOverlay(baseDir, overlayDir, overlays, outDir) {
  const byKey = new Map()
  const ancestors = new Set()
  const written = new Set()
  for (const [file, text] of overlays) {
    const rel = path.relative(baseDir, file)
    byKey.set(pathKey(file), { rel, text })
    for (let dir = path.dirname(rel); dir !== '.'; dir = path.dirname(dir)) {
      ancestors.add(pathKey(path.join(baseDir, dir)))
    }
  }
  await rm(overlayDir, { recursive: true, force: true })
  await mkdir(overlayDir, { recursive: true })

  async function mirror(rel) {
    const entries = await readdir(path.join(baseDir, rel), { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue
      const src = path.join(baseDir, rel, entry.name)
      const dst = path.join(overlayDir, rel, entry.name)
      if (outDir && inside(src, outDir)) continue
      if (entry.isDirectory()) {
        const sub = async () => {
          await mkdir(dst)
          await mirror(path.join(rel, entry.name))
        }
        if (ancestors.has(pathKey(src))) await sub()
        else await symlink(src, dst, isWin ? 'junction' : 'dir').catch(sub)
      } else {
        const hit = byKey.get(pathKey(src))
        if (hit) {
          await writeFile(dst, hit.text)
          written.add(pathKey(src))
        } else {
          await link(src, dst).catch(() => copyFile(src, dst))
        }
      }
    }
  }
  await mirror('')
  for (const [key, { rel, text }] of byKey) {
    if (written.has(key)) continue
    await mkdir(path.dirname(path.join(overlayDir, rel)), { recursive: true })
    await writeFile(path.join(overlayDir, rel), text)
  }
}

export function issuesFrom(output, { workDir, realRoot, effectiveRoot = realRoot }) {
  return parseDiagnostics(output).map((issue) => {
    if (!issue.file) return issue
    let file = path.resolve(workDir, issue.file)
    if (effectiveRoot !== realRoot && inside(file, effectiveRoot)) {
      file = path.join(realRoot, path.relative(effectiveRoot, file))
    }
    return {
      ...issue,
      file: inside(file, realRoot) ? path.relative(workDir, file).split(path.sep).join('/') : file
    }
  })
}

export async function compileDocument(options) {
  const started = Date.now()
  const { root, typstRoot, outDir, overlayDir } = options
  const pdfPath = pdfPathFor(root, outDir)
  const finish = (fields) => ({
    ok: false,
    produced: false,
    aborted: false,
    pdfPath: null,
    issues: [],
    logTail: '',
    ...fields,
    durationMs: Date.now() - started
  })
  if (!options.typst) {
    const message = missingTypstMessage(options.configuredPath)
    const issue = {
      severity: 'error', file: null, line: null, column: null,
      message, hints: [], code: 'typst-missing', install: installCommand()
    }
    return finish({ issues: [issue], logTail: message })
  }
  const overlays = new Map([...(options.overlays ?? [])].filter(([file]) => inside(file, typstRoot)))
  // typst prints canonical paths relative to cwd; canonicalize folders to match 8.3/symlink aliases.
  const workDir = await canonical(path.dirname(root))
  const realRoot = await canonical(typstRoot)
  let effectiveRoot = realRoot
  let input = root
  if (overlays.size > 0 && inside(root, typstRoot)) {
    await prepareOverlay(typstRoot, overlayDir, overlays, outDir)
    effectiveRoot = await canonical(overlayDir)
    input = path.join(effectiveRoot, path.relative(typstRoot, root))
  }
  await mkdir(outDir, { recursive: true })
  const args = ['compile', '--diagnostic-format', 'short', '--root', effectiveRoot, input, pdfPath]
  const run = await runTypst(options.typst, args, { cwd: workDir, signal: options.signal })
  if (run.aborted) return finish({ aborted: true })
  const issues = issuesFrom(run.output, { workDir, realRoot, effectiveRoot })
  if (run.timedOut) {
    issues.unshift({
      severity: 'error', file: null, line: null, column: null,
      message: `typst compile took longer than ${BUILD_TIMEOUT_MS / 1000} s and was stopped.`, hints: []
    })
  } else if (run.code !== 0 && !issues.some((i) => i.severity === 'error')) {
    issues.unshift({
      severity: 'error', file: null, line: null, column: null,
      message: run.output.trim().slice(-2000) || `typst compile exited with code ${run.code}.`, hints: []
    })
  }
  const produced = run.code === 0
  return finish({
    ok: produced && !issues.some((i) => i.severity === 'error'),
    produced,
    pdfPath: produced ? pdfPath : null,
    issues,
    logTail: run.output.trim().slice(-LOG_TAIL_CHARS)
  })
}
