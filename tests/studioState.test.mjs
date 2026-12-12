import test from 'node:test'
import assert from 'node:assert/strict'
import { createStudioStore, legacyState } from '../src/utils/studioState.ts'

const project = { projectDir: '/项目 A', name: 'A', owner: 'org', repo: 'repo', lastOpenedAt: 1797020000000 }
const expected = { recentProjects: [project], activeProjectDir: project.projectDir, language: 'en', theme: 'dark' }
function legacy() {
  const data = new Map([
    ['jreleaser-studio.recentProjects', JSON.stringify([{ ...project, extra: 'omit' }])],
    ['jreleaser-studio.currentProjectDir', project.projectDir],
    ['jreleaser-studio.locale', 'en'], ['jreleaser-studio.appearance', 'dark'],
  ])
  return legacyState({ getItem: key => data.get(key) ?? null })
}

test('first launch imports all four legacy keys once, restart needs no WebView storage', async () => {
  let file = null
  let writes = 0
  const io = { read: async () => file, write: async (state, initialize) => {
    assert.equal(initialize, true)
    writes++
    return file = structuredClone(state)
  } }
  await createStudioStore().start(io, legacy)
  assert.deepEqual(file, expected)
  const next = createStudioStore()
  await next.start(io, () => { throw Error('storage unavailable') })
  assert.equal(next.failed(), false)
  assert.deepEqual(next.snapshot(), expected)
  assert.equal(writes, 1)
})

test('concurrent initialization respects the winner and keeps system preferences', async () => {
  const store = createStudioStore()
  const fresh = legacyState({ getItem: () => null })
  await store.start({ read: async () => null, write: async () => fresh }, legacy)
  assert.deepEqual(store.snapshot(), { recentProjects: [], activeProjectDir: '', language: 'system', theme: 'system' })
})

test('unreadable disk or invalid old JSON never triggers replacement writes', async () => {
  for (const read of [async () => { throw Error('broken file') }, async () => null]) {
    const store = createStudioStore()
    let writes = 0
    await store.start({ read, write: async () => writes++ }, () => legacyState({ getItem: () => '{' }))
    store.update({ language: 'zh' })
    await store.flush()
    assert.equal(store.failed(), true)
    assert.equal(writes, 0)
  }
})

test('failed initial write keeps legacy settings available for next launch', async () => {
  const store = createStudioStore()
  await store.start({ read: async () => null, write: async () => { throw Error('read only') } }, legacy)
  assert.deepEqual(store.snapshot(), expected)
  assert.equal(store.failed(), true)
})

test('rapid preference changes and project removal are serialized and recover after a write error', async () => {
  const store = createStudioStore()
  let file = expected
  let active = 0, peak = 0, writes = 0
  await store.start({ read: async () => file, write: async state => {
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setImmediate(resolve))
    active--
    if (++writes === 1) throw Error('temporary failure')
    return file = state
  } }, legacy)
  store.update({ language: 'zh' })
  store.update({ theme: 'light' })
  store.update({ recentProjects: [], activeProjectDir: '' })
  await store.flush()
  assert.equal(peak, 1)
  assert.equal(store.failed(), false)
  assert.deepEqual(file, { recentProjects: [], activeProjectDir: '', language: 'zh', theme: 'light' })
})
