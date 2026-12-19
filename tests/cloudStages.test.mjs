import test from 'node:test'
import assert from 'node:assert/strict'
import { cloudStages } from '../src/utils/cloudStages.ts'

const clean = { status: 'clean', branch: 'main', commit: 'abc' }
const dirty = { ...clean, status: 'dirty' }
const run = { tag: 'v1', headSha: 'abc', workflow: 'release.yml', owner: 'studio', repo: 'app' }
const mac = 'Build (macos-latest)'
const win = 'Build (windows-latest)'
const job = (name, conclusion = 'success', status = 'completed') => ({ name, status, conclusion })
const stages = (...jobs) => cloudStages({ run, result: { status: 'completed', conclusion: 'success', jobs } })

test('only outstanding uploads are pending', () => {
  assert.deepEqual(cloudStages({}), Array(5).fill('waiting'))
  assert.deepEqual(cloudStages({}, clean), ['done', 'waiting', 'waiting', 'waiting', 'waiting'])
  assert.equal(cloudStages({}, dirty)[0], 'pending')
  for (const error of ['dirty', 'unpushed']) {
    assert.deepEqual(cloudStages({ error }, clean).slice(0, 2), ['pending', 'waiting'])
  }
  assert.equal(cloudStages({ phase: 'uploadConfirm', upload: dirty }, clean)[0], 'pending')
  assert.equal(cloudStages({ phase: 'uploading' }, dirty)[0], 'running')
  assert.equal(cloudStages({ error: 'push_rejected' }, dirty)[0], 'failed')
})

test('a pushed tag stays done while waiting for Actions or after a polling error', () => {
  assert.equal(cloudStages({ phase: 'confirming' })[1], 'waiting')
  assert.equal(cloudStages({ phase: 'pushing' })[1], 'running')
  assert.equal(cloudStages({ error: 'push_failed' })[1], 'failed')
  assert.equal(cloudStages({ error: 'repo_changed' }, clean)[0], 'failed')
  assert.equal(cloudStages({ error: 'head_changed' })[1], 'failed')
  assert.equal(cloudStages({ run, error: 'head_changed' })[1], 'done')
  assert.deepEqual(cloudStages({ run, waitingTimedOut: true }), ['done', 'done', 'waiting', 'waiting', 'waiting'])
  assert.deepEqual(cloudStages({ run, polling: true }), ['done', 'done', 'waiting', 'waiting', 'waiting'])
  assert.deepEqual(cloudStages({ run, error: 'network' }, dirty).slice(0, 2), ['pending', 'done'])
})

test('matches the project and Tauri template jobs in stage order', () => {
  assert.deepEqual(stages(job('macos'), job('Windows'), job('release')), Array(5).fill('done'))
  for (const release of ['release', 'Draft release']) {
    assert.deepEqual(stages(job(release), job(win), job(mac)), Array(5).fill('done'))
    assert.deepEqual(stages(job(win, null, 'queued'), job(mac, null, 'in_progress'), job(release, null, 'waiting')),
      ['done', 'done', 'running', 'waiting', 'waiting'])
  }
})

test('overall success and unrelated jobs cannot complete missing stages', () => {
  assert.deepEqual(stages(job('Build'), job('Test (macos-latest)'), job('Build (windows-latest) lint'), job('Prerelease')),
    ['done', 'done', 'waiting', 'waiting', 'waiting'])
})

test('distinguishes failure, cancellation and normalized skipped jobs', () => {
  assert.deepEqual(stages(job(mac, 'failure'), job(win, 'cancelled'), job('Draft release', null)),
    ['done', 'done', 'failed', 'cancelled', 'skipped'])
})

test('all jobs on a platform must succeed regardless of order', () => {
  for (const [other, expected] of [
    [job(mac), 'done'], [job(mac, 'failure'), 'failed'], [job(mac, 'cancelled'), 'cancelled'],
    [job(mac, null), 'skipped'], [job(mac, null, 'queued'), 'waiting'], [job(mac, null, 'in_progress'), 'running'],
  ]) {
    assert.equal(stages(job(mac), other)[2], expected)
    assert.equal(stages(other, job(mac))[2], expected)
  }
  assert.equal(stages(job(win, null, 'in_progress'), job(win, 'failure'))[3], 'failed')
})

test('only the unselected platform is skipped before dispatch and during refresh', () => {
  assert.deepEqual(cloudStages({}, clean, 'windows'), ['done', 'waiting', 'skipped', 'waiting', 'waiting'])
  const result = { jobs: [job(mac), job(win, 'failure'), job('release')] }
  assert.deepEqual(cloudStages({ run: { ...run, target: 'macos' }, result }),
    ['done', 'done', 'done', 'skipped', 'done'])
  for (const error of ['dispatch_failed', 'dispatch_unsupported', 'auth']) {
    assert.equal(cloudStages({ error }, clean, 'windows')[1], 'failed')
  }
})
