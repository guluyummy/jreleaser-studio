import test from 'node:test'
import assert from 'node:assert/strict'
import { createCloudSession, githubLink } from '../src/utils/cloudBuild.ts'

const project = { projectDir: '/one', owner: 'studio', repo: 'app', version: '1.0' }
const target = { tag: 'v1.0', headSha: 'a'.repeat(40), workflow: 'release.yml' }
const queued = { status: 'queued', conclusion: null, jobs: [] }
const completed = { ...queued, status: 'completed', conclusion: 'success' }

function setup(t, responses, selected = project, locks = []) {
  const calls = []
  const states = []
  const session = createCloudSession(selected, async (name, args) => {
    calls.push([name, args])
    const next = responses.shift()
    if (typeof next === 'string') throw next
    return next
  }, state => states.push(state), value => locks.push(value))
  t.after(session.dispose)
  return { ...session, calls, states, locks, latest: () => states.at(-1) }
}

const flush = () => new Promise(resolve => setImmediate(resolve))

test('confirmation holds busy, binds expectedHead and starts single-flight polling without busy', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = Promise.withResolvers()
  const s = setup(t, [target, target, queued, pending.promise])
  await Promise.all([s.check(), s.check()])
  assert.deepEqual(s.locks, [true])
  assert.equal(s.latest().phase, 'confirming')
  assert.equal(s.calls.length, 1)
  await Promise.all([s.confirm(), s.confirm()])
  await flush()
  assert.deepEqual(s.locks, [true, false])
  assert.deepEqual(s.calls, [
    ['check_cloud_build_ready', project],
    ['trigger_cloud_build', { ...project, expectedHead: target.headSha }],
    ['get_cloud_build_status', { ...target, owner: project.owner, repo: project.repo }],
  ])
  t.mock.timers.tick(9999)
  assert.equal(s.calls.length, 3)
  t.mock.timers.tick(1)
  assert.equal(s.calls.length, 4)
  t.mock.timers.tick(30000)
  await s.refresh()
  assert.equal(s.calls.length, 4)
  pending.resolve(completed)
  await flush()
  assert.equal(s.latest().result, completed)
  assert.deepEqual(s.locks, [true, false])
})

test('cancel and push failure release the lock without starting polling', async t => {
  const s = setup(t, [target, target, 'head_changed'])
  await s.check()
  s.cancel()
  await s.confirm()
  assert.equal(s.calls.length, 1)
  await s.check()
  await s.confirm()
  assert.equal(s.latest().error, 'head_changed')
  assert.deepEqual(s.locks, [true, false, true, false])
  assert.equal(s.calls.length, 3)
})

for (const stage of ['check', 'push', 'status']) {
  test(`switching projects during ${stage} drops stale responses and preserves the new lock`, async t => {
    const pending = Promise.withResolvers()
    const responses = { check: [], push: [target], status: [target, target] }
    const old = setup(t, [...responses[stage], pending.promise])
    const checking = old.check()
    if (stage !== 'check') {
      await checking
      void old.confirm()
      await flush()
    }
    const count = old.states.length
    old.dispose()
    const current = setup(t, [target], { ...project, projectDir: '/two' }, old.locks)
    await current.check()
    pending.resolve(stage === 'status' ? queued : target)
    await flush()
    assert.equal(old.states.length, count)
    assert.equal(old.calls.length, responses[stage].length + 1)
    assert.equal(current.calls[0][1].projectDir, '/two')
    assert.deepEqual(old.locks, [true, false, true])
    assert.equal(current.latest().phase, 'confirming')
  })
}

test('stop discards late errors, manual refresh after stop stays one-shot', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = Promise.withResolvers()
  const s = setup(t, [target, target, pending.promise, queued])
  await s.check()
  await s.confirm()
  s.stop()
  await s.refresh()
  pending.reject('network')
  await flush()
  assert.equal(s.latest().result, queued)
  assert.equal(s.latest().error, undefined)
  assert.equal(s.latest().polling, false)
  t.mock.timers.tick(30000)
  assert.equal(s.calls.length, 4)
})

for (const action of ['stop', 'dispose']) {
  test(`${action} clears a scheduled refresh`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const s = setup(t, [target, target, queued])
    await s.check()
    await s.confirm()
    await flush()
    assert.equal(s.latest().polling, true)
    s[action]()
    t.mock.timers.tick(10000)
    assert.equal(s.calls.length, 3)
  })
}

for (const conclusion of ['success', 'failure', 'cancelled', null]) {
  test(`completed with ${conclusion} stops polling`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const s = setup(t, [target, target, { ...completed, conclusion }])
    await s.check()
    await s.confirm()
    await flush()
    assert.equal(s.latest().polling, false)
    assert.equal(s.latest().result.conclusion, conclusion)
    t.mock.timers.tick(20000)
    assert.equal(s.calls.length, 3)
  })
}

test('upload preview binds options and pushes without losing the lock on failure', async t => {
  const preview = { status: 'dirty', branch: 'main', commit: 'b'.repeat(40) }
  const s = setup(t, [preview, 'behind'])
  await Promise.all([s.checkUpload(), s.checkUpload()])
  assert.deepEqual(s.calls, [['check_upload_code', { projectDir: project.projectDir, owner: project.owner, repo: project.repo }]])
  assert.equal(s.latest().phase, 'uploadConfirm')
  s.setUploadOptions('chore: upload', false)
  assert.equal(s.latest().message, 'chore: upload')
  assert.equal(s.latest().includeUntracked, false)
  await s.confirmUpload()
  assert.deepEqual(s.calls[1], ['upload_code', { projectDir: project.projectDir, owner: project.owner, repo: project.repo, message: 'chore: upload', includeUntracked: false }])
  assert.equal(s.latest().error, 'behind')
  assert.deepEqual(s.locks, [true, false])
})

test('upload confirmation is single-use while busy', async t => {
  const preview = { status: 'clean', branch: 'main', commit: null }
  const done = { status: 'ok', branch: 'main', committed: false, commit: null, pushed: true, remote: 'https://github.com/studio/app' }
  const s = setup(t, [preview, done])
  await s.checkUpload()
  assert.equal(s.latest().phase, 'uploadConfirm')
  await Promise.all([s.check(), s.confirm(), s.confirmUpload(), s.confirmUpload()])
  assert.equal(s.latest().phase, undefined)
  assert.equal(s.calls.length, 2)
})

test('late upload preview does not replace the build confirmation', async t => {
  const pending = Promise.withResolvers()
  const preview = { status: 'clean', branch: 'main', commit: null }
  const s = setup(t, [target, pending.promise])
  const first = s.check()
  await flush()
  const second = s.checkUpload()
  pending.resolve(preview)
  await second
  await first
  assert.equal(s.latest().phase, 'confirming')
  assert.equal(s.latest().upload, undefined)
})

test('unknown errors omit internal details and links stay on the selected GitHub repository', async t => {
  const s = setup(t, ['private detail: /Users/example'])
  await s.check()
  assert.equal(s.latest().error, 'unknown')
  const base = 'https://github.com/studio/app/actions'
  assert.equal(githubLink(project, 'actions', `${base}/runs/1`), `${base}/runs/1`)
  assert.equal(githubLink(project, 'actions', 'https://example.com'), base)
})
