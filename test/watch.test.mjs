// Integration tests for `typst watch` through the real worker with a stand-in Orca.
// Skipped if typst is missing.
import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { detectTypst } from '../worker/tools.mjs'

const skip = (await detectTypst('')).typst ? false : 'typst is not installed'
const work = await mkdtemp(path.join(os.tmpdir(), 'typst-preview-watch-'))
// Keep the worker's cache (watch output, pins) inside the temporary folder.
process.env.LOCALAPPDATA = process.env.XDG_CACHE_HOME = path.join(work, 'cache')
const { default: activate, deactivate } = await import('../worker/main.mjs')
after(async () => {
  await deactivate()
  await rm(work, { recursive: true, force: true })
})

const QUIET_MS = 1500

/** Starts a worker on a fresh copy of the project; `builds` lists each finished build. */
async function start(name, { typstPath = '' } = {}) {
  const dir = path.join(work, name)
  await cp(new URL('./fixtures/project/', import.meta.url), dir, { recursive: true })
  const handlers = {}
  const builds = []
  const orca = {
    log: (line) => {
      const done = /: (ok|warnings|failed) in .*\((.*)\)$/.exec(line)
      if (done) builds.push({ status: done[1], trigger: done[2] })
    },
    settings: { get: async () => ({ typstPath }), onDidChange: () => {} },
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
  const { sessionId, state } = await call('typst.attach', {
    path: chapter,
    workspaceId: name,
    text: original
  })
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

test('saving a subfile and external disk changes rebuild via typst watch', { skip }, async () => {
  const { dir, chapter, original, expectBuilds } = await start('watch-save')

  await writeFile(chapter, `${original}\nAdded on save.\n`)
  assert.match((await expectBuilds(2)).trigger, /changed on disk: chapter\.typ/)

  const mainPath = path.join(dir, 'main.typ')
  await writeFile(mainPath, `${await readFile(mainPath, 'utf8')}\nFrom an agent.\n`)
  assert.match((await expectBuilds(3)).trigger, /changed on disk: main\.typ/)

  const bibPath = path.join(dir, 'refs.bib')
  await writeFile(bibPath, `${await readFile(bibPath, 'utf8')}\n`)
  assert.match((await expectBuilds(4)).trigger, /changed on disk: refs\.bib/)
})

test('errors map to project paths and a subsequent save recovers', { skip }, async () => {
  const { chapter, original, call, sessionId, expectBuilds } = await start('watch-errors')
  await writeFile(chapter, `${original}\n#undefined_thing\n`)
  const failed = await expectBuilds(2)
  assert.equal(failed.status, 'failed')
  const { state } = await call('typst.attach', {
    path: chapter,
    workspaceId: 'watch-errors',
    text: `${original}\n#undefined_thing\n`
  })
  const error = state.result.issues.find((issue) => issue.severity === 'error')
  assert.equal(error.file, 'chapter.typ', 'diagnostics map to project paths')
  assert.equal(error.line, 5)
  await call('typst.detach', { sessionId })
  await writeFile(chapter, original)
  assert.equal((await expectBuilds(3)).status, 'ok')
})

test('Recompile restarts typst watch for the main file', { skip }, async () => {
  const { call, sessionId, expectBuilds } = await start('recompile')
  await call('typst.compile', { sessionId })
  const build = await expectBuilds(2)
  assert.equal(build.trigger, 'recompile')
  assert.equal(build.status, 'ok')
})
