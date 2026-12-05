// Hover cards for `@label` / `@citation`, and gutter folding for headings.
import { foldService, hoverTooltip } from './vendor/codemirror.mjs'

const REF_OR_CITE = /(^|[^A-Za-z0-9_\\])@([A-Za-z_](?:[A-Za-z0-9_.:-]*[A-Za-z0-9_-])?)/g
const shortFile = (file) => String(file ?? '').split(/[\\/]/).pop()

function keysIn(text) {
  const found = []
  for (const m of text.replace(/(^|[^:])\/\/.*$/, '$1').matchAll(REF_OR_CITE)) {
    const start = m.index + m[1].length
    found.push({ key: m[2], from: start, to: start + 1 + m[2].length })
  }
  return found
}

function shortName(name) {
  let last
  let given
  if (name.includes(',')) [last, given = ''] = name.split(',').map((p) => p.trim())
  else {
    const words = name.split(/\s+/)
    last = words.pop()
    given = words.join(' ')
  }
  const initials = given.split(/[\s-]+/).filter(Boolean).map((p) => `${p[0]}.`)
  return [...initials, last].join(' ')
}

function formatAuthors(author) {
  const names = (author ?? '').split(/\s+and\s+/).map((n) => n.trim()).filter(Boolean)
  return names.length > 2 ? `${shortName(names[0])} et al.` : names.map(shortName).join(' and ')
}

function card(lines) {
  const dom = Object.assign(document.createElement('div'), { className: 'hover-card' })
  for (const [className, content] of lines) {
    if (!content) continue
    const line = Object.assign(document.createElement('div'), { className })
    for (const part of [content].flat()) {
      if (!part) continue
      line.append(typeof part === 'string'
        ? part
        : Object.assign(document.createElement('em'), { textContent: part.em }))
    }
    dom.append(line)
  }
  return { dom }
}

export function typstTools(getProject) {
  const hover = hoverTooltip((view, pos) => {
    const line = view.state.doc.lineAt(pos)
    const hit = keysIn(line.text).find((k) => pos >= line.from + k.from && pos <= line.from + k.to)
    if (!hit) return null
    const project = getProject() ?? {}
    const label = (project.labels ?? []).find((e) => e.name === hit.key)
    const cite = (project.citations ?? []).find((e) => e.key === hit.key)
    const escaped = hit.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const inBuf = !label && !cite && new RegExp(`(?:^|[^A-Za-z0-9_:/])<${escaped}>`).test(view.state.doc.toString())
    let content
    if (label) {
      const ctx = label.context.replace(/^(heading|figure): /, '').slice(0, 240)
      content = card([
        ['hover-card-title', hit.key],
        ['hover-card-text', ctx],
        ['hover-card-meta', `${shortFile(label.file)}:${label.line}`]
      ])
    } else if (cite) {
      const parts = [formatAuthors(cite.author), cite.title && { em: cite.title }, cite.venue, cite.year]
        .filter(Boolean)
        .flatMap((p, i) => (i ? [', ', p] : [p]))
        .concat('.')
      content = card([
        ['hover-card-title', hit.key],
        ['hover-card-text', parts],
        ['hover-card-meta', cite.file ? `${shortFile(cite.file)}:${cite.line}` : '']
      ])
    } else if (inBuf) {
      content = card([['hover-card-title', hit.key], ['hover-card-meta', 'In this file']])
    } else {
      content = card([['hover-card-title is-missing', `No label or bibliography entry @${hit.key}`]])
    }
    return { pos: line.from + hit.from, end: line.from + hit.to, above: true, create: () => content }
  })
  return [hover, foldService.of(foldTypst)]
}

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
