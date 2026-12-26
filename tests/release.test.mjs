import test from 'node:test'
import assert from 'node:assert/strict'
import { runWorkflow } from '../src/utils/release.ts'
import { zh } from '../src/i18n/zh.ts'
import { en } from '../src/i18n/en.ts'

const ready = { status: 'ok', hasGit: true, hasOrigin: true, repoExists: true, empty: false, defaultBranch: 'trunk', ready: true }
const empty = { ...ready, empty: true, ready: false }
const missing = { ...empty, repoExists: false, empty: null, defaultBranch: null }

function scenario({ checks = [ready], cancel, fail, ...options } = {}) {
  const calls = []
  const step = async name => {
    calls.push(name)
    if (fail === name) throw Error(name)
    return cancel !== name
  }
  return {
    calls,
    start: action => runWorkflow(action, {
      configExists: true, isDirty: false, stagingFailed: false,
      save: () => step('save'),
      check: async () => { await step('check'); return checks.shift() },
      confirmRepair: () => step('repair?'),
      ensure: () => step('ensure'),
      confirmRelease: () => step('publish?'),
      run: dryRun => step(dryRun ? 'dry' : 'publish'),
      ...options,
    }),
  }
}

test('existing unchanged config and a ready non-main default branch skip writes and setup', async () => {
  const flow = scenario()
  assert.equal(await flow.start('publish'), true)
  assert.deepEqual(flow.calls, ['check', 'publish?', 'publish'])
})

for (const action of ['prepare', 'publish', 'dryRun']) {
  test(`${action} stops before remote operations if saving fails or is cancelled`, async () => {
    const cancelled = scenario({ configExists: false, cancel: 'save' })
    assert.equal(await cancelled.start(action), false)
    assert.deepEqual(cancelled.calls, ['save'])
    const failed = scenario({ isDirty: true, fail: 'save' })
    await assert.rejects(failed.start(action), /save/)
    assert.deepEqual(failed.calls, ['save'])
  })
}

test('dry run saves changes but never prepares a remote', async () => {
  const flow = scenario({ isDirty: true })
  await flow.start('dryRun')
  assert.deepEqual(flow.calls, ['save', 'dry'])
})

for (const action of ['prepare', 'publish']) {
  test(`${action} asks once before setup, then verifies actual readiness`, async () => {
    for (const initial of [missing, empty]) {
      const flow = scenario({ isDirty: true, checks: [initial, ready] })
      assert.equal(await flow.start(action), true)
      const expected = ['save', 'check', 'repair?', 'ensure', 'check']
      if (action === 'publish') expected.push('publish?', 'publish')
      assert.deepEqual(flow.calls, expected)
    }
  })
  test(`${action} blocks mismatches, missing default branches, and unknown remotes`, async () => {
    for (const status of ['origin_mismatch', 'branch_missing', 'network', 'ok']) {
      const state = { ...ready, status, ready: false, empty: status === 'ok' ? null : false }
      const flow = scenario({ checks: [state] })
      assert.equal(await flow.start(action), false)
      assert.deepEqual(flow.calls, ['check'])
      const recheck = scenario({ checks: [empty, state] })
      assert.equal(await recheck.start(action), false)
      assert.deepEqual(recheck.calls, ['check', 'repair?', 'ensure', 'check'])
    }
  })
}

test('no publish after staging failure, declined confirmation, dialog failure, or setup failure', async () => {
  const blocked = scenario({ stagingFailed: true, isDirty: true })
  assert.equal(await blocked.start('publish'), false)
  assert.deepEqual(blocked.calls, [])
  for (const cancel of ['repair?', 'ensure', 'publish?']) {
    const flow = scenario({ checks: [empty, ready], cancel })
    assert.equal(await flow.start('publish'), false)
    assert.equal(flow.calls.at(-1), cancel)
    const failure = scenario({ checks: [empty, ready], fail: cancel })
    await assert.rejects(failure.start('publish'))
    assert.equal(failure.calls.at(-1), cancel)
  }
})

test('each localized confirmation includes the target and selected visibility', () => {
  for (const dict of [zh, en]) {
    const env = dict.pipeline.env
    for (const visibility of [env.public, env.private]) {
      const message = env.confirmMessage('/folder', 'team/app', visibility, env.emptyRepo)
      assert.ok(message.includes('https://github.com/team/app'))
      assert.ok(message.includes('/folder'))
      assert.ok(message.includes(visibility))
    }
    assert.ok(dict.pipeline.releaseConfirmMessage('/folder', 'team/app').includes('team/app'))
  }
})

test('publish checks tag existence before confirmation and stops without overwriting when tag exists', async () => {
  const flow = scenario({
    checkTag: async () => {
      flow.calls.push('checkTag')
      throw new Error('tag_exists')
    },
  })
  await assert.rejects(flow.start('publish'), /tag_exists/)
  assert.deepEqual(flow.calls, ['check', 'checkTag'])

  const dry = scenario({
    checkTag: async () => {
      dry.calls.push('checkTag')
      throw new Error('should not run on dryRun')
    },
  })
  assert.equal(await dry.start('dryRun'), true)
  assert.deepEqual(dry.calls, ['dry'])
})
