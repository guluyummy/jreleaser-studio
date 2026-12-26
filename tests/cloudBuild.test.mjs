import test from 'node:test'
import assert from 'node:assert/strict'
import { cleanRepoPart, createCloudSession, githubLink, repoSetupAction } from '../src/utils/cloudBuild.ts'
import { cloudStages } from '../src/utils/cloudStages.ts'
import { zh } from '../src/i18n/zh.ts'
import { en } from '../src/i18n/en.ts'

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

const waiting = { ...queued, status: 'waiting', actionsUrl: 'https://github.com/studio/app/actions' }

test('initial lookup stops after two minutes and preserves the run for manual refresh', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const s = setup(t, [target, target, ...Array(13).fill(waiting), completed])
  await s.check()
  await s.confirm()
  await flush()
  for (let i = 0; i < 12; i++) {
    assert.equal(s.latest().polling, true)
    t.mock.timers.tick(10000)
    await flush()
  }
  assert.equal(s.latest().polling, false)
  assert.equal(s.latest().waitingTimedOut, true)
  assert.equal(githubLink(s.latest().run, 'actions', s.latest().result.actionsUrl), waiting.actionsUrl)
  t.mock.timers.tick(30000)
  assert.equal(s.calls.length, 15)
  await s.refresh()
  assert.deepEqual(s.calls.at(-1), s.calls.at(-2))
  assert.equal(s.latest().waitingTimedOut, false)
  assert.equal(s.latest().result, completed)
})

test('queued runs remain eligible for polling even after temporary lookup misses', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const s = setup(t, [target, target, waiting, ...Array(16).fill(queued), ...Array(16).fill(waiting), completed])
  await s.check()
  await s.confirm()
  await flush()
  for (let i = 0; i < 33; i++) {
    assert.equal(s.latest().polling, true)
    t.mock.timers.tick(10000)
    await flush()
  }
  assert.equal(s.latest().result, completed)
})

test('status head_changed stops polling and retains the dispatch for inspection', async t => {
  const dispatch = { ...target, branch: 'feature', requestId: 'request' }
  const s = setup(t, [dispatch, dispatch, 'head_changed', queued], { ...project, target: 'macos' })
  await s.check()
  await s.confirm()
  await flush()
  assert.equal(s.latest().error, 'head_changed')
  assert.equal(s.latest().polling, false)
  assert.equal(s.latest().run.requestId, dispatch.requestId)
  await s.refresh()
  assert.equal(s.latest().result, queued)
  assert.equal(s.latest().error, undefined)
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
    expectedBranch: 'main', expectedHead: null, message: 'edited', includeUntracked: true, excludeArtifacts: false,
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
  assert.deepEqual(s.calls[1], ['upload_code', { projectDir: project.projectDir, owner: project.owner, repo: project.repo, expectedBranch: preview.branch, expectedHead: preview.commit, message: 'chore: upload', includeUntracked: false, excludeArtifacts: true }])
  assert.equal(s.latest().error, 'behind')
  assert.deepEqual(s.locks, [true, false])
})

test('incomplete previews cannot authorize upload or single-platform dispatch', async t => {
  for (const preview of [{ ...uploadPreview, branch: '' }, { ...uploadPreview, commit: undefined }]) {
    const s = setup(t, [preview])
    await s.checkUpload()
    await s.confirmUpload()
    assert.equal(s.latest().error, 'repo_changed')
    assert.equal(s.calls.length, 1)
    assert.deepEqual(s.locks, [true, false])
  }
  const s = setup(t, [target], { ...project, target: 'windows' })
  await s.check()
  await s.confirm()
  assert.equal(s.latest().error, 'branch_missing')
  assert.equal(s.calls.length, 1)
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
const uploadPreview = { status: 'dirty', branch: 'main', commit: null, excludedFiles: [], ignoredArtifacts: [] }
const options = { message: 'keep this', includeUntracked: false, excludeArtifacts: false, expectedBranch: 'main', expectedHead: null }
const identity = { identityName: '李明', identityEmail: 'li@example.org' }

test('offline repo check leaves identity recovery available and retries preserve all options', async t => {
  const s = setup(t, [{ ...repoReady, status: 'network', repoExists: null }, uploadPreview, 'identity_required', 'diverged', { status: 'ok' }])
  await s.refreshRepo()
  await s.checkUpload()
  s.setUploadOptions(options.message, false, false)
  await s.confirmUpload()
  assert.equal(s.latest().repoError, 'network')
  assert.equal(s.latest().error, 'identity_required')
  assert.equal(s.latest().uploadRetry, 'identity')
  await s.retryUpload({ ...identity, identityName: ' ' })
  await s.retryUpload({ ...identity, identityEmail: 'invalid' })
  assert.equal(s.calls.length, 3)
  await s.retryUpload({ ...identity, identityName: ' 李明 ' })
  assert.equal(s.latest().uploadRetry, 'sync')
  await Promise.all([s.retryUpload(), s.retryUpload()])
  assert.deepEqual(s.calls.slice(2), [
    ['upload_code', { ...repoArgs, ...options }],
    ['upload_code', { ...repoArgs, ...options, ...identity }],
    ['upload_code', { ...repoArgs, ...options, ...identity, syncRemote: true }],
  ])
  assert.equal(s.latest().uploadRetry, undefined)
  assert.equal(s.latest().error, undefined)
})

for (const error of ['sync_conflict', 'sync_recovery', 'sync_failed', 'push_rejected']) {
  test(`${error} stops retries and marks code sync failed`, async t => {
    const s = setup(t, [uploadPreview, 'behind', error])
    await s.checkUpload()
    await s.confirmUpload()
    assert.equal(s.latest().uploadRetry, 'sync')
    await s.retryUpload()
    await s.retryUpload()
    assert.equal(s.calls.length, 3)
    assert.equal(s.latest().error, error)
    assert.equal(s.latest().uploadRetry, undefined)
    assert.equal(cloudStages(s.latest())[0], 'failed')
  })
}

const uninitialized = { ...repoMissing, hasGit: false }
const unlinked = { ...repoReady, hasOrigin: false, ready: false }
for (const [action, before] of [['create', uninitialized], ['link', unlinked]]) {
  test(`${action} and upload without a version holds one lock after explicit confirmation`, async t => {
    const created = action === 'create'
    const after = { ...repoReady, empty: created, ready: !created }
    const s = setup(t, [before, before, { ...ensureOk, repoCreated: created }, after, uploadPreview, { status: 'ok' }], { ...project, version: '' })
    await s.refreshRepo()
    await s.checkUpload()
    assert.equal(s.latest().uploadSetup, action)
    s.cancel()
    await s.confirmUpload()
    assert.equal(s.calls.length, 1)
    await s.checkUpload()
    s.setUploadOptions(options.message, false, false)
    await Promise.all([s.confirmUpload(), s.confirmUpload()])
    assert.equal(s.latest().phase, 'uploadConfirm')
    assert.equal(s.latest().upload, uploadPreview)
    assert.equal(s.latest().notice, created ? 'repo_created' : 'repo_ready')
    assert.equal(s.latest().message, options.message)
    assert.equal(s.latest().includeUntracked, false)
    assert.equal(s.latest().excludeArtifacts, false)
    assert.equal(s.calls.at(-1)[0], 'check_upload_code')
    assert.equal(s.locks.at(-1), true)
    await s.confirmUpload()
    assert.deepEqual(s.calls.slice(1), [
      ['check_github_repo_ready', repoArgs],
      ['create_blank_github_repo', { ...repoArgs, isPublic: false }],
      ['check_github_repo_ready', repoArgs], ['check_upload_code', repoArgs],
      ['upload_code', { ...repoArgs, ...options }],
    ])
    assert.deepEqual(s.locks, [true, false, true, false, true, false])
  })
}

test('cancelling the real preview keeps the created repository without uploading', async t => {
  const preview = { ...uploadPreview, excludedFiles: ['dist/App.zip'], ignoredArtifacts: ['build/App.exe'] }
  const s = setup(t, [repoMissing, repoMissing, ensureOk, repoReady, preview, preview])
  await s.refreshRepo()
  await s.checkUpload()
  s.setPublicRepo(true)
  await s.confirmUpload()
  assert.equal(s.latest().upload, preview)
  assert.equal(s.latest().publicRepo, true)
  s.cancel()
  await s.confirmUpload()
  assert.equal(s.latest().notice, 'repo_created')
  assert.equal(s.latest().repo, repoReady)
  assert.equal(s.locks.at(-1), false)
  await s.checkUpload()
  assert.deepEqual(s.calls.slice(4).map(([name]) => name), ['check_upload_code', 'check_upload_code'])
})

test('repo_changed invalidates retries until a new preview is confirmed', async t => {
  const preview = { ...uploadPreview, branch: 'feature', commit: 'a'.repeat(40) }
  const s = setup(t, [preview, 'identity', 'behind', 'repo_changed', uploadPreview, { status: 'ok' }])
  await s.checkUpload()
  await s.confirmUpload()
  await s.retryUpload(identity)
  await s.retryUpload()
  assert.equal(s.latest().error, 'repo_changed')
  await s.retryUpload()
  await s.confirmUpload()
  assert.equal(s.calls.length, 4)
  for (const [, args] of s.calls.slice(1)) {
    assert.equal(args.expectedBranch, preview.branch)
    assert.equal(args.expectedHead, preview.commit)
  }
  await s.checkUpload()
  assert.equal(s.latest().upload, uploadPreview)
  await s.confirmUpload()
  assert.deepEqual(s.calls.at(-1), ['upload_code', { ...repoArgs, message: undefined, includeUntracked: true,
    excludeArtifacts: true, expectedBranch: 'main', expectedHead: null }])
})

test('changed destination, unexpected existing repo or failed verification never pushes', async t => {
  for (const replies of [[unlinked], [repoMissing, { ...ensureOk, repoCreated: false }, repoReady],
    [repoMissing, ensureOk, 'network'], [repoMissing, ensureOk, repoReady, 'origin_mismatch']]) {
    const s = setup(t, [repoMissing, ...replies])
    await s.refreshRepo()
    await s.checkUpload()
    await s.confirmUpload()
    assert.ok(s.latest().error)
    assert.equal(s.calls.some(([cmd]) => cmd === 'upload_code'), false)
    assert.equal(s.latest().phase, undefined)
  }
})

test('switching projects during setup stops the confirmed upload and preserves explicit public selection', async t => {
  const pending = Promise.withResolvers()
  const s = setup(t, [repoMissing, repoMissing, pending.promise])
  await s.refreshRepo()
  await s.checkUpload()
  assert.equal(s.latest().uploadSetup, 'create')
  assert.equal(s.latest().publicRepo, false)
  s.setPublicRepo(true)
  assert.equal(s.latest().publicRepo, true)
  const uploading = s.confirmUpload()
  await flush()
  assert.deepEqual(s.calls.at(-1), ['create_blank_github_repo', { ...repoArgs, isPublic: true }])
  s.dispose()
  pending.resolve(ensureOk)
  await uploading
  assert.equal(s.calls.length, 3)
  assert.deepEqual(s.locks, [true, false, true, false])
})

test('a mismatched origin invalidates a pending sync and blocks new upload attempts', async t => {
  const s = setup(t, [uploadPreview, 'behind', { ...repoReady, status: 'origin_mismatch' }])
  await s.checkUpload()
  await s.confirmUpload()
  await s.refreshRepo()
  assert.equal(s.latest().uploadRetry, undefined)
  await s.retryUpload()
  await s.checkUpload()
  assert.equal(s.latest().error, 'origin_mismatch')
  assert.equal(s.calls.length, 3)
})

test('upload prompts name the destination and give graphical recovery instructions', () => {
  for (const { cloudBuild: c } of [zh, en]) {
    for (const label of [c.createUpload, c.linkUpload, c.errors.repo_changed]) assert.match(label, /预览|preview/i)
    assert.match(c.createdPreview, /保留|keeps/)
    assert.match(c.linkedPreview, /保留|keeps/)
    assert.match(c.waitingTimeout, /手动刷新|refresh manually/i)
    assert.match(c.waitingTimeout, /Actions/)
    assert.match(c.statusHeadChanged, /Actions/)
  }
  assert.equal(zh.cloudBuild.identityRetry, '保存并继续上传')
  assert.equal(zh.cloudBuild.syncRetry, '同步远端更新并继续上传')
  for (const { cloudBuild: c } of [zh, en]) {
    assert.ok(c.createUploadHint('studio/app').includes('studio/app'))
    assert.ok(c.linkUploadHint('studio/app').includes('studio/app'))
    for (const text of [c.errors.sync_conflict, c.errors.sync_recovery]) {
      assert.match(text, /图形客户端|graphical Git client/)
      assert.doesNotMatch(text, /git (status|stash list)/i)
    }
  }
})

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

test('repository cleanup strips only boundary slashes and whitespace', () => {
  assert.equal(cleanRepoPart(' / // studio / / '), 'studio')
  assert.equal(cleanRepoPart(' / / '), '')
  assert.equal(cleanRepoPart('/a/b/'), 'a/b')
})

for (const platform of ['windows', 'macos']) {
  test(platform + ' keeps the confirmed selection and dispatch identity through manual refresh', async t => {
    const input = { ...project, target: platform }
    const preview = { ...target, branch: 'feature/test' }
    const dispatched = { ...preview, requestId: 'unique-request' }
    const s = setup(t, [preview, dispatched, queued, completed, 'dispatch_unsupported'], input)
    await s.check()
    assert.equal(s.latest().preview.target, platform)
    Object.assign(input, { target: 'all', owner: 'changed', version: '2.0' })
    await s.confirm()
    await flush()
    s.stop()
    await s.refresh()
    const query = { ...dispatched, owner: project.owner, repo: project.repo, target: platform }
    assert.deepEqual(s.calls, [
      ['check_cloud_build_ready', { ...project, target: platform }],
      ['trigger_cloud_build', { ...project, target: platform, expectedBranch: preview.branch, expectedHead: target.headSha }],
      ['get_cloud_build_status', query], ['get_cloud_build_status', query],
    ])
    assert.equal(s.latest().polling, false)
    await s.check()
    assert.equal(s.latest().run, undefined)
    assert.equal(s.latest().result, undefined)
    assert.equal(s.latest().error, 'dispatch_unsupported')
  })
}

test('setTarget switches platform without re-fetching repo status and ignores changes while busy', async t => {
  const previewWin = { ...target, branch: 'main' }
  const s = setup(t, [repoReady, 'tag_exists', previewWin, target])
  await s.refreshRepo()
  await s.check()
  assert.equal(s.latest().error, 'tag_exists')
  s.setTarget('windows')
  assert.equal(s.latest().repo, repoReady)
  assert.equal(s.latest().error, undefined)
  await s.check()
  assert.equal(s.latest().preview.target, 'windows')
  // Confirming locks the session; setTarget must be ignored until cancelled.
  s.setTarget('macos')
  assert.equal(s.latest().preview.target, 'windows')
  s.cancel()
  s.setTarget('all')
  await s.check()
  assert.equal(s.latest().preview.target, undefined)
  assert.deepEqual(s.calls, [
    ['check_github_repo_ready', repoArgs],
    ['check_cloud_build_ready', project],
    ['check_cloud_build_ready', { ...project, target: 'windows' }],
    ['check_cloud_build_ready', project],
  ])
})

test('platform options and actions have distinct bilingual labels', () => {
  assert.equal(zh.cloudBuild.start, '云端双端打包')
  assert.equal(zh.cloudBuild.both, '双端打包（macOS + Windows）')
  assert.equal(zh.cloudBuild.startWindows, '云端打包 (Windows)')
  for (const { cloudBuild: c } of [zh, en]) {
    assert.equal(new Set([c.both, c.windowsOnly, c.macOnly, c.start, c.startWindows, c.startMac]).size, 6)
    assert.notEqual(c.dispatchWarning, c.warning)
    for (const key of ['dispatch_failed', 'dispatch_unsupported', 'auth']) assert.ok(c.errors[key])
  }
})

test('network failure locks retryVersion and reuses the same version on retry without generating a new one', async t => {
  const s = setup(t, [target, 'network', target, target, queued])
  await s.check()
  await s.confirm()
  assert.equal(s.latest().error, 'network')
  assert.equal(s.latest().retryVersion, project.version)
  await s.check()
  await s.confirm()
  await flush()
  assert.equal(s.latest().retryVersion, undefined)
  assert.equal(s.calls[2][0], 'check_cloud_build_ready')
  assert.equal(s.calls[2][1].version, project.version)
  assert.equal(s.calls[3][0], 'trigger_cloud_build')
  assert.equal(s.calls[3][1].version, project.version)
})

test('tag_exists stops release without overwriting and clears retryVersion', async t => {
  const s = setup(t, ['network', 'tag_exists'])
  await s.check()
  assert.equal(s.latest().retryVersion, project.version)
  await s.check()
  assert.equal(s.latest().error, 'tag_exists')
  assert.equal(s.latest().retryVersion, undefined)
  assert.equal(s.calls.some(([cmd]) => cmd === 'trigger_cloud_build'), false)
})
