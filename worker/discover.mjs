// Path helpers, `.typ` discovery in a workspace, and main-file lookup.
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { stripCommentsAndRaw } from './project.mjs'

const SKIP_DIRS = new Set([
  'node_modules', 'build', 'dist', 'out', 'target', 'vendor', '__pycache__'
])
const MAGIC_ROOT = /^\s*\/\/\s*typst-root\s*:\s*(.+?)\s*$/im
const FILE_REF = /(?<![\w-])(?:include|import)\s*\(?\s*"([^"\n]+)"/g
const caseless = process.platform === 'win32' || process.platform === 'darwin'

export function pathKey(file) {
  const resolved = path.resolve(file)
  return caseless ? resolved.toLowerCase() : resolved
}

export const samePath = (a, b) => pathKey(a) === pathKey(b)

export function inside(file, dir) {
  const f = pathKey(file)
  const d = pathKey(dir)
  return f === d || f.startsWith(d.endsWith(path.sep) ? d : d + path.sep)
}

export async function scanTypst(root) {
  const docs = []
  let visited = 0
  const queue = [{ dir: root, depth: 0 }]
  while (queue.length > 0 && docs.length < 300 && visited < 20000) {
    const { dir, depth } = queue.shift()
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      visited += 1
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < 6 && !entry.name.startsWith('.') && !SKIP_DIRS.has(entry.name)) {
          queue.push({ dir: full, depth: depth + 1 })
        }
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.typ')) {
        docs.push(full)
      }
    }
  }
  return docs
}

const isFile = async (file) => (await stat(file).catch(() => null))?.isFile() ?? false

export function fileRefs(text, file, typstRoot) {
  const refs = []
  for (const match of stripCommentsAndRaw(text).matchAll(FILE_REF)) {
    const ref = match[1].replace(/\\/g, '/')
    if (ref.startsWith('@') || !ref.toLowerCase().endsWith('.typ')) continue
    refs.push(ref.startsWith('/') ? path.join(typstRoot, ref) : path.resolve(path.dirname(file), ref))
  }
  return refs
}

export async function findMains(file, docs, typstRoot) {
  const parents = new Map()
  for (const doc of docs) {
    const text = await readFile(doc, 'utf8').catch(() => '')
    for (const ref of fileRefs(text, doc, typstRoot)) {
      const key = pathKey(ref)
      if (!parents.has(key)) parents.set(key, [])
      parents.get(key).push(doc)
    }
  }
  const ancestors = new Map()
  const queue = [file]
  while (queue.length > 0) {
    for (const parent of parents.get(pathKey(queue.shift())) ?? []) {
      const key = pathKey(parent)
      if (!ancestors.has(key) && !samePath(parent, file)) {
        ancestors.set(key, parent)
        queue.push(parent)
      }
    }
  }
  const all = [...ancestors.values()]
  const tops = all.filter((doc) => !parents.has(pathKey(doc)))
  const dist = (doc) => path.relative(path.dirname(file), doc).split(/[\\/]/).length
  const rank = (doc) => (path.basename(doc).toLowerCase() === 'main.typ' ? 0 : 1)
  return (tops.length > 0 ? tops : all).sort(
    (a, b) => rank(a) - rank(b) || dist(a) - dist(b) || a.localeCompare(b)
  )
}

export async function resolveRoot(file, { mains = [], pinned = null } = {}) {
  const head = (await readFile(file, 'utf8').catch(() => '')).slice(0, 4096)
  const magic = MAGIC_ROOT.exec(head)
  if (magic) {
    const target = path.resolve(path.dirname(file), magic[1].replace(/^["']|["']$/g, ''))
    if (await isFile(target)) return { root: target, via: 'comment' }
  }
  if (pinned && (samePath(pinned, file) || (await isFile(pinned)))) {
    return { root: pinned, via: 'pinned' }
  }
  return mains.length > 0 ? { root: mains[0], via: 'auto' } : { root: file, via: 'self' }
}
