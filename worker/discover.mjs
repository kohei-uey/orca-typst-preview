// Path helpers, `.typ` discovery in a workspace, and the main-file lookup.
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { stripCommentsAndRaw } from './project.mjs'

const SKIP_DIRS = new Set(['node_modules', 'build', 'dist', 'out', 'target', 'vendor', '__pycache__'])
const MAX_DEPTH = 6
const MAX_ENTRIES = 20000
const MAX_DOCS = 300

// Optional magic comment at the top of an included `.typ` file:
// `// !typst root = ../main.typ` or `// typst-root: ../main.typ`
const MAGIC_ROOT = /^\s*\/\/\s*(?:!\s*typst\s+root\s*=|typst-root\s*:)\s*(.+?)\s*$/im
// `#include "x.typ"`, `#import "x.typ": a`, `include("x.typ")` in code blocks.
const FILE_REF = /(?<![\w-])(?:include|import)\s*\(?\s*"([^"\n]+)"/g

const caseless = process.platform === 'win32' || process.platform === 'darwin'

/** A resolved path, case-folded where the file system ignores case: use it as a map key. */
export function pathKey(file) {
  const resolved = path.resolve(file)
  return caseless ? resolved.toLowerCase() : resolved
}

export const samePath = (a, b) => pathKey(a) === pathKey(b)

/** Whether `file` is `dir` or lies under it. */
export function inside(file, dir) {
  const f = pathKey(file)
  const d = pathKey(dir)
  return f === d || f.startsWith(d.endsWith(path.sep) ? d : d + path.sep)
}

/** Returns all `.typ` files under `root`, nearest the root first. */
export async function scanTypst(root) {
  const docs = []
  let visited = 0
  const queue = [{ dir: root, depth: 0 }]
  while (queue.length > 0 && docs.length < MAX_DOCS && visited < MAX_ENTRIES) {
    const { dir, depth } = queue.shift()
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      visited += 1
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH && !entry.name.startsWith('.') && !SKIP_DIRS.has(entry.name)) queue.push({ dir: full, depth: depth + 1 })
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.typ')) {
        docs.push(full)
      }
    }
  }
  return docs
}

const isFile = async (file) => (await stat(file).catch(() => null))?.isFile() ?? false

/** The `.typ` files `text` (the content of `file`) includes or imports; `/x` is relative to `typstRoot`. */
export function fileRefs(text, file, typstRoot) {
  const refs = []
  for (const match of stripCommentsAndRaw(text).matchAll(FILE_REF)) {
    const ref = match[1].replace(/\\/g, '/')
    if (ref.startsWith('@') || !ref.toLowerCase().endsWith('.typ')) continue
    refs.push(ref.startsWith('/') ? path.join(typstRoot, ref) : path.resolve(path.dirname(file), ref))
  }
  return refs
}

/**
 * The documents among `docs` that include or import `file`, directly or through other files,
 * and are not themselves included by any: best first (`main.typ`, then nearest to `file`).
 */
export async function findMains(file, docs, typstRoot) {
  const parents = new Map() // pathKey(child) -> parent files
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
      if (ancestors.has(key) || samePath(parent, file)) continue
      ancestors.set(key, parent)
      queue.push(parent)
    }
  }
  const all = [...ancestors.values()]
  const tops = all.filter((doc) => !parents.has(pathKey(doc)))
  const distance = (doc) => path.relative(path.dirname(file), doc).split(/[\\/]/).length
  const rank = (doc) => (path.basename(doc).toLowerCase() === 'main.typ' ? 0 : 1)
  return (tops.length > 0 ? tops : all).sort((a, b) => rank(a) - rank(b) || distance(a) - distance(b) || a.localeCompare(b))
}

/**
 * The main `.typ` file for `file`, and how it was chosen: its `// typst-root:` comment, else
 * `pinned` (a main file the user picked, or `file` itself to compile it standalone), else the
 * best of `mains` (see `findMains`), else `file`.
 */
export async function resolveRoot(file, { mains = [], pinned = null } = {}) {
  const magic = MAGIC_ROOT.exec((await readFile(file, 'utf8').catch(() => '')).slice(0, 4096))
  if (magic) {
    const target = path.resolve(path.dirname(file), magic[1].replace(/^["']|["']$/g, ''))
    if (await isFile(target)) return { root: target, via: 'comment' }
  }
  if (pinned && (samePath(pinned, file) || (await isFile(pinned)))) return { root: pinned, via: 'pinned' }
  return mains.length > 0 ? { root: mains[0], via: 'auto' } : { root: file, via: 'self' }
}
