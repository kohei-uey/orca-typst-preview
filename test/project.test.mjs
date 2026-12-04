import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { test } from 'node:test'
import { bibText, countWords, labelContext, scanProject, stripCommentsAndRaw } from '../worker/project.mjs'

const rootDir = fileURLToPath(new URL('./fixtures/project/', import.meta.url))
const root = path.join(rootDir, 'main.typ')

test('scans Typst headings and #include files in document order', async () => {
  const project = await scanProject({ root, rootDir, overlays: new Map() })
  assert.deepEqual(
    project.outline.map((entry) => [entry.level, entry.title]),
    [
      [1, 'Introduction'],
      [2, 'Method']
    ]
  )
  assert.equal(path.basename(project.outline[1].file), 'chapter.typ')
  assert.deepEqual(project.labels.map((label) => label.name).sort(), ['fig:plot', 'sec:intro', 'sec:method'])
  assert.equal(project.citationSources, 1)
})

test('extracts label contexts for headings and figures', async () => {
  const project = await scanProject({ root, rootDir, overlays: new Map() })
  const byName = Object.fromEntries(project.labels.map((label) => [label.name, label.context]))
  assert.equal(byName['sec:intro'], 'heading: Introduction')
  assert.equal(byName['fig:plot'], 'figure: A plot of results')
  assert.equal(byName['sec:method'], 'heading: Method')
})

test('reads bibliography entries from referenced .bib files', async () => {
  const project = await scanProject({ root, rootDir, overlays: new Map() })
  const knuth = project.citations.find((entry) => entry.key === 'knuth1984')
  assert.equal(knuth.year, '1984')
  assert.equal(knuth.venue, 'Addison-Wesley')
  assert.equal(knuth.title, 'The TeXbook')
  const lamport = project.citations.find((entry) => entry.key === 'lamport1986')
  assert.equal(lamport.venue, 'Journal of Examples')
})

test('unsaved overlays replace files on disk during project scan', async () => {
  const chapter = path.join(rootDir, 'chapter.typ')
  const overlays = new Map([[chapter, '=== Rewritten Subsection <sec:new>\n#heading(level: 4)[Deep]\n']])
  const project = await scanProject({ root, rootDir, overlays })
  assert.deepEqual(
    project.outline.map((entry) => [entry.level, entry.title]),
    [
      [1, 'Introduction'],
      [3, 'Rewritten Subsection'],
      [4, 'Deep']
    ]
  )
})

test('strips line comments, nested block comments and raw code blocks while keeping line counts', () => {
  const src = [
    '= Real Heading',
    '// = Commented Heading',
    '/* outer /* nested = Fake */ still comment */',
    '```typst',
    '= Heading Inside Raw Block',
    '```',
    '== Second Real Heading'
  ].join('\n')
  const stripped = stripCommentsAndRaw(src)
  assert.equal(stripped.split('\n').length, src.split('\n').length)
  assert.ok(!stripped.includes('Commented Heading'))
  assert.ok(!stripped.includes('Fake'))
  assert.ok(!stripped.includes('Heading Inside Raw Block'))
  assert.ok(stripped.includes('Second Real Heading'))
})

test('labelContext handles heading on preceding line', () => {
  const text = '== Results\n<sec:results>\nSome text.'
  assert.equal(labelContext(text, text.indexOf('<sec:results>')), 'heading: Results')
})

test('word count skips comments, math, and #set rules, and counts Japanese text', () => {
  const text = [
    '#set text(size: 11pt)',
    '// ignored comment words',
    '= Title',
    'One two three $x + y$ four.',
    '日本語テスト'
  ].join('\n')
  // Title(1) + One(2) + two(3) + three(4) + four(5) + 日本語テスト(6 chars) = 11
  assert.equal(countWords([text]), 11)
})

test('bibText normalizes TeX accents in .bib files', () => {
  assert.equal(bibText("Th{\\'e}orie analytique de la chaleur"), 'Théorie analytique de la chaleur')
  assert.equal(bibText('Erd\\H{o}s and G{\\"o}del'), 'Erdős and Gödel')
})
