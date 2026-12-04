import assert from 'node:assert/strict'
import { test } from 'node:test'
import { typstCompletions } from '../editor/completions.js'

function contextFor(text, explicit = false) {
  return {
    explicit,
    pos: text.length,
    state: { doc: { toString: () => text } },
    matchBefore(pattern) {
      const lineStart = text.lastIndexOf('\n') + 1
      const line = text.slice(lineStart)
      const anchored = new RegExp(`(?:${pattern.source})$`, pattern.flags)
      const match = anchored.exec(line)
      return match ? { from: lineStart + match.index, to: text.length, text: match[0] } : null
    }
  }
}

const project = {
  labels: [{ name: 'fig:plot', context: 'figure: A plot', file: '/p/main.typ', line: 3 }],
  citations: [{ key: 'knuth1984', author: 'Knuth, Donald E.', year: '1984', title: 'The TeXbook', venue: 'Addison-Wesley' }],
  files: { typ: ['chapter.typ'], images: ['plot.png'], bib: ['refs.bib'] }
}
const complete = (text, explicit = false) => typstCompletions(() => project)(contextFor(text, explicit))
const labels = (result) => result?.options.map((option) => option.label) ?? []

test('offers Typst # functions and snippets', () => {
  assert.ok(labels(complete('#fig')).includes('#figure'))
  assert.ok(labels(complete('#set')).includes('#set'))
  assert.ok(labels(complete('#', true)).includes('#bibliography'))
})

test('offers @ references for labels and citations with metadata', () => {
  const result = complete('See @kn')
  const cite = result.options.find((opt) => opt.label === '@knuth1984')
  assert.ok(cite)
  assert.equal(cite.detail, 'Knuth 1984')
  assert.equal(cite.info, 'The TeXbook\nAddison-Wesley')
  assert.ok(labels(complete('See @fi')).includes('@fig:plot'))
  // Labels defined only in the current buffer are offered too.
  assert.ok(labels(complete('= Local <sec:local>\nSee @sec')).includes('@sec:local'))
})

test('offers project files for #image, #include, #import and #bibliography', () => {
  assert.ok(labels(complete('#image("')).includes('plot.png'))
  assert.ok(labels(complete('#include "')).includes('chapter.typ'))
  assert.ok(labels(complete('#import("')).includes('chapter.typ'))
  assert.ok(labels(complete('#bibliography("')).includes('refs.bib'))
})
