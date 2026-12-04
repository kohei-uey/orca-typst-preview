// Finds the `typst` executable. Orca started from a desktop launcher may have a PATH without
// user-installed tools, so the usual install folders (WinGet, Cargo, Scoop, Homebrew, ...) are
// searched after PATH.
import { access, constants, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const isWindows = process.platform === 'win32'
const home = os.homedir()
const EXE = isWindows ? 'typst.exe' : 'typst'

function knownBinDirs() {
  const cargo = path.join(process.env.CARGO_HOME ?? path.join(home, '.cargo'), 'bin')
  if (isWindows) {
    const local = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local')
    const programData = process.env.ProgramData ?? 'C:\\ProgramData'
    return [
      path.join(local, 'Microsoft', 'WinGet', 'Links'),
      path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'WinGet', 'Links'),
      cargo,
      path.join(process.env.SCOOP ?? path.join(home, 'scoop'), 'shims'),
      path.join(process.env.SCOOP_GLOBAL ?? path.join(programData, 'scoop'), 'shims'),
      path.join(programData, 'chocolatey', 'bin')
    ]
  }
  return [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/opt/local/bin',
    cargo,
    path.join(home, '.local', 'bin'),
    '/usr/bin',
    '/snap/bin',
    path.join(home, '.nix-profile', 'bin'),
    '/run/current-system/sw/bin'
  ]
}

async function isExecutable(file) {
  try {
    if (!(await stat(file)).isFile()) return false
    if (!isWindows) await access(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * `typstPath` may be empty, the executable itself, or a folder containing it.
 * @returns {Promise<{ typst: string | null, configured: string }>}
 */
export async function detectTypst(typstPath = '') {
  const configured = String(typstPath ?? '').trim()
  const candidates = []
  if (configured) {
    const given = configured.startsWith('~') ? path.join(home, configured.slice(1)) : configured
    candidates.push(given, path.join(given, EXE))
    if (isWindows && !path.extname(given)) candidates.push(`${given}.exe`)
  }
  const pathDirs = String(process.env.PATH ?? process.env.Path ?? '').split(path.delimiter).filter(Boolean)
  for (const dir of [...pathDirs, ...knownBinDirs()]) candidates.push(path.join(dir, EXE))
  for (const file of new Set(candidates)) {
    if (await isExecutable(file)) return { typst: file, configured }
  }
  return { typst: null, configured }
}

/** The error shown in place of a build when no `typst` executable was found. */
export function missingTypstMessage(configured) {
  const install =
    process.platform === 'win32'
      ? 'winget install Typst.Typst'
      : process.platform === 'darwin'
        ? 'brew install typst'
        : 'cargo install --locked typst-cli'
  const where = configured
    ? `“Typst executable path” (${configured}) is not a typst executable, and none was found on PATH.`
    : 'Typst was not found on PATH or in the usual install folders.'
  return `${where} Install it (${install}) or set “Typst executable path” in the plugin settings, then press Recompile.`
}
