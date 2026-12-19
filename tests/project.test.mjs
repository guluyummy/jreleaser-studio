// Node 22.18+ or 24: node --test tests/*.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { blankConfig, configIsDirty, createProjectLoader } from '../src/utils/project.ts'
import { stageBatch, mergeArtifacts, stageArtifact } from '../src/utils/release.ts'

test('reverting edits restores clean state while pending drafts and changed artifacts remain dirty', () => {
  const saved = { ...blankConfig('C:/app'), name: 'app', artifacts: ['C:/app/out.zip'] }
  const edited = { ...saved, name: 'new', artifacts: ['C:\\app\\out.zip'] }
  assert.equal(configIsDirty(edited, saved, null), true)
  edited.name = saved.name
  assert.equal(configIsDirty(edited, saved, null), false)
  assert.equal(configIsDirty(edited, saved, ''), true)
  assert.equal(configIsDirty(edited, null, null), true)
  edited.artifacts.push('extra.zip')
  assert.equal(configIsDirty(edited, saved, null), true)
})

function workspace() {
  const loader = createProjectLoader()
  const commits = []
  const errors = []
  let form
  return {
    commits, loader, errors,
    get form() { return form },
    open(dir, read = async () => null, scan = async () => ({})) {
      return loader.load(dir, read, scan, result => {
        form = result.config
        commits.push(result)
      }, form ? error => errors.push(error) : undefined)
    },
  }
}

test('keep current form while loading, then fill YAML gaps from scan without changing the saved baseline', async () => {
  const app = workspace()
  await app.open('/A', async () => 'project: {name: old, license: MIT}\ndistributions: {app: {artifacts: [old.zip]}}')
  assert.deepEqual(app.form.artifacts, ['/A/old.zip'])
  const order = []
  const task = app.open('/B', async () => {
    order.push('read')
    return 'project: {name: yaml}\nrelease: {github: {owner: org}}'
  }, async () => {
    order.push('scan')
    return { name: 'scan', owner: 'wrong', repo: 'repo', version: '1.2' }
  })
  assert.deepEqual(app.form.artifacts, ['/A/old.zip'])
  await task
  assert.deepEqual(order, ['read', 'scan'])
  assert.deepEqual(app.form, { ...blankConfig('/B'), owner: 'org', repo: 'repo', version: '1.2', name: 'yaml' })
  assert.equal(app.commits.at(-1).saved.repo, '')
  await app.open('/C')
  assert.deepEqual(app.form, blankConfig('/C'))
  assert.equal(app.commits.at(-1).exists, false)
})

for (const phase of ['read', 'scan']) {
  test(`out-of-order ${phase} cannot commit even after A → B → A`, async () => {
    const app = workspace()
    const gate = Promise.withResolvers()
    const started = Promise.withResolvers()
    const wait = () => { started.resolve(); return gate.promise }
    let scans = 0
    const old = app.open('/A', phase === 'read' ? wait : undefined, () => { scans++; return wait() })
    await started.promise
    await app.open('/B')
    await app.open('/A', async () => 'project: {name: latest}')
    gate.resolve(phase === 'read' ? 'project: {name: stale}' : { name: 'stale' })
    await old
    assert.equal(scans, phase === 'scan' ? 1 : 0)
    assert.deepEqual(app.commits.map(r => r.config.name), ['', 'latest'])
    assert.equal(app.form.name, 'latest')
  })
}

test('failed switch preserves edits, artifacts and the active session until a successful retry', async () => {
  const app = workspace()
  await app.open('/A')
  const id = app.loader.current()
  app.form.description = 'unsaved'
  app.form.artifacts = ['/A/new.zip']
  await app.open('/B', async () => { throw Error() })
  await app.open('/C', async () => 'project: [')
  assert.deepEqual(app.errors, ['read', 'parse'])
  assert.equal(app.loader.current(), id)
  assert.equal(app.commits.length, 1)
  assert.deepEqual(app.form, { ...blankConfig('/A'), description: 'unsaved', artifacts: ['/A/new.zip'] })
  await app.open('/B', async () => null, async () => { throw Error() })
  assert.equal(app.commits.at(-1).scanFailed, true)
  assert.notEqual(app.loader.current(), id)
})

test('initial read and parse errors protect existing files and allow scan fallback', async () => {
  const app = workspace()
  await app.open('/B', async () => { throw Error() }, async () => ({ repo: 'new' }))
  assert.equal(app.commits.at(-1).error, 'read')
  assert.equal(app.commits.at(-1).exists, true)
  assert.equal(app.form.repo, 'new')
  const fresh = workspace()
  await fresh.open('/C', async () => 'project: [', async () => { throw Error() })
  assert.equal(fresh.commits.at(-1).error, 'parse')
  assert.equal(fresh.commits.at(-1).scanFailed, true)
  assert.deepEqual(fresh.form, blankConfig('/C'))
})

test('stale staging result cannot merge into another project or start a second copy', async () => {
  const app = workspace()
  await app.open('/A')
  const id = app.loader.current()
  const gate = Promise.withResolvers()
  let copies = 0
  const task = stageBatch(['a b.zip', 'c d.zip'], () => { copies++; return gate.promise },
    () => id === app.loader.current(), () => assert.fail('stale commit'))
  await app.open('/B')
  gate.resolve({ wasRenamed: true, stagedPath: '/A/a-b.zip' })
  await task
  assert.equal(copies, 1)
})

test('stage failures preserve the source, retry replaces it, and unrelated records survive', async () => {
  const source = 'C:\\out\\my app.zip'
  const other = await stageArtifact('/has spaces/plain.zip', () => assert.fail('unexpected copy'))
  assert.equal(other.error, undefined)
  for (const code of ['source_missing', 'invalid_project', 'unsafe_path', 'staging_failed', 'unknown']) {
    const failure = await stageArtifact(source, async () => { throw code })
    assert.deepEqual(failure, { source, path: source, error: code === 'unknown' ? 'staging_failed' : code })
    const retry = await stageArtifact(source, async () => ({ stagedPath: 'my-app.zip', wasRenamed: true }))
    const records = mergeArtifacts([failure, other], [retry, retry])
    assert.deepEqual(records, [{ source, path: 'my-app.zip' }, other])
  }
})
