import test from 'node:test'
import assert from 'node:assert/strict'
import { load } from 'js-yaml'
import { blankConfig, configIsDirty, createProjectLoader } from '../src/utils/project.ts'
import { allowProjectSwitch, bumpVersion, dumpYaml, editorView, parseDraft, sameProject, withProjectVersion } from '../src/utils/projectEditor.ts'
import { runWorkflow } from '../src/utils/release.ts'

const unexpected = () => assert.fail('unexpected action')
const base = blankConfig('/A')

test('reselection normalizes separators and trailing slashes without matching an empty folder to root', () => {
  assert.equal(sameProject('C:\\A', 'C:/A/'), true)
  assert.equal(sameProject('/A/', '/A'), true)
  assert.equal(sameProject('', '/'), false)
  assert.equal(sameProject('/A', '/B'), false)
})

test('scan results still need saving for release but do not prompt on switch', async () => {
  let result
  await createProjectLoader().load('/A', async () => null, async () => ({ name: 'scan' }), r => { result = r })
  assert.equal(configIsDirty(result.config, result.saved, null), true)
  assert.equal(await allowProjectSwitch({ ...result.config }, result.config, null, unexpected, unexpected), true)
  assert.equal(await allowProjectSwitch(base, result.config, null, async () => 'cancel', unexpected), false)
})

for (const [kind, config, draft] of [
  ['form', { ...base, description: 'unsaved' }, null],
  ['artifact', { ...base, artifacts: ['/A/new.zip'] }, null],
  ['draft', base, 'project: ['],
  ['empty draft', base, ''],
]) {
  test(`${kind} changes require explicit consent to discard`, async () => {
    assert.equal(await allowProjectSwitch(config, base, draft, async () => 'cancel', unexpected), false)
    assert.equal(await allowProjectSwitch(config, base, draft, async () => 'discard', unexpected), true)
  })
}

test('switch waits for save and stops on overwrite cancellation or failure', async () => {
  const attempt = save => allowProjectSwitch({ ...base, name: 'new' }, base, null, async () => 'save', save)
  assert.equal(await attempt(async () => null), false)
  await assert.rejects(attempt(async () => { throw Error('write failed') }), /write failed/)
  assert.equal(await attempt(async () => 'saved'), true)
})

test('draft blocks form access until applied or discarded, then regenerates from updated form and artifacts', () => {
  const initial = { ...base, version: '1.2.3-SNAPSHOT', description: 'old', artifacts: ['/A/old.zip'] }
  const draft = dumpYaml(initial).replace('description: old', 'description: edited')
  for (const text of [draft, '', 'project: [']) assert.equal(editorView('form', text), 'yaml')
  assert.throws(() => parseDraft('project: [', '/A'))
  assert.equal(parseDraft('[]', '/A'), null)
  const applied = parseDraft(draft, '/A')
  assert.equal(editorView('form', null), 'form')
  assert.equal(applied.description, 'edited')
  const next = { ...applied, version: bumpVersion(applied.version), artifacts: ['/A/new.zip'] }
  const roundTrip = parseDraft(dumpYaml(next), '/A')
  assert.equal(roundTrip.version, '1.2.4-SNAPSHOT')
  assert.deepEqual(roundTrip.artifacts, ['/A/new.zip'])
  assert.equal(roundTrip.description, 'edited')
})

test('snapshot survives load, YAML preview, description-only save and dry run', async () => {
  const version = '1.2.3-SNAPSHOT'
  let disk = `project: {name: app, version: ${version}}`
  let result
  await createProjectLoader().load('/A', async () => disk, async () => ({ version: 'other' }), r => { result = r })
  assert.equal(result.saved.version, version)
  assert.equal(result.config.version, version)
  const form = parseDraft(dumpYaml(result.config), '/A')
  assert.equal(form.version, version)
  assert.equal(withProjectVersion('Save?', 'Version', form), `Save?\n\nVersion ${version}`)
  form.description = 'edited'
  const ran = await runWorkflow('dryRun', {
    configExists: true, isDirty: configIsDirty(form, result.saved, null), stagingFailed: false,
    save: async () => { disk = dumpYaml(form); return true },
    run: async dryRun => {
      assert.equal(dryRun, true)
      assert.equal(load(disk).project.description, 'edited')
      assert.equal(load(disk).project.version, version)
    },
  })
  assert.equal(ran, true)
})
