// Editing aids for Typst source: hover cards on `@label` / `@citation`, and gutter folding for
// headings (`=`, `==`, ...).
import { foldService, hoverTooltip } from './vendor/codemirror.mjs'

const REF_OR_CITE = /(^|[^A-Za-z0-9_\\])@([A-Za-z_](?:[A-Za-z0-9_.:-]*[A-Za-z0-9_-])?)/g

/** Every `@key` reference in a single line (outside line comments). */
function keysIn(text) {
  const clean = text.replace(/(^|[^:])\/\/.*$/, '$1')
  const found = []
  for (const match of clean.matchAll(REF_OR_CITE)) {
    const start = match.index + match[1].length
    const key = match[2]
    found.push({ key, from: start, to: start + 1 + key.length })
  }
  return found
}

/** `<label>` definitions present in the current buffer. */
function bufferLabels(doc) {
  const labels = new Set()
  for (const match of doc.toString().matchAll(/(?:^|[^A-Za-z0-9_:/])<([A-Za-z_][A-Za-z0-9_.:-]*)>/g)) {
    labels.add(match[1])
  }
  return labels
}

/** "Fourier, Joseph" or "Joseph Fourier" → "J. Fourier". */
const shortName = (name) => {
  let last
  let given
  if (name.includes(',')) {
    ;[last, given = ''] = name.split(',').map((part) => part.trim())
  } else {
    const words = name.split(/\s+/)
    last = words.pop()
    given = words.join(' ')
  }
  const initials = given.split(/[\s-]+/).filter(Boolean).map((part) => `${part[0]}.`)
  return [...initials, last].join(' ')
}

const formatAuthors = (author) => {
  const names = (author ?? '').split(/\s+and\s+/).map((name) => name.trim()).filter(Boolean)
  return names.length > 2 ? `${shortName(names[0])} et al.` : names.map(shortName).join(' and ')
}

/** A card of lines; a line's content is text, or a list of text and `{ em }` parts. */
function card(lines) {
  const dom = document.createElement('div')
  dom.className = 'hover-card'
  for (const [className, content] of lines) {
    if (!content) continue
    const line = document.createElement('div')
    line.className = className
    for (const part of [content].flat()) {
      if (!part) continue
      if (typeof part === 'string') line.append(part)
      else line.append(Object.assign(document.createElement('em'), { textContent: part.em }))
    }
    dom.append(line)
  }
  return { dom }
}

const shortFile = (file) => String(file ?? '').split(/[\\/]/).pop()

/**
 * @param {() => any} getProject  latest `typst.project` snapshot, or null
 */
export function typstTools(getProject) {
  const hover = hoverTooltip((view, pos) => {
    const line = view.state.doc.lineAt(pos)
    const hit = keysIn(line.text).find((key) => pos >= line.from + key.from && pos <= line.from + key.to)
    if (!hit) return null
    const project = getProject() ?? {}
    const label = (project.labels ?? []).find((entry) => entry.name === hit.key)
    const citation = (project.citations ?? []).find((entry) => entry.key === hit.key)
    let content
    if (label) {
      content = card([
        ['hover-card-title', hit.key],
        ['hover-card-text', label.context.replace(/^(heading|figure): /, '').slice(0, 240)],
        ['hover-card-meta', `${shortFile(label.file)}:${label.line}`]
      ])
    } else if (citation) {
      const who = formatAuthors(citation.author)
      content = card([
        ['hover-card-title', hit.key],
        ['hover-card-text', [who, citation.title && { em: citation.title }, citation.venue, citation.year].filter(Boolean).flatMap((part, i) => (i ? [', ', part] : [part])).concat('.')],
        ['hover-card-meta', citation.file ? `${shortFile(citation.file)}:${citation.line}` : '']
      ])
    } else if (bufferLabels(view.state.doc).has(hit.key)) {
      content = card([['hover-card-title', hit.key], ['hover-card-meta', 'In this file']])
    } else {
      content = card([['hover-card-title is-missing', `No label or bibliography entry @${hit.key}`]])
    }
    return { pos: line.from + hit.from, end: line.from + hit.to, above: true, create: () => content }
  })

  return [hover, foldService.of(foldTypst)]
}

/** Folds Typst headings (`=`, `==`, ...) down to the next heading of the same or higher level. */
function foldTypst(state, lineStart) {
  const line = state.doc.lineAt(lineStart)
  const heading = /^[ \t]*(=+)[ \t]+\S/.exec(line.text)
  if (!heading) return null
  const rank = heading[1].length
  const limit = Math.min(state.doc.lines, line.number + 20000)
  let last = line.number
  for (let n = line.number + 1; n <= limit; n += 1) {
    const next = /^[ \t]*(=+)[ \t]+\S/.exec(state.doc.line(n).text)
    if (next && next[1].length <= rank) break
    last = n
  }
  while (last > line.number && !state.doc.line(last).text.trim()) last -= 1
  return last > line.number ? { from: line.to, to: state.doc.line(last).to } : null
}
