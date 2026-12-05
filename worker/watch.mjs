// One long-lived `typst watch` per main file; compiles saved files on disk.
import { spawn } from 'node:child_process'
import { mkdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { parseDiagnostics } from './diagnostics.mjs'
import { inside } from './discover.mjs'

const STATUS =
  /^\[[\d:]+\] (?:(compiling)|compiled (successfully|with warnings|with errors))(?: in ([\d.]+) ?(ms|s))?/
const HEADER = /^(watching|writing to) /

const canonical = (dir) => realpath(dir).catch(() => dir)
const pdfPathFor = (root, outDir) =>
  path.join(outDir, path.basename(root).replace(/\.[^.]+$/, '.pdf'))

export function issuesFrom(output, { workDir, realRoot }) {
  return parseDiagnostics(output).map((issue) => {
    if (!issue.file) return issue
    const file = path.resolve(workDir, issue.file)
    return {
      ...issue,
      file: inside(file, realRoot) ? path.relative(workDir, file).split(path.sep).join('/') : file
    }
  })
}

export async function startWatch({
  root, typstRoot, typst, outDir, onCompiling, onResult, onExit
}) {
  const workDir = await canonical(path.dirname(root))
  const realRoot = await canonical(typstRoot)
  const pdfPath = pdfPathFor(root, outDir)
  await mkdir(outDir, { recursive: true })
  const args = ['watch', '--diagnostic-format', 'short', '--root', realRoot, root, pdfPath]
  const child = spawn(typst, args, {
    cwd: workDir,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })

  let started = Date.now()
  let pending = null
  let partial = ''
  let log = ''
  let settle = null
  let stopped = false

  function finish() {
    clearTimeout(settle)
    if (!pending) return
    const { outcome, durationMs, lines } = pending
    pending = null
    const output = lines.join('\n')
    const issues = issuesFrom(output, { workDir, realRoot })
    const produced = outcome !== 'with errors'
    onResult({
      ok: produced && !issues.some((i) => i.severity === 'error'),
      produced,
      aborted: false,
      pdfPath: produced ? pdfPath : null,
      issues,
      logTail: output,
      durationMs
    })
  }

  function line(text) {
    const status = STATUS.exec(text)
    if (status?.[1]) {
      finish()
      started = Date.now()
      onCompiling()
    } else if (status) {
      finish()
      const ms = status[3]
        ? Math.round(Number(status[3]) * (status[4] === 's' ? 1000 : 1))
        : Date.now() - started
      pending = { outcome: status[2], durationMs: ms, lines: [] }
    } else if (pending && text.trim() && !HEADER.test(text)) {
      pending.lines.push(text)
    }
  }

  const collect = (chunk) => {
    const text = chunk.toString('utf8')
    log = (log + text).slice(-16384)
    const lines = (partial + text).split(/\r?\n/)
    partial = lines.pop()
    for (const each of lines) line(each)
    clearTimeout(settle)
    // Diagnostics arrive just after the status line; nothing marks their end.
    settle = setTimeout(finish, 40)
  }
  child.stdout.on('data', collect)
  child.stderr.on('data', collect)
  child.on('error', (error) => { log += `\n${error.message}` })
  const exited = new Promise((resolve) => child.on('close', resolve))
  void exited.then(() => {
    finish()
    if (!stopped) onExit(log.trim())
  })

  return {
    stop() {
      stopped = true
      clearTimeout(settle)
      child.kill()
      return exited
    }
  }
}
