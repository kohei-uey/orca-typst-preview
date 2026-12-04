// Scans a Typst project in document order (the main `.typ` file and its `#include` files,
// honoring unsaved editor overlays) to extract the heading outline, `<label>` definitions,
// bibliography citations, project files, and body word count.
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.svg', '.gif', '.webp', '.pdf'])
const BIB_EXTS = new Set(['.bib'])
const MAX_FILES = 200
const MAX_LIST = 3000

/**
 * Replaces Typst line comments, nested block comments, and fenced raw blocks with spaces
 * while preserving line breaks so line numbers stay exact.
 */
export function stripCommentsAndRaw(text, { keepRaw = false } = {}) {
  const out = []
  let i = 0
  const len = text.length
  while (i < len) {
    const ch = text[i]
    const next = text[i + 1]

    // Escaped character
    if (ch === '\\' && i + 1 < len) {
      out.push(ch, next)
      i += 2
      continue
    }

    // Line comment `// ...` (not inside a URL like `https://`)
    if (ch === '/' && next === '/' && (i === 0 || text[i - 1] !== ':')) {
      while (i < len && text[i] !== '\n') {
        out.push(' ')
        i += 1
      }
      continue
    }

    // Nested block comment `/* ... */`
    if (ch === '/' && next === '*') {
      let depth = 1
      out.push(' ', ' ')
      i += 2
      while (i < len && depth > 0) {
        if (text[i] === '/' && text[i + 1] === '*') {
          depth += 1
          out.push(' ', ' ')
          i += 2
        } else if (text[i] === '*' && text[i + 1] === '/') {
          depth -= 1
          out.push(' ', ' ')
          i += 2
        } else {
          out.push(text[i] === '\n' ? '\n' : ' ')
          i += 1
        }
      }
      continue
    }

    // Raw fenced or inline code ```` ```...``` ```` or `` `...` ``
    if (ch === '`' && !keepRaw) {
      let ticks = 0
      while (i + ticks < len && text[i + ticks] === '`') ticks += 1
      if (ticks >= 3 || ticks === 1) {
        const fence = '`'.repeat(ticks)
        for (let k = 0; k < ticks; k += 1) out.push(' ')
        i += ticks
        const end = text.indexOf(fence, i)
        const stop = end === -1 ? len : end + ticks
        while (i < stop) {
          out.push(text[i] === '\n' ? '\n' : ' ')
          i += 1
        }
        continue
      }
    }

    out.push(ch)
    i += 1
  }
  return out.join('')
}

/** Strips Typst inline markup/labels from a heading title for clean display. */
function plainTitle(title) {
  return title
    .replace(/<[A-Za-z_][\w.:-]*>\s*$/g, '')
    .replace(/\\([\\#*_$[\]{}<>@=~`])/g, '$1')
    .replace(/[*_]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function lineAt(text, index) {
  let line = 1
  for (let i = 0; i < index; i += 1) if (text.charCodeAt(i) === 10) line += 1
  return line
}

function resolveTypstPath(rawPath, currentFile, typstRoot) {
  const cleaned = rawPath.trim()
  if (!cleaned) return null
  if (cleaned.startsWith('/')) return path.resolve(typstRoot, cleaned.slice(1))
  return path.resolve(path.dirname(currentFile), cleaned)
}

// Typst markup headings: `= Title`, `== Sub`, up to 6+ levels.
const MARKUP_HEADING = /^[ \t]*(=+)[ \t]+(.+?)\s*$/gm
// Function headings: `#heading[Title]` or `#heading(level: 2)[Title]`.
const FUNC_HEADING = /#heading(?:\(([^)]*)\))?\s*\[([^\]]+)\]/g
// `#include "path.typ"` or `#include("path.typ")`
const INCLUDE_STMT = /#include\s*(?:\(\s*)?"([^"]+)"(?:\s*\))?/g
// `#bibliography("refs.bib")` or `#bibliography(("a.bib", "b.bib"))`
const BIB_STMT = /#bibliography\s*\(([^)]+)\)/g
// `<label-name>` (excluding HTML-like tags or comparisons with spaces)
const LABEL_DEF = /(?:^|[^A-Za-z0-9_:/])<([A-Za-z_][A-Za-z0-9_.:-]*)>/g

/**
 * @param {{ root: string, rootDir: string, typstRoot?: string, overlays: Map<string, string> }} build
 */
export async function scanProject(build) {
  const typstRoot = build.typstRoot ?? build.rootDir
  const read = async (file) => build.overlays.get(file) ?? (await readFile(file, 'utf8').catch(() => null))
  const outline = []
  const labels = []
  const bibFiles = new Set()
  const visited = new Set()
  const texts = []

  async function walk(file, depth) {
    const abs = path.resolve(file)
    if (visited.has(abs) || visited.size >= MAX_FILES || depth > 12) return
    visited.add(abs)
    const raw = await read(abs)
    if (raw === null) return
    texts.push(raw)
    const text = stripCommentsAndRaw(raw)

    // Interleave headings and `#include` in document order so the outline follows the PDF.
    const events = []
    for (const match of text.matchAll(MARKUP_HEADING)) {
      events.push({ kind: 'markup-heading', index: match.index, match })
    }
    for (const match of text.matchAll(FUNC_HEADING)) {
      events.push({ kind: 'func-heading', index: match.index, match })
    }
    for (const match of text.matchAll(INCLUDE_STMT)) {
      events.push({ kind: 'include', index: match.index, match })
    }
    events.sort((a, b) => a.index - b.index)

    for (const event of events) {
      if (event.kind === 'markup-heading') {
        const level = event.match[1].length
        const title = plainTitle(event.match[2]) || '(untitled)'
        outline.push({ level, title, file: abs, line: lineAt(text, event.index) })
      } else if (event.kind === 'func-heading') {
        const args = event.match[1] ?? ''
        const levelMatch = /\blevel\s*:\s*(\d+)/.exec(args)
        const level = levelMatch ? Math.max(1, Number(levelMatch[1])) : 1
        const title = plainTitle(event.match[2]) || '(untitled)'
        outline.push({ level, title, file: abs, line: lineAt(text, event.index) })
      } else if (event.kind === 'include') {
        const target = resolveTypstPath(event.match[1], abs, typstRoot)
        if (target) await walk(target, depth + 1)
      }
    }

    for (const match of text.matchAll(LABEL_DEF)) {
      const name = match[1]
      const index = match.index + match[0].indexOf('<')
      labels.push({
        name,
        file: abs,
        line: lineAt(text, index),
        context: labelContext(text, index)
      })
    }

    for (const match of text.matchAll(BIB_STMT)) {
      for (const strMatch of match[1].matchAll(/"([^"]+)"/g)) {
        const bibPath = resolveTypstPath(strMatch[1], abs, typstRoot)
        if (bibPath) bibFiles.add(bibPath)
      }
    }
  }

  await walk(build.root, 0)

  const files = await listFiles(typstRoot)
  const ownPdf = path.relative(typstRoot, build.root.replace(/\.[^.\\/]+$/, '.pdf')).split(path.sep).join('/')
  files.images = files.images.filter((file) => file !== ownPdf)

  if (bibFiles.size === 0) {
    for (const file of files.bib) bibFiles.add(path.join(typstRoot, file))
  }

  const citations = []
  const bibFound = []
  for (const bib of bibFiles) {
    if (bib.toLowerCase().endsWith('.bib')) {
      const entries = await readBib(bib, read)
      if (entries) {
        bibFound.push(bib)
        citations.push(...entries)
      }
    }
  }

  return {
    outline,
    labels,
    citations,
    citationSources: bibFound.length,
    files,
    sources: [...visited],
    words: countWords(texts)
  }
}

async function listFiles(rootDir) {
  const typ = []
  const images = []
  const bib = []
  const queue = [{ dir: rootDir, depth: 0 }]
  let seen = 0
  while (queue.length && seen < MAX_LIST) {
    const { dir, depth } = queue.shift()
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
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
      else if (BIB_EXTS.has(ext)) bib.push(rel)
      else if (IMAGE_EXTS.has(ext)) images.push(rel)
    }
  }
  return { typ, images, bib }
}

const ACCENTS = { '`': '\u0300', "'": '\u0301', '^': '\u0302', '~': '\u0303', '=': '\u0304', u: '\u0306', '.': '\u0307', '"': '\u0308', H: '\u030b', v: '\u030c', c: '\u0327', k: '\u0328' }
const LETTERS = { i: 'ı', j: 'ȷ', ss: 'ß', o: 'ø', O: 'Ø', aa: 'å', AA: 'Å', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', l: 'ł', L: 'Ł' }

/** Normalizes BibTeX field values into plain readable text. */
export function bibText(value) {
  return value
    .replace(/\\(ss|aa|AA|ae|AE|oe|OE|[ijoOlL])(?![A-Za-z])\s*(?:\{\})?/g, (_, name) => LETTERS[name])
    .replace(/\\([`'^~=".]|[uHvck](?![A-Za-z]))\s*(?:\{\s*([A-Za-zıȷ])\s*\}|([A-Za-zıȷ]))/g, (_, accent, braced, bare) => `${(braced ?? bare).replace('ı', 'i').replace('ȷ', 'j')}${ACCENTS[accent]}`.normalize('NFC'))
    .replace(/\\([&%$#_])/g, '$1')
    .replace(/\\([A-Za-z]+)\s*/g, (_, name) => (/^(?:TeX|LaTeX|BibTeX|Typst)$/.test(name) ? name : ''))
    .replace(/[{}]/g, '')
    .replace(/~/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

async function readBib(file, read) {
  const text = await read(file)
  if (text === null || text === undefined) return null
  const entries = []
  const ENTRY = /@(\w+)\s*[{(]\s*([^,\s{}]+)\s*,/g
  for (const match of text.matchAll(ENTRY)) {
    const type = match[1].toLowerCase()
    if (type === 'comment' || type === 'string' || type === 'preamble') continue
    const start = match.index + match[0].length
    const next = text.slice(start, start + 4000).search(/\n\s*@\w+\s*[{(]/)
    const body = text.slice(start, next === -1 ? start + 4000 : start + next)
    const field = (name) => {
      const found = new RegExp(`\\b${name}\\s*=\\s*[{"]((?:[^{}"]|\\{[^{}]*\\})*)[}"]`, 'i').exec(body)
      return found ? bibText(found[1]) : ''
    }
    entries.push({
      key: match[2],
      type,
      title: field('title'),
      author: field('author'),
      year: field('year') || field('date').slice(0, 4),
      venue: field('journal') || field('journaltitle') || field('booktitle') || field('publisher') || field('school') || field('institution') || field('howpublished')
    })
  }
  return entries
}

/**
 * Describes what a `<label>` names, for hover tooltips: the heading on the same/preceding line,
 * a `#figure(..., caption: [...])` caption, or the surrounding line.
 */
export function labelContext(text, index) {
  const lineStart = text.lastIndexOf('\n', index) + 1
  const lineEnd = text.indexOf('\n', index)
  const currentLine = text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd)

  // Same-line heading: `= Introduction <sec:intro>`
  const sameLineHeading = /^[ \t]*(=+)[ \t]+(.+?)\s*$/.exec(currentLine)
  if (sameLineHeading) {
    return `heading: ${plainTitle(sameLineHeading[2])}`
  }

  // Preceding non-blank line is a heading or `#figure(..., caption: [...])`
  const before = text.slice(Math.max(0, index - 800), lineStart)
  const prevLines = before.split('\n').map((l) => l.trim()).filter(Boolean)
  const prev = prevLines[prevLines.length - 1] ?? ''
  const prevHeading = /^(=+)[ \t]+(.+?)\s*$/.exec(prev)
  if (prevHeading) {
    return `heading: ${plainTitle(prevHeading[2])}`
  }

  const figCaption = /#figure\s*\([\s\S]*?caption\s*:\s*\[([^\]]+)\]/.exec(before.slice(-600) + '\n' + currentLine)
  if (figCaption) {
    return `figure: ${plainTitle(figCaption[1])}`
  }

  return plainTitle(currentLine.replace(/<[A-Za-z_][A-Za-z0-9_.:-]*>/g, '')).slice(0, 120)
}

/** Counts words in Typst body text (skipping comments, raw blocks, math, and `#set`/`#show`/`#import` lines). */
export function countWords(texts) {
  let words = 0
  for (const raw of texts) {
    let body = stripCommentsAndRaw(raw)
    body = body
      .replace(/\$[\s\S]*?\$/g, ' ')
      .replace(/^[ \t]*#(?:set|show|import|include|let)\b.*$/gm, ' ')
      .replace(/<[A-Za-z_][A-Za-z0-9_.:-]*>/g, ' ')
      .replace(/@[A-Za-z_][A-Za-z0-9_.:-]*/g, ' ')
      .replace(/#[A-Za-z_][\w.-]*/g, ' ')
      .replace(/^[ \t]*=+[ \t]+/gm, ' ')
      .replace(/[*_`~[\]{}()\\]/g, ' ')
    // Count Latin/alphanumeric words plus individual CJK ideographs/kana so Japanese docs get a meaningful count.
    const cjk = body.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu) ?? []
    const nonCjk = body.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, ' ')
    const latin = nonCjk.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []
    words += latin.length + cjk.length
  }
  return words
}
