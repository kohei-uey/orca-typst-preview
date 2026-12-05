import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseDiagnostics, stripWindowsVerbatim } from '../worker/diagnostics.mjs'

test('strips Windows verbatim path prefixes', () => {
  assert.equal(stripWindowsVerbatim('\\\\?\\C:\\Users\\me\\doc.typ'), 'C:\\Users\\me\\doc.typ')
  assert.equal(stripWindowsVerbatim('\\\\?\\UNC\\server\\share\\doc.typ'), '\\\\server\\share\\doc.typ')
  assert.equal(stripWindowsVerbatim('/home/ada/doc.typ'), '/home/ada/doc.typ')
})

test('parses Typst short diagnostics with Windows verbatim paths, spaces and Unicode', () => {
  const stderr = [
    '\\\\?\\C:\\Users\\me\\日本語 フォルダ\\main.typ:1:16: warning: unknown font family: nosuchfont',
    '\\\\?\\C:\\Users\\me\\日本語 フォルダ\\sub dir\\chapter.typ:4:2: error: unknown variable: foo',
    '\\\\?\\C:\\Users\\me\\日本語 フォルダ\\sub dir\\chapter.typ:4:2: hint: did you mean `for`?'
  ].join('\n')
  const issues = parseDiagnostics(stderr)
  assert.equal(issues.length, 2)
  // Errors sort before warnings.
  assert.equal(issues[0].severity, 'error')
  assert.equal(issues[0].file, 'C:\\Users\\me\\日本語 フォルダ\\sub dir\\chapter.typ')
  assert.equal(issues[0].line, 4)
  assert.equal(issues[0].column, 2)
  assert.match(issues[0].message, /unknown variable: foo/)
  assert.deepEqual(issues[0].hints, ['did you mean `for`?'])

  assert.equal(issues[1].severity, 'warning')
  assert.equal(issues[1].file, 'C:\\Users\\me\\日本語 フォルダ\\main.typ')
  assert.equal(issues[1].line, 1)
  assert.equal(issues[1].column, 16)
})

test('handles top-level CLI errors without source spans', () => {
  const [issue] = parseDiagnostics('error: input file not found (searched at C:\\work\\missing.typ)')
  assert.equal(issue.severity, 'error')
  assert.equal(issue.file, null)
  assert.equal(issue.line, null)
  assert.match(issue.message, /input file not found/)
})
