// End-to-end `typst watch` tests using the `typst` CLI installed on this machine; skipped if missing.
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { findMains, scanTypst } from '../worker/discover.mjs'
import { detectTypst } from '../worker/tools.mjs'
import { startWatch } from '../worker/watch.mjs'

const info = await detectTypst('')
const skip = info.typst ? false : 'typst is not installed'
const work = await mkdtemp(path.join(os.tmpdir(), 'typst-preview-test-'))
after(() => rm(work, { recursive: true, force: true }))

function watchSession(options) {
  const results = []
  let resolveNext = null
  const nextResult = () =>
    results.length > 0
      ? Promise.resolve(results.shift())
      : new Promise((resolve) => {
          resolveNext = resolve
        })
  const ready = startWatch({
    ...options,
    typst: info.typst,
    onCompiling() {},
    onResult(result) {
      if (resolveNext) {
        const resolve = resolveNext
        resolveNext = null
        resolve(result)
      } else {
        results.push(result)
      }
    },
    onExit() {}
  })
  return { ready, nextResult }
}

test('compiles a multi-file Typst project to PDF', { skip }, async () => {
  const rootDir = path.join(work, 'project')
  const outDir = path.join(work, 'out')
  await cp(new URL('./fixtures/project/', import.meta.url), rootDir, { recursive: true })
  const root = path.join(rootDir, 'main.typ')
  const { ready, nextResult } = watchSession({ root, typstRoot: rootDir, outDir })
  const watch = await ready
  try {
    const result = await nextResult()
    assert.equal(result.ok, true, result.logTail)
    assert.equal(result.produced, true)
    const pdfStat = await stat(path.join(outDir, 'main.pdf'))
    assert.ok(pdfStat.size > 1000)
    const header = (await readFile(result.pdfPath)).subarray(0, 5).toString('ascii')
    assert.equal(header, '%PDF-')
  } finally {
    await watch.stop()
  }
})

test('handles Unicode filenames, spaces, Japanese text, and multi-page output on Windows', { skip }, async () => {
  const uniDir = path.join(work, '日本語 ドキュメント')
  const uniSub = path.join(uniDir, '第2章 フォルダ')
  const uniOut = path.join(work, '日本語 出力')
  await mkdir(uniSub, { recursive: true })
  await writeFile(
    path.join(uniSub, '本文.typ'),
    '= 第2章 検証\n\n日本語のテキストと数式 $E = m c^2$ のテストです。\n',
    'utf8'
  )
  const uniMain = path.join(uniDir, 'レポート 2026.typ')
  await writeFile(
    uniMain,
    [
      '#set page(paper: "a4")',
      '= タイトル：Typst プレビュー',
      '',
      '1ページ目の内容です。',
      '#pagebreak()',
      '#include "第2章 フォルダ/本文.typ"'
    ].join('\n'),
    'utf8'
  )

  const { ready, nextResult } = watchSession({ root: uniMain, typstRoot: uniDir, outDir: uniOut })
  const watch = await ready
  try {
    const result = await nextResult()
    assert.equal(result.ok, true, result.logTail)
    assert.equal(result.produced, true)
    const pdfBytes = await readFile(result.pdfPath)
    assert.equal(pdfBytes.subarray(0, 5).toString('ascii'), '%PDF-')
    const pdfLatin = pdfBytes.toString('latin1')
    assert.match(pdfLatin, /\/Count\s+2\b/, 'expected a 2-page PDF')
  } finally {
    await watch.stop()
  }
})

test('compiles examples/demo/main.typ cleanly to PDF', { skip }, async () => {
  const demoDir = path.resolve('examples/demo')
  const demoMain = path.join(demoDir, 'main.typ')
  const demoOut = path.join(work, 'demo-out')
  const { ready, nextResult } = watchSession({ root: demoMain, typstRoot: demoDir, outDir: demoOut })
  const watch = await ready
  try {
    const result = await nextResult()
    assert.equal(result.ok, true, result.logTail)
    assert.equal(result.produced, true)
    assert.ok((await stat(result.pdfPath)).size > 5000)
  } finally {
    await watch.stop()
  }
})

test('a subfile compiles through its main file and preserves the last good PDF on error', { skip }, async () => {
  const dir = path.join(work, 'multi')
  const outDir = path.join(work, 'multi-out')
  await cp(new URL('./fixtures/multi/', import.meta.url), dir, { recursive: true })
  const part = path.join(dir, 'sections', 'part.typ')
  const [main] = await findMains(part, await scanTypst(dir), dir)
  assert.equal(main, path.join(dir, 'main.typ'))

  const { ready, nextResult } = watchSession({ root: main, typstRoot: dir, outDir })
  const watch = await ready
  try {
    const saved = await nextResult()
    assert.equal(saved.ok, true, saved.logTail)
    const lastGood = await readFile(saved.pdfPath)

    const original = await readFile(part, 'utf8')
    await writeFile(part, `${original}\n#let = 1\n`)
    const broken = await nextResult()
    assert.equal(broken.produced, false)
    const error = broken.issues.find((issue) => issue.severity === 'error')
    assert.ok(error, broken.logTail)
    assert.equal(error.file, 'sections/part.typ')
    assert.equal(error.line, 5)
    assert.deepEqual(await readFile(path.join(outDir, 'main.pdf')), lastGood)
  } finally {
    await watch.stop()
  }
})
