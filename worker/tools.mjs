// Finds the `typst` executable, checking user-configured path, PATH, and standard install dirs.
import { access, constants, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const isWin = process.platform === 'win32'
const home = os.homedir()
const EXE = isWin ? 'typst.exe' : 'typst'

function knownBinDirs() {
  const cargo = path.join(process.env.CARGO_HOME ?? path.join(home, '.cargo'), 'bin')
  if (isWin) {
    const local = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local')
    const prog = process.env.ProgramData ?? 'C:\\ProgramData'
    return [
      path.join(local, 'Microsoft', 'WinGet', 'Links'),
      path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'WinGet', 'Links'),
      cargo,
      path.join(process.env.SCOOP ?? path.join(home, 'scoop'), 'shims'),
      path.join(process.env.SCOOP_GLOBAL ?? path.join(prog, 'scoop'), 'shims'),
      path.join(prog, 'chocolatey', 'bin')
    ]
  }
  return [
    '/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin', cargo,
    path.join(home, '.local', 'bin'), '/usr/bin', '/snap/bin',
    path.join(home, '.nix-profile', 'bin'), '/run/current-system/sw/bin'
  ]
}

async function isExecutable(file) {
  try {
    if (!(await stat(file)).isFile()) return false
    if (!isWin) await access(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export async function detectTypst(typstPath = '') {
  const configured = String(typstPath ?? '').trim()
  const candidates = []
  if (configured) {
    const given = configured.startsWith('~') ? path.join(home, configured.slice(1)) : configured
    candidates.push(given, path.join(given, EXE))
    if (isWin && !path.extname(given)) candidates.push(`${given}.exe`)
  }
  const pathDirs = String(process.env.PATH ?? process.env.Path ?? '')
    .split(path.delimiter)
    .filter(Boolean)
  for (const dir of [...pathDirs, ...knownBinDirs()]) candidates.push(path.join(dir, EXE))
  for (const file of new Set(candidates)) {
    if (await isExecutable(file)) return { typst: file, configured }
  }
  return { typst: null, configured }
}

export function installCommand() {
  if (isWin) return 'winget install Typst.Typst'
  return process.platform === 'darwin' ? 'brew install typst' : 'cargo install --locked typst-cli'
}

export function missingTypstMessage(configured) {
  const where = configured
    ? `Typst not found at “${configured}” or on PATH.`
    : 'Typst not found.'
  return `${where} Install it (${installCommand()}) or set “Typst executable path”`
    + ' in the plugin settings, then choose Recompile.'
}
