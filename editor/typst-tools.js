// Editing aids for Typst source: hover tooltips on `@label` / `@citation`, wavy underlines for
// undefined `@keys`, and gutter folding for headings (`=`, `==`, ...) and `{ ... }` / `[ ... ]` blocks.
import { Decoration, foldService, hoverTooltip, StateEffect, ViewPlugin } from './vendor/codemirror.mjs'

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

const firstAuthor = (author) => {
  const first = (author ?? '').split(/\s+and\s+/)[0] ?? ''
  return first.includes(',') ? first.split(',')[0].trim() : first.trim().split(/\s+/).pop() ?? ''
}

const formatAuthors = (author) => {
  const names = (author ?? '').split(/\s+and\s+/).filter(Boolean)
  return names.length > 2 ? `${firstAuthor(author)} et al.` : names.map((name) => firstAuthor(name)).join(' and ')
}

function card(lines) {
  const dom = document.createElement('div')
  dom.className = 'cm-typst-hover'
  for (const [className, text] of lines) {
    if (!text) continue
    const line = document.createElement('div')
    line.className = className
    line.textContent = text
    dom.append(line)
  }
  return { dom }
}

const shortFile = (file) => String(file ?? '').split(/[\\/]/).pop()

/**
 * @param {() => any} getProject  latest `typst.project` snapshot, or null
 */
export function typstTools(getProject) {
  const projectChanged = StateEffect.define()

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
        ['title', label.context ? label.context.slice(0, 240) : `<${hit.key}>`],
        ['muted', `${shortFile(label.file)}:${label.line}`]
      ])
    } else if (citation) {
      const who = formatAuthors(citation.author)
      content = card([
        ['title', citation.title || hit.key],
        ['', [who, citation.year].filter(Boolean).join(', ')],
        ['muted', [citation.venue, citation.type].filter(Boolean).join('  ·  ')]
      ])
    } else if (bufferLabels(view.state.doc).has(hit.key)) {
      content = card([['title', `<${hit.key}>`], ['muted', 'Defined in this file.']])
    } else {
      content = card([
        ['title warn', `Undefined reference or citation: @${hit.key}`],
        ['muted', 'No matching <label> or bibliography entry found in the project.']
      ])
    }
    return { pos: line.from + hit.from, end: line.from + hit.to, above: true, create: () => content }
  })

  const undefinedMark = Decoration.mark({ class: 'cm-undefined-key' })
  function undefinedKeys(view) {
    const project = getProject()
    if (!project) return Decoration.none
    const labels = new Set((project.labels ?? []).map((entry) => entry.name))
    for (const name of bufferLabels(view.state.doc)) labels.add(name)
    const citations = new Set((project.citations ?? []).map((entry) => entry.key))
    const ranges = []
    for (const { from, to } of view.visibleRanges) {
      for (let pos = from; pos <= to; ) {
        const line = view.state.doc.lineAt(pos)
        for (const item of keysIn(line.text)) {
          if (!labels.has(item.key) && !citations.has(item.key)) {
            ranges.push(undefinedMark.range(line.from + item.from, line.from + item.to))
          }
        }
        pos = line.to + 1
      }
    }
    return Decoration.set(ranges, true)
  }

  const underline = ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.decorations = undefinedKeys(view)
      }
      update(update) {
        if (update.docChanged || update.viewportChanged || update.transactions.some((tr) => tr.effects.some((effect) => effect.is(projectChanged)))) {
          this.decorations = undefinedKeys(update.view)
        }
      }
    },
    { decorations: (plugin) => plugin.decorations }
  )

  return {
    extensions: [hover, underline, foldService.of(foldTypst)],
    projectChanged: () => projectChanged.of(null)
  }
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
