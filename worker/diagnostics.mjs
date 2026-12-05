// Parses `typst compile --diagnostic-format short` output into diagnostics with 1-based
// line/column numbers. Errors come first.

const MAX_ISSUES = 200

/** Strips Windows verbatim path prefixes (`\\?\C:\...`, `\\?\UNC\server\share`). */
export function stripWindowsVerbatim(file) {
  if (file.startsWith('\\\\?\\UNC\\')) return `\\\\${file.slice(8)}`
  if (file.startsWith('\\\\?\\')) return file.slice(4)
  return file
}

// `path:line:col: error: message` (paths may hold drive letters, spaces and `\\?\` prefixes).
const SHORT_DIAG = /^(.+?):(\d+):(\d+):\s+(error|warning|hint|help):\s+(.*)$/i
// A diagnostic without a source span, e.g. `error: input file not found (searched at ...)`.
const BARE_DIAG = /^(error|warning):\s+(.*)$/i

/**
 * @param {string} output  stderr from `typst compile`
 * @returns {{ severity: 'error' | 'warning', file: string | null, line: number | null, column: number | null, message: string, hints: string[] }[]}
 */
export function parseDiagnostics(output) {
  const issues = []
  const seen = new Set()
  for (const line of output.split(/\r?\n/)) {
    const short = SHORT_DIAG.exec(line)
    const bare = short ? null : BARE_DIAG.exec(line)
    if (!short && !bare) continue
    let issue
    if (short) {
      const kind = short[4].toLowerCase()
      const file = stripWindowsVerbatim(short[1].trim())
      const lineNum = Number(short[2])
      const message = short[5].trim()
      const last = issues[issues.length - 1]
      if (kind === 'hint' || kind === 'help') {
        if (last && last.file === file && last.line === lineNum) last.hints.push(message)
        continue
      }
      issue = { severity: kind, file: file === '<stdin>' ? null : file, line: lineNum, column: Number(short[3]), message, hints: [] }
    } else {
      issue = { severity: bare[1].toLowerCase(), file: null, line: null, column: null, message: bare[2].trim(), hints: [] }
    }
    const key = `${issue.severity}|${issue.file}|${issue.line}|${issue.column}|${issue.message}`
    if (seen.has(key) || issues.length >= MAX_ISSUES) continue
    seen.add(key)
    issues.push(issue)
  }
  return issues.sort((a, b) => (a.severity === 'error' ? 0 : 1) - (b.severity === 'error' ? 0 : 1))
}
