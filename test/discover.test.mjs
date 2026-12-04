import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileRefs, findMains, resolveRoot, scanTypst } from '../worker/discover.mjs'
import { detectTypst } from '../worker/tools.mjs'

test('scanTypst finds .typ files and skips hidden/build directories', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'otp-discover-'))
  try {
    await mkdir(path.join(dir, 'chapters'), { recursive: true })
    await mkdir(path.join(dir, 'node_modules', 'pkg'), { recursive: true })
    await mkdir(path.join(dir, '.hidden'), { recursive: true })
    await writeFile(path.join(dir, 'main.typ'), '= Main')
    await writeFile(path.join(dir, 'chapters', 'ch1.typ'), '== Ch 1')
    await writeFile(path.join(dir, 'node_modules', 'pkg', 'ignored.typ'), '= Ignored')
    await writeFile(path.join(dir, '.hidden', 'secret.typ'), '= Hidden')
    const docs = await scanTypst(dir)
    const rels = docs.map((file) => path.relative(dir, file).split(path.sep).join('/')).sort()
    assert.deepEqual(rels, ['chapters/ch1.typ', 'main.typ'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('resolveRoot follows // !typst root = ... magic comments and defaults to the file itself', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'otp-root-'))
  try {
    await mkdir(path.join(dir, 'chapters'), { recursive: true })
    const main = path.join(dir, 'main.typ')
    const ch1 = path.join(dir, 'chapters', 'ch1.typ')
    const standalone = path.join(dir, 'chapters', 'standalone.typ')
    await writeFile(main, '= Main')
    await writeFile(ch1, '// !typst root = ../main.typ\n== Chapter 1')
    await writeFile(standalone, '= Standalone')
    await writeFile(path.join(dir, 'chapters', 'ch2.typ'), '// typst-root: ../main.typ\n== Chapter 2')
    assert.deepEqual(await resolveRoot(ch1), { root: main, via: 'comment' })
    assert.deepEqual(await resolveRoot(path.join(dir, 'chapters', 'ch2.typ')), { root: main, via: 'comment' })
    assert.deepEqual(await resolveRoot(standalone), { root: standalone, via: 'self' })
    // The comment wins over a pin; a pin wins over discovery; a pin may be the file itself.
    assert.deepEqual(await resolveRoot(ch1, { pinned: standalone }), { root: main, via: 'comment' })
    assert.deepEqual(await resolveRoot(standalone, { mains: [main], pinned: standalone }), { root: standalone, via: 'pinned' })
    assert.deepEqual(await resolveRoot(standalone, { mains: [main] }), { root: main, via: 'auto' })
    assert.deepEqual(await resolveRoot(standalone, { mains: [main], pinned: path.join(dir, 'gone.typ') }), { root: main, via: 'auto' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('fileRefs reads include and import targets, skipping comments, packages and non-.typ files', () => {
  const file = path.resolve('/p/main.typ')
  const text = [
    '#include "sections/a.typ"',
    '#include("./b.typ")',
    '#import "lib\\util.typ": f',
    '#import "@preview/cetz:0.3.0"',
    '#import "/abs/c.typ"',
    '// #include "commented.typ"',
    '#{ include "d.typ" }',
    '#image("fig.png")'
  ].join('\n')
  const rels = fileRefs(text, file, path.resolve('/p')).map((ref) => path.relative(path.resolve('/p'), ref).split(path.sep).join('/'))
  assert.deepEqual(rels, ['sections/a.typ', 'b.typ', 'lib/util.typ', 'abs/c.typ', 'd.typ'])
})

test('findMains finds the top documents that include a file, transitively, preferring main.typ', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'otp-mains-'))
  try {
    await mkdir(path.join(dir, 'sections', 'deep'), { recursive: true })
    const at = (rel) => path.join(dir, ...rel.split('/'))
    await writeFile(at('main.typ'), '#include "sections/part.typ"')
    await writeFile(at('book.typ'), '#include "./sections/part.typ"')
    await writeFile(at('sections/part.typ'), '#include "deep/leaf.typ"')
    await writeFile(at('sections/deep/leaf.typ'), 'Leaf')
    await writeFile(at('sections/alone.typ'), 'Alone')
    await writeFile(at('cycle-a.typ'), '#include "cycle-b.typ"')
    await writeFile(at('cycle-b.typ'), '#include "cycle-a.typ"')
    const docs = await scanTypst(dir)
    assert.deepEqual(await findMains(at('sections/deep/leaf.typ'), docs, dir), [at('main.typ'), at('book.typ')])
    assert.deepEqual(await findMains(at('sections/part.typ'), docs, dir), [at('main.typ'), at('book.typ')])
    assert.deepEqual(await findMains(at('sections/alone.typ'), docs, dir), [])
    assert.deepEqual(await findMains(at('main.typ'), docs, dir), [])
    assert.deepEqual(await findMains(at('cycle-a.typ'), docs, dir), [at('cycle-b.typ')])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('detectTypst finds typst when installed and accepts explicit executable path', async () => {
  const found = await detectTypst('')
  if (found.typst) {
    const direct = await detectTypst(found.typst)
    assert.equal(direct.typst, found.typst)
    const byDir = await detectTypst(path.dirname(found.typst))
    assert.ok(byDir.typst)
  }
})
