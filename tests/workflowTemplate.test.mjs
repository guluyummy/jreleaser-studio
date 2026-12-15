import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { load } from 'js-yaml'

const source = readFileSync(new URL('../src-tauri/src/cloud_build/template.rs', import.meta.url), 'utf8')
const { jobs } = load(source.split('const TAURI_TEMPLATE: &str = r#"')[1].split('"#;')[0])

test('Tauri workflow collects installers and updates drafts only', { skip: process.platform === 'win32' }, t => {
  const cwd = mkdtempSync(join(process.cwd(), '.workflow-test-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const run = (script, env) => spawnSync('bash', ['-c', script], {
    cwd, encoding: 'utf8', env: { PATH: process.env.PATH, GITHUB_REF_NAME: 'v1.0', GITHUB_EVENT_NAME: 'push', GITHUB_SHA: 'abc1234', ...env },
  })
  const packages = ['dmg/My App.dmg', 'nsis/My App.exe', 'msi/My App.msi']
  for (const file of packages) {
    const path = join(cwd, 'src-tauri/target/release/bundle', file)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, 'fixture')
  }
  const collect = jobs.build.steps.find(step => step.name === 'Collect installers').run
  for (const RUNNER_OS of ['macOS', 'Windows']) {
    const result = run(collect, { RUNNER_OS })
    assert.equal(result.status, 0, result.stderr)
  }
  renameSync(join(cwd, 'release-bundles'), join(cwd, 'installers'))
  const script = `gh() {
    if [[ $2 == view ]]; then
      [[ $DRAFT != missing ]] || return 1
      echo "$DRAFT"
    else
      printf '%s\\n' "$@"
    fi
  }
  ${jobs.release.steps.at(-1).run}`
  for (const [DRAFT, command] of [['missing', 'create'], ['true', 'upload']]) {
    const result = run(script, { DRAFT })
    assert.equal(result.status, 0, result.stderr)
    const args = result.stdout.trim().split('\n')
    assert.equal(args[1], command)
    if (command === 'create') assert.ok(args.includes('--draft'))
    assert.deepEqual(args.filter(arg => arg.startsWith('installers/')), packages.map(file => `installers/${file.split('/')[1]}`))
  }
  const published = run(script, { DRAFT: 'false' })
  assert.equal(published.status, 1)
  assert.match(published.stdout, /already published/)
  assert.doesNotMatch(published.stdout, /upload|create/)
  rmSync(join(cwd, 'installers/My App.msi'))
  const incomplete = run(script, { DRAFT: 'true' })
  assert.equal(incomplete.status, 1)
  assert.match(incomplete.stdout, /Missing .msi/)
})
