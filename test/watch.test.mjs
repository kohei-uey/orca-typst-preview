// When the worker compiles, per `compileMode`: drives the real worker with a stand-in Orca, the
// typst CLI and fs.watch on a copy of the fixture project. Skipped if typst is missing.
import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { detectTypst } from '../worker/tools.mjs'

const skip = (await detectTypst('')).typst ? false : 'typst is not installed'
const work = await mkdtemp(path.join(os.tmpdir(), 'typst-preview-watch-'))
// Keep the worker's cache (overlays, pins) inside the temporary folder.
process.env.LOCALAPPDATA = process.env.XDG_CACHE_HOME = path.join(work, 'cache')
const { default: activate, deactivate } = await import('../worker/main.mjs')
after(async () => {
  await deactivate()
  await rm(work, { recursive: true, force: true })
})

const QUIET_MS = 1500

/** Starts a worker on a fresh copy of the project; `builds` lists the trigger of each finished build. */
async function start(name, compileMode) {
  const dir = path.join(work, name)
  await cp(new URL('./fixtures/project/', import.meta.url), dir, { recursive: true })
  const handlers = {}
  const builds = []
  const orca = {
    log: (line) => {
      const done = /: (ok|warnings|failed) in .*\((.*)\)$/.exec(line)
      if (done) builds.push({ status: done[1], trigger: done[2] })
    },
    settings: { get: async () => ({ compileMode }), onDidChange: () => {} },
    host: {
      call: async (method) => {
        if (method === 'workspace.list') return { workspaces: [{ id: name, name, path: dir }] }
        throw new Error(`unexpected ${method}`)
      }
    },
    panels: { handle: (method, fn) => (handlers[method] = fn) }
  }
  await activate(orca)
  const call = (method, input) => handlers[method](input, { signal: new AbortController().signal })
  const chapter = path.join(dir, 'chapter.typ')
  const original = await readFile(chapter, 'utf8')
  const { sessionId, state } = await call('typst.attach', { path: chapter, workspaceId: name, text: original })
  assert.equal(path.basename(state.root), 'main.typ', 'the subfile builds through its main file')

  /** Resolves once `count` builds have finished, then checks that no other build follows. */
  async function expectBuilds(count) {
    const deadline = Date.now() + 30_000
    while (builds.length < count && Date.now() < deadline) await sleep(50)
    await sleep(QUIET_MS)
    assert.equal(builds.length, count, `builds: ${JSON.stringify(builds)}`)
    return builds.at(-1)
  }
  await expectBuilds(1) // Opening the view builds.
  return { dir, chapter, original, call, sessionId, expectBuilds }
}

test('onSave (default): typing does not compile; saving a subfile and external disk changes do', { skip }, async () => {
  const { dir, chapter, original, call, sessionId, expectBuilds } = await start('on-save', undefined)
  const edited = `${original}\nAdded while typing.\n`
  await call('typst.update', { sessionId, text: edited })
  await expectBuilds(1)

  await writeFile(chapter, edited) // Ctrl+S writes the same text the editor sent.
  assert.match((await expectBuilds(2)).trigger, /changed on disk: chapter\.typ/)

  await writeFile(path.join(dir, 'main.typ'), `${await readFile(path.join(dir, 'main.typ'), 'utf8')}\nFrom an agent.\n`)
  assert.match((await expectBuilds(3)).trigger, /changed on disk: main\.typ/)

  await writeFile(path.join(dir, 'refs.bib'), `${await readFile(path.join(dir, 'refs.bib'), 'utf8')}\n`)
  assert.match((await expectBuilds(4)).trigger, /changed on disk: refs\.bib/)
})

test('onSave builds the saved files, not unsaved editor text, and an update after the save does not rebuild', { skip }, async () => {
  const { chapter, original, call, sessionId, expectBuilds } = await start('late-update', 'onSave')
  await call('typst.update', { sessionId, text: `${original}\n#undefined_thing\n` })
  await writeFile(chapter, `${original}\nSaved before the editor caught up.\n`)
  assert.equal((await expectBuilds(2)).status, 'ok', 'the save built the text on disk')
  await call('typst.update', { sessionId, text: `${original}\nSaved before the editor caught up.\n` })
  await expectBuilds(2)
})

test('onSave: a save rebuilds through one long-lived typst watch', { skip }, async () => {
  const { chapter, original, call, sessionId, expectBuilds } = await start('watch-errors', 'onSave')
  await writeFile(chapter, `${original}\n#undefined_thing\n`)
  const failed = await expectBuilds(2)
  assert.equal(failed.status, 'failed')
  const { state } = await call('typst.attach', { path: chapter, workspaceId: 'watch-errors', text: `${original}\n#undefined_thing\n` })
  const error = state.result.issues.find((issue) => issue.severity === 'error')
  assert.equal(error.file, 'chapter.typ', 'diagnostics map to project paths')
  assert.equal(error.line, 5)
  await call('typst.detach', { sessionId })
  await writeFile(chapter, original)
  assert.equal((await expectBuilds(3)).status, 'ok')
})

test('onType: typing compiles, and saving that already-compiled text does not rebuild', { skip }, async () => {
  const { chapter, original, call, sessionId, expectBuilds } = await start('on-type', 'onType')
  const edited = `${original}\nAdded while typing.\n`
  await call('typst.update', { sessionId, text: edited })
  assert.match((await expectBuilds(2)).trigger, /edited chapter\.typ/)
  await writeFile(chapter, edited)
  await expectBuilds(2)
  await writeFile(chapter, `${edited}\nChanged by an agent.\n`)
  assert.match((await expectBuilds(3)).trigger, /changed on disk/)
})

test('Recompile builds the unsaved editor text in onSave mode', { skip }, async () => {
  const { original, call, sessionId, expectBuilds } = await start('recompile', 'onSave')
  await call('typst.update', { sessionId, text: `${original}\n#undefined_thing\n` })
  await expectBuilds(1)
  await call('typst.compile', { sessionId })
  const build = await expectBuilds(2)
  assert.equal(build.trigger, 'recompile')
  assert.equal(build.status, 'failed', 'Recompile compiled the unsaved text')
})
