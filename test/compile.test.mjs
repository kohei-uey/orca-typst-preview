// End-to-end compilation tests using the `typst` CLI installed on this machine; skipped if missing.
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { compileDocument } from '../worker/compile.mjs'
import { findMains, scanTypst } from '../worker/discover.mjs'
import { detectTypst } from '../worker/tools.mjs'

const info = await detectTypst('')
const skip = info.typst ? false : 'typst is not installed'
const work = await mkdtemp(path.join(os.tmpdir(), 'typst-preview-test-'))
after(() => rm(work, { recursive: true, force: true }))

const rootDir = path.join(work, 'project')
const outDir = path.join(work, 'out')
const overlayDir = path.join(work, 'overlay')
const root = path.join(rootDir, 'main.typ')
await cp(new URL('./fixtures/project/', import.meta.url), rootDir, { recursive: true })

const build = (extra = {}) =>
  compileDocument({
    root,
    typstRoot: rootDir,
    typst: info.typst,
    outDir,
    overlayDir,
    ...extra
  })

test('compiles a multi-file Typst project to PDF', { skip }, async () => {
  const result = await build()
  assert.equal(result.ok, true, result.logTail)
  assert.equal(result.produced, true)
  const pdfStat = await stat(path.join(outDir, 'main.pdf'))
  assert.ok(pdfStat.size > 1000)
  const header = (await readFile(result.pdfPath)).subarray(0, 5).toString('ascii')
  assert.equal(header, '%PDF-')
})

test('unsaved overlays build cleanly without modifying project files and map errors back to project paths', { skip }, async () => {
  const chapterPath = path.join(rootDir, 'chapter.typ')
  const original = await readFile(chapterPath, 'utf8')
  const overlays = new Map([[chapterPath, `${original}\n#undefined_helper()\n`]])

  // First ensure a valid PDF exists in outDir.
  const good = await build()
  assert.equal(good.ok, true)
  const beforeBytes = await readFile(path.join(outDir, 'main.pdf'))

  // Now compile with a syntax/variable error in the unsaved overlay.
  const bad = await build({ overlays })
  assert.equal(bad.ok, false)
  assert.equal(bad.produced, false)
  const err = bad.issues.find((i) => i.severity === 'error')
  assert.ok(err, bad.logTail)
  assert.equal(err.file, 'chapter.typ')
  assert.equal(err.line, 5)

  // The project file on disk was untouched, and the last valid PDF was preserved!
  assert.equal(await readFile(chapterPath, 'utf8'), original)
  const afterBytes = await readFile(path.join(outDir, 'main.pdf'))
  assert.deepEqual(afterBytes, beforeBytes)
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

  const result = await compileDocument({
    root: uniMain,
    typstRoot: uniDir,
    typst: info.typst,
    outDir: uniOut,
    overlayDir: path.join(work, 'uni-overlay'),
    overlays: new Map([[uniMain, [
      '#set page(paper: "a4")',
      '= タイトル：Typst プレビュー（未保存編集）',
      '',
      '1ページ目の内容です。',
      '#pagebreak()',
      '#include "第2章 フォルダ/本文.typ"'
    ].join('\n')]])
  })

  assert.equal(result.ok, true, result.logTail)
  assert.equal(result.produced, true)
  const pdfBytes = await readFile(result.pdfPath)
  assert.equal(pdfBytes.subarray(0, 5).toString('ascii'), '%PDF-')
  // Verify multi-page PDF (/Count 2 in PDF page tree).
  const pdfLatin = pdfBytes.toString('latin1')
  assert.match(pdfLatin, /\/Count\s+2\b/, 'expected a 2-page PDF')
})

test('compiles examples/demo/main.typ cleanly to PDF', { skip }, async () => {
  const demoDir = path.resolve('examples/demo')
  const demoMain = path.join(demoDir, 'main.typ')
  const demoOut = path.join(work, 'demo-out')
  const result = await compileDocument({
    root: demoMain,
    typstRoot: demoDir,
    typst: info.typst,
    outDir: demoOut,
    overlayDir: path.join(work, 'demo-overlay')
  })
  assert.equal(result.ok, true, result.logTail)
  assert.equal(result.produced, true)
  assert.ok((await stat(result.pdfPath)).size > 5000)
})

test('reports a missing typst executable as an error without running anything', async () => {
  const result = await build({ typst: null, configuredPath: '/nowhere/typst' })
  assert.equal(result.ok, false)
  assert.equal(result.produced, false)
  assert.equal(result.issues.length, 1)
  assert.match(result.issues[0].message, /\(\/nowhere\/typst\) is not a typst executable/)
})

test('a newer edit aborts the running build', { skip }, async () => {
  const controller = new AbortController()
  const running = build({ signal: controller.signal })
  controller.abort()
  const result = await running
  assert.equal(result.aborted, true)
  assert.equal(result.produced, false)
})

test('a subfile of a multi-file project compiles through the main file that includes it', { skip }, async () => {
  const dir = path.join(work, 'multi')
  await cp(new URL('./fixtures/multi/', import.meta.url), dir, { recursive: true })
  const part = path.join(dir, 'sections', 'part.typ')
  const [main] = await findMains(part, await scanTypst(dir), dir)
  assert.equal(main, path.join(dir, 'main.typ'))
  const options = { root: main, typstRoot: dir, typst: info.typst, outDir: path.join(work, 'multi-out'), overlayDir: path.join(work, 'multi-overlay') }

  // The part cites a bibliography only main.typ loads: alone it fails, through main.typ it compiles.
  const alone = await compileDocument({ ...options, root: part, outDir: path.join(work, 'multi-alone') })
  assert.equal(alone.ok, false)
  const saved = await compileDocument(options)
  assert.equal(saved.ok, true, saved.logTail)
  const pages = async (result) => Number(/\/Count\s+(\d+)/.exec((await readFile(result.pdfPath)).toString('latin1'))[1])
  assert.equal(await pages(saved), 1)

  // Unsaved edits to the part reach the PDF.
  const original = await readFile(part, 'utf8')
  const edited = await compileDocument({ ...options, overlays: new Map([[part, `${original}\n#pagebreak()\nA second page.\n`]]) })
  assert.equal(edited.ok, true, edited.logTail)
  assert.equal(await pages(edited), 2)
  const lastGood = await readFile(edited.pdfPath)

  // A syntax error in the part is reported against the part, and the last PDF stays.
  const broken = await compileDocument({ ...options, overlays: new Map([[part, `${original}\n#let = 1\n`]]) })
  assert.equal(broken.produced, false)
  const error = broken.issues.find((issue) => issue.severity === 'error')
  assert.ok(error, broken.logTail)
  assert.equal(error.file, 'sections/part.typ')
  assert.equal(error.line, 5)
  assert.deepEqual(await readFile(path.join(options.outDir, 'main.pdf')), lastGood)
  assert.equal(await readFile(part, 'utf8'), original)
})

test('errors map back to project paths when the overlay folder is reached through an alias', { skip }, async () => {
  // typst prints canonical paths; an overlay folder named through a symlink, junction or
  // Windows 8.3 short name (C:\Users\RUNNER~1\...) must still be recognised in diagnostics.
  const real = path.join(work, 'alias', 'target')
  const alias = path.join(work, 'alias-link')
  await mkdir(real, { recursive: true })
  await symlink(real, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const chapterPath = path.join(rootDir, 'chapter.typ')
  const original = await readFile(chapterPath, 'utf8')
  const result = await build({
    overlayDir: path.join(alias, 'overlay'),
    overlays: new Map([[chapterPath, `${original}\n#undefined_helper()\n`]])
  })
  const err = result.issues.find((issue) => issue.severity === 'error')
  assert.ok(err, result.logTail)
  assert.equal(err.file, 'chapter.typ')
  assert.equal(err.line, 5)
})
