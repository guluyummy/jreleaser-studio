import test from 'node:test'
import assert from 'node:assert/strict'
import { createCloudSession, githubLink, repoSetupAction } from '../src/utils/cloudBuild.ts'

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

test('artifact filtering resets on reopen and leaves ignored paths and untracked options independent', async t => {
  const excludedFiles = ['out/App.DMG', 'app.Exe', 'bin/setup.MSI', 'dist/file.Zip', 'data/large.bin']
  const ignoredArtifacts = ['ignored/setup.exe']
  const preview = { status: 'dirty', branch: 'main', commit: null, excludedFiles, ignoredArtifacts }
  const s = setup(t, [preview, preview, { status: 'ok' }])
  await s.checkUpload()
  s.setUploadOptions('', true, false)
  s.cancel()
  assert.equal(s.latest().excludeArtifacts, undefined)
  await s.checkUpload()
  assert.equal(s.latest().excludeArtifacts, true)
  assert.equal(s.latest().includeUntracked, true)
  s.setUploadOptions('', true, false)
  s.setUploadOptions('edited', true)
  assert.equal(s.latest().excludeArtifacts, false)
  assert.deepEqual(s.latest().upload.excludedFiles, excludedFiles)
  assert.deepEqual(s.latest().upload.ignoredArtifacts, ignoredArtifacts)
  await s.confirmUpload()
  assert.deepEqual(s.calls[2], ['upload_code', {
    projectDir: project.projectDir, owner: project.owner, repo: project.repo,
    message: 'edited', includeUntracked: true, excludeArtifacts: false,
  }])
})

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
  assert.deepEqual(s.calls[1], ['upload_code', { projectDir: project.projectDir, owner: project.owner, repo: project.repo, message: 'chore: upload', includeUntracked: false, excludeArtifacts: true }])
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

const repoMissing = { status: 'ok', hasGit: true, hasOrigin: false, repoExists: false, defaultBranch: null, empty: null, ready: false, httpCode: null }
const repoReady = { status: 'ok', hasGit: true, hasOrigin: true, repoExists: true, defaultBranch: 'main', empty: false, ready: true, httpCode: 200 }

test('only a confirmed missing repository offers creation and visibility controls', () => {
  assert.equal(repoSetupAction(repoMissing), 'create')
  assert.equal(repoSetupAction({ ...repoMissing, hasOrigin: true }), 'create')
  assert.equal(repoSetupAction({ ...repoReady, hasOrigin: false }), 'link')
  assert.equal(repoSetupAction(repoReady), undefined)
  assert.equal(repoSetupAction({ ...repoMissing, repoExists: null }), undefined)
  assert.equal(repoSetupAction({ ...repoMissing, status: 'network' }), undefined)
})
const ensureOk = { status: 'ok', repoCreated: true, gitInitialized: true, originAdded: true, initialCommitPushed: true, httpCode: 201 }
const workflowGen = { workflow: 'release.yml', kind: 'tauri' }
const repoArgs = { projectDir: project.projectDir, owner: project.owner, repo: project.repo }

test('cancel upload closes the preview, discards options and unlocks without pushing', async t => {
  const s = setup(t, [{ status: 'dirty', branch: 'main', commit: null }, target])
  await s.checkUpload()
  s.setUploadOptions('discard', false)
  s.cancel()
  await s.confirmUpload()
  assert.equal(s.calls.length, 1)
  assert.deepEqual(s.locks, [true, false])
  for (const key of ['phase', 'upload', 'message', 'includeUntracked']) assert.equal(s.latest()[key], undefined)
  await s.check()
  assert.equal(s.latest().phase, 'confirming')
})

test('resolved check errors stay separate from build errors and clear on retry', async t => {
  const s = setup(t, ['workflow_missing', { ...repoMissing, status: 'no_token', repoExists: null }, repoReady])
  await s.check()
  await s.refreshRepo()
  assert.equal(s.latest().repoError, 'no_token')
  await s.refreshRepo()
  assert.equal(s.latest().repoError, undefined)
  assert.equal(s.latest().error, 'workflow_missing')
})

for (const failure of ['forbidden', { ...ensureOk, status: 'forbidden', repoCreated: false }]) {
  test('failed creation holds lock through recovery and preserves ' + typeof failure + ' error', async t => {
    const pending = Promise.withResolvers()
    const s = setup(t, [failure, pending.promise])
    const creating = s.createBlankRepo(false)
    await flush()
    assert.equal(s.latest().phase, 'repoCreate')
    await s.checkUpload()
    assert.equal(s.calls.length, 2)
    pending.reject('network')
    await creating
    assert.equal(s.latest().repoError, 'forbidden')
    assert.equal(s.latest().notice, undefined)
    assert.deepEqual(s.locks, [true, false])
  })
}

test('existing repo is not reported as created and failed refresh is not reported as refreshed', async t => {
  const s = setup(t, [{ ...ensureOk, repoCreated: false }, repoReady, ensureOk, 'network'])
  await s.createBlankRepo()
  assert.equal(s.latest().notice, 'repo_ready')
  await s.createBlankRepo()
  assert.equal(s.latest().notice, 'repo_created')
  assert.equal(s.latest().repoError, 'network')
})

test('refreshRepo fills repo on success and isolates repoError from the main error', async t => {
  const ok = setup(t, [repoMissing, repoReady])
  await ok.refreshRepo()
  assert.equal(ok.latest().repo, repoMissing)
  assert.equal(ok.latest().repoError, undefined)
  assert.equal(ok.latest().error, undefined)
  assert.deepEqual(ok.calls, [['check_github_repo_ready', repoArgs]])
  assert.deepEqual(ok.locks, [true, false])
  await ok.refreshRepo()
  assert.equal(ok.latest().repo, repoReady)
  assert.deepEqual(ok.locks, [true, false, true, false])

  const bad = setup(t, ['network'])
  await bad.refreshRepo()
  assert.equal(bad.latest().repo, null)
  assert.equal(bad.latest().repoError, 'network')
  assert.equal(bad.latest().setupError, 'network')
  assert.equal(bad.latest().error, undefined)
  assert.deepEqual(bad.locks, [true, false])
})

test('generateWorkflow after workflow_missing refreshes repo, clears main error and sets notice', async t => {
  const s = setup(t, ['workflow_missing', workflowGen, repoReady])
  await s.check()
  assert.equal(s.latest().error, 'workflow_missing')
  await s.generateWorkflow()
  assert.deepEqual(s.calls.slice(1), [
    ['generate_cloud_workflow_template', { projectDir: project.projectDir }],
    ['check_github_repo_ready', repoArgs],
  ])
  assert.equal(s.latest().notice, 'workflow_generated')
  assert.equal(s.latest().generatedNotice, 'workflow_generated')
  assert.equal(s.latest().error, undefined)
  assert.equal(s.latest().repo, repoReady)
  assert.deepEqual(s.locks, [true, false, true, false])
})

test('createBlankRepo passes isPublic, refreshes repo and sets repo_created notice', async t => {
  const s = setup(t, [ensureOk, repoReady])
  await s.createBlankRepo(false)
  assert.deepEqual(s.calls, [
    ['create_blank_github_repo', { ...repoArgs, isPublic: false }],
    ['check_github_repo_ready', repoArgs],
  ])
  assert.equal(s.latest().repo, repoReady)
  assert.equal(s.latest().notice, 'repo_created')
  assert.equal(s.latest().publicRepo, false)
  assert.deepEqual(s.locks, [true, false])
})

for (const stage of ['repoCheck', 'workflowGenerate', 'repoCreate']) {
  test(`project switch during ${stage} drops the late response`, async t => {
    const pending = Promise.withResolvers()
    const responses = stage === 'repoCheck' ? [pending.promise]
      : stage === 'workflowGenerate' ? [workflowGen, pending.promise]
      : [ensureOk, pending.promise]
    const old = setup(t, responses)
    const pendingOp = stage === 'repoCheck' ? old.refreshRepo()
      : stage === 'workflowGenerate' ? old.generateWorkflow() : old.createBlankRepo(true)
    const count = old.states.length
    old.dispose()
    const current = setup(t, [repoReady], { ...project, projectDir: '/two' }, old.locks)
    await current.refreshRepo()
    pending.resolve(repoReady)
    await pendingOp
    await flush()
    assert.equal(old.states.length, count)
    assert.equal(current.latest().repo.projectDir, undefined)
    assert.equal(current.latest().repo, repoReady)
    assert.equal(current.calls[0][1].projectDir, '/two')
  })
}

test('unknown errors omit internal details and links stay on the selected GitHub repository', async t => {
  const s = setup(t, ['private detail: /Users/example'])
  await s.check()
  assert.equal(s.latest().error, 'unknown')
  const base = 'https://github.com/studio/app/actions'
  assert.equal(githubLink(project, 'actions', `${base}/runs/1`), `${base}/runs/1`)
  assert.equal(githubLink(project, 'actions', 'https://example.com'), base)
})
