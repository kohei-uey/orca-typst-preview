// Scans a Typst project in document order for outline headings, labels, citations, and files.
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.svg', '.gif', '.webp', '.pdf'])
const MARKUP_HEADING = /^[ \t]*(=+)[ \t]+(.+?)\s*$/gm
const FUNC_HEADING = /#heading(?:\(([^)]*)\))?\s*\[([^\]]+)\]/g
const INCLUDE_STMT = /#include\s*(?:\(\s*)?"([^"]+)"(?:\s*\))?/g
const BIB_STMT = /#bibliography\s*\(([^)]+)\)/g
const LABEL_DEF = /(?:^|[^A-Za-z0-9_:/])<([A-Za-z_][A-Za-z0-9_.:-]*)>/g
const ACCENTS = {
  '`': '\u0300', "'": '\u0301', '^': '\u0302', '~': '\u0303', '=': '\u0304',
  u: '\u0306', '.': '\u0307', '"': '\u0308', H: '\u030b', v: '\u030c', c: '\u0327', k: '\u0328'
}
const LETTERS = {
  i: 'ı', j: 'ȷ', ss: 'ß', o: 'ø', O: 'Ø', aa: 'å', AA: 'Å',
  ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', l: 'ł', L: 'Ł'
}

/** Replaces comments and raw blocks with spaces while preserving line breaks. */
export function stripCommentsAndRaw(text, { keepRaw = false } = {}) {
  const out = []
  const blank = (from, to) => {
    for (let k = from; k < to; k += 1) out.push(text[k] === '\n' ? '\n' : ' ')
  }
  for (let i = 0; i < text.length;) {
    const ch = text[i]
    const next = text[i + 1]
    if (ch === '\\' && i + 1 < text.length) {
      out.push(ch, next)
      i += 2
      continue
    }
    if (ch === '/' && next === '/' && (i === 0 || text[i - 1] !== ':')) {
      const nl = text.indexOf('\n', i)
      const end = nl === -1 ? text.length : nl
      blank(i, end)
      i = end
      continue
    }
    if (ch === '/' && next === '*') {
      let depth = 1
      const start = i
      i += 2
      while (i < text.length && depth > 0) {
        if (text[i] === '/' && text[i + 1] === '*') { depth += 1; i += 2 }
        else if (text[i] === '*' && text[i + 1] === '/') { depth -= 1; i += 2 }
        else i += 1
      }
      blank(start, i)
      continue
    }
    if (ch === '`' && !keepRaw) {
      let ticks = 0
      while (text[i + ticks] === '`') ticks += 1
      if (ticks >= 3 || ticks === 1) {
        const end = text.indexOf('`'.repeat(ticks), i + ticks)
        const stop = end === -1 ? text.length : end + ticks
        blank(i, stop)
        i = stop
        continue
      }
    }
    out.push(ch)
    i += 1
  }
  return out.join('')
}

const plainTitle = (title) =>
  title
    .replace(/<[A-Za-z_][\w.:-]*>\s*$/g, '')
    .replace(/\\([\\#*_$[\]{}<>@=~`])/g, '$1')
    .replace(/[*_]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

function lineAt(text, index) {
  let line = 1
  for (let i = 0; i < index; i += 1) if (text.charCodeAt(i) === 10) line += 1
  return line
}

function resolveTypstPath(rawPath, currentFile, typstRoot) {
  const cleaned = rawPath.trim()
  if (!cleaned) return null
  return cleaned.startsWith('/')
    ? path.resolve(typstRoot, cleaned.slice(1))
    : path.resolve(path.dirname(currentFile), cleaned)
}

export async function scanProject(build) {
  const typstRoot = build.typstRoot ?? build.projectDir ?? build.rootDir
  const read = async (file) => build.overlays.get(file) ?? (await readFile(file, 'utf8').catch(() => null))
  const outline = []
  const labels = []
  const bibFiles = new Set()
  const visited = new Set()

  async function walk(file, depth) {
    const abs = path.resolve(file)
    if (visited.has(abs) || visited.size >= 200 || depth > 12) return
    visited.add(abs)
    const raw = await read(abs)
    if (raw === null) return
    const text = stripCommentsAndRaw(raw)
    const events = [
      ...[...text.matchAll(MARKUP_HEADING)].map((m) => ({ kind: 'm', index: m.index, m })),
      ...[...text.matchAll(FUNC_HEADING)].map((m) => ({ kind: 'f', index: m.index, m })),
      ...[...text.matchAll(INCLUDE_STMT)].map((m) => ({ kind: 'i', index: m.index, m }))
    ].sort((a, b) => a.index - b.index)

    for (const { kind, index, m } of events) {
      if (kind === 'i') {
        const target = resolveTypstPath(m[1], abs, typstRoot)
        if (target) await walk(target, depth + 1)
      } else {
        const lvl = kind === 'm' ? m[1].length : Math.max(1, Number(/\blevel\s*:\s*(\d+)/.exec(m[1] ?? '')?.[1] ?? 1))
        outline.push({ level: lvl, title: plainTitle(m[2]) || '(untitled)', file: abs, line: lineAt(text, index) })
      }
    }
    for (const m of text.matchAll(LABEL_DEF)) {
      const index = m.index + m[0].indexOf('<')
      labels.push({ name: m[1], file: abs, line: lineAt(text, index), context: labelContext(text, index) })
    }
    for (const m of text.matchAll(BIB_STMT)) {
      for (const s of m[1].matchAll(/"([^"]+)"/g)) {
        const bibPath = resolveTypstPath(s[1], abs, typstRoot)
        if (bibPath) bibFiles.add(bibPath)
      }
    }
  }

  await walk(build.root, 0)
  const files = await listFiles(typstRoot)
  const ownPdf = path.relative(typstRoot, build.root.replace(/\.[^.\\/]+$/, '.pdf')).split(path.sep).join('/')
  files.images = files.images.filter((f) => f !== ownPdf)
  if (bibFiles.size === 0) for (const f of files.bib) bibFiles.add(path.join(typstRoot, f))

  const citations = []
  const bibFound = []
  for (const bib of bibFiles) {
    if (!bib.toLowerCase().endsWith('.bib')) continue
    const entries = await readBib(bib, read)
    if (entries) {
      bibFound.push(bib)
      citations.push(...entries)
    }
  }
  return { outline, labels, citations, citationSources: bibFound.length, files, sources: [...visited] }
}

async function listFiles(rootDir) {
  const typ = []
  const images = []
  const bib = []
  const queue = [{ dir: rootDir, depth: 0 }]
  for (let seen = 0; queue.length && seen < 3000;) {
    const { dir, depth } = queue.shift()
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      seen += 1
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < 4) queue.push({ dir: full, depth: depth + 1 })
        continue
      }
      const rel = path.relative(rootDir, full).split(path.sep).join('/')
      const ext = path.extname(entry.name).toLowerCase()
      if (ext === '.typ') typ.push(rel)
      else if (ext === '.bib') bib.push(rel)
      else if (IMAGE_EXTS.has(ext)) images.push(rel)
    }
  }
  return { typ, images, bib }
}

/** Normalizes BibTeX field values into plain readable text. */
export const bibText = (value) =>
  value
    .replace(/\\(ss|aa|AA|ae|AE|oe|OE|[ijoOlL])(?![A-Za-z])\s*(?:\{\})?/g, (_, n) => LETTERS[n])
    .replace(
      /\\([`'^~=".]|[uHvck](?![A-Za-z]))\s*(?:\{\s*([A-Za-zıȷ])\s*\}|([A-Za-zıȷ]))/g,
      (_, a, b, c) => `${(b ?? c).replace('ı', 'i').replace('ȷ', 'j')}${ACCENTS[a]}`.normalize('NFC')
    )
    .replace(/\\([&%$#_])/g, '$1')
    .replace(/\\([A-Za-z]+)\s*/g, (_, n) => (/^(?:TeX|LaTeX|BibTeX|Typst)$/.test(n) ? n : ''))
    .replace(/[{}]/g, '')
    .replace(/~/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

async function readBib(file, read) {
  const text = await read(file)
  if (text === null || text === undefined) return null
  const entries = []
  for (const m of text.matchAll(/@(\w+)\s*[{(]\s*([^,\s{}]+)\s*,/g)) {
    const type = m[1].toLowerCase()
    if (type === 'comment' || type === 'string' || type === 'preamble') continue
    const start = m.index + m[0].length
    const next = text.slice(start, start + 4000).search(/\n\s*@\w+\s*[{(]/)
    const body = text.slice(start, next === -1 ? start + 4000 : start + next)
    const field = (name) => {
      const found = new RegExp(`\\b${name}\\s*=\\s*[{"]((?:[^{}"]|\\{[^{}]*\\})*)[}"]`, 'i').exec(body)
      return found ? bibText(found[1]) : ''
    }
    const venue = field('journal') || field('journaltitle') || field('booktitle')
      || field('publisher') || field('school') || field('institution') || field('howpublished')
    entries.push({
      key: m[2],
      file,
      line: lineAt(text, m.index),
      type,
      title: field('title'),
      author: field('author'),
      year: field('year') || field('date').slice(0, 4),
      venue
    })
  }
  return entries
}

export function labelContext(text, index) {
  const lineStart = text.lastIndexOf('\n', index) + 1
  const lineEnd = text.indexOf('\n', index)
  const currentLine = text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd)
  const sameLine = /^[ \t]*(=+)[ \t]+(.+?)\s*$/.exec(currentLine)
  if (sameLine) return `heading: ${plainTitle(sameLine[2])}`
  const before = text.slice(Math.max(0, index - 800), lineStart)
  const prev = before.split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? ''
  const prevHeading = /^(=+)[ \t]+(.+?)\s*$/.exec(prev)
  if (prevHeading) return `heading: ${plainTitle(prevHeading[2])}`
  const fig = /#figure\s*\([\s\S]*?caption\s*:\s*\[([^\]]+)\]/.exec(`${before.slice(-600)}\n${currentLine}`)
  if (fig) return `figure: ${plainTitle(fig[1])}`
  return plainTitle(currentLine.replace(/<[A-Za-z_][A-Za-z0-9_.:-]*>/g, '')).slice(0, 120)
}
