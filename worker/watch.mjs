// One long-lived `typst watch` per main file. typst keeps its caches between builds and re-reads
// only what changed, so a save rebuilds in a fraction of a full `typst compile`. It compiles the
// files on disk; unsaved editor text still goes through `compileDocument`.
import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { canonical, issuesFrom, pdfPathFor } from './compile.mjs'

// typst prints, per build: "[12:00:00] compiling ...", then "[12:00:01] compiled successfully in
// 95.4 ms" (or "with warnings in ...", or "with errors") followed by its diagnostics.
const STATUS = /^\[[\d:]+\] (?:(compiling)|compiled (successfully|with warnings|with errors))(?: in ([\d.]+) ?(ms|s))?/
const HEADER = /^(watching|writing to) /
// The diagnostics of a build arrive just after its status line; nothing marks their end.
const SETTLE_MS = 40
const LOG_TAIL_CHARS = 16 * 1024

/**
 * @param {object} options
 * @param {string} options.root       absolute path of the main `.typ` file
 * @param {string} options.typstRoot  project root passed to `--root`
 * @param {string} options.typst      path to the `typst` executable
 * @param {string} options.outDir     folder of the output PDF
 * @param {() => void} options.onCompiling        typst started a build
 * @param {(result: object) => void} options.onResult  a build finished; same shape as `compileDocument`'s
 * @param {(output: string) => void} options.onExit    typst stopped by itself
 * @returns {Promise<{ stop: () => Promise<void> }>}  `stop` resolves once typst has exited
 */
export async function startWatch({ root, typstRoot, typst, outDir, onCompiling, onResult, onExit }) {
  const workDir = await canonical(path.dirname(root))
  const realRoot = await canonical(typstRoot)
  const pdfPath = pdfPathFor(root, outDir)
  await mkdir(outDir, { recursive: true })
  const args = ['watch', '--diagnostic-format', 'short', '--root', realRoot, root, pdfPath]
  const child = spawn(typst, args, { cwd: workDir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })

  let started = Date.now()
  let pending = null // the finished build whose diagnostics are still arriving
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
      ok: produced && !issues.some((issue) => issue.severity === 'error'),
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
      const seconds = status[4] === 's' ? 1000 : 1
      const durationMs = status[3] ? Math.round(Number(status[3]) * seconds) : Date.now() - started
      pending = { outcome: status[2], durationMs, lines: [] }
    } else if (pending && text.trim() && !HEADER.test(text)) {
      pending.lines.push(text)
    }
  }

  const collect = (chunk) => {
    const text = chunk.toString('utf8')
    log = (log + text).slice(-LOG_TAIL_CHARS)
    const lines = (partial + text).split(/\r?\n/)
    partial = lines.pop()
    for (const each of lines) line(each)
    clearTimeout(settle)
    settle = setTimeout(finish, SETTLE_MS)
  }
  child.stdout.on('data', collect)
  child.stderr.on('data', collect)
  child.on('error', (error) => {
    log += `\n${error.message}`
  })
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
