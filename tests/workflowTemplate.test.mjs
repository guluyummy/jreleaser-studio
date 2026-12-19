import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { load } from 'js-yaml'

const source = readFileSync(new URL('../src-tauri/src/cloud_build/template.rs', import.meta.url), 'utf8')
const workflows = {
  repository: load(readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')),
  tauri: load(source.split('const TAURI_TEMPLATE: &str = r#"')[1].split('"#;')[0]),
  generic: load(source.split('const GENERIC_TEMPLATE: &str = r#"')[1].split('"#;')[0]),
}
const platforms = ['macos', 'windows']

for (const [kind, workflow] of Object.entries(workflows)) {
  const { jobs } = workflow
  test(`${kind} selects independent platform jobs and identifies dispatches`, () => {
    assert.deepEqual(workflow.on.push.tags, ['v*'])
    const inputs = workflow.on.workflow_dispatch.inputs
    assert.equal(inputs.target.type, 'choice')
    assert.deepEqual(inputs.target.options, ['all', 'windows', 'macos'])
    assert.equal(inputs.target.default, 'all')
    for (const field of ['version', 'request_id', 'expected_sha']) {
      assert.equal(inputs[field].type, 'string')
      assert.equal(inputs[field].required, false)
    }
    assert.equal(workflow['run-name'], "${{ inputs.request_id && format('JRS {0} {1}', inputs.target, inputs.request_id) || format('Release {0}', inputs.version || github.ref_name) }}")
    assert.equal(workflow.concurrency.group, "release-${{ inputs.version || (github.event_name == 'push' && github.ref_name) || format('v0.1.0-dev.{0}', github.sha) }}")
    assert.equal(workflow.concurrency['cancel-in-progress'], false)
    assert.equal(workflow.permissions.contents, 'read')
    for (const platform of platforms) {
      const job = jobs[platform]
      assert.equal(job['runs-on'], `${platform}-latest`)
      assert.equal(job['timeout-minutes'], 30)
      assert.equal(job.if, `(github.event_name == 'push' || inputs.target == 'all' || inputs.target == '${platform}') && (!inputs.expected_sha || inputs.expected_sha == github.sha)`)
      const check = job.steps.findIndex(step => step.run === 'node scripts/check-version.mjs "$RELEASE_VERSION"')
      if (kind === 'repository') {
        const ci = job.steps.findIndex(step => step.run === 'npm ci')
        const build = job.steps.findIndex(step => step.name === 'Build Tauri bundles')
        assert.ok(ci >= 0 && ci < check && check < build)
        assert.equal(job.steps[check].shell, 'bash')
        assert.equal(job.steps[check].env.RELEASE_VERSION, "${{ inputs.version || (github.event_name == 'push' && github.ref_name) || '' }}")
        const verify = job.steps[build + 1].run
        assert.match(verify, /package\.json/)
        if (platform === 'macos') {
          assert.match(verify, /CFBundleShortVersionString.*Contents\/Info\.plist/)
          assert.match(verify, /\$actual != "\$expected"/)
        } else {
          assert.match(verify, /src-tauri\/target\/release\/jreleaser-desktop\.exe.*ProductVersion/)
          assert.match(verify, /\$Matches\[1\] -ne \$expected/)
        }
      } else {
        assert.doesNotMatch(JSON.stringify(job.steps), /check-version\.mjs|CFBundleShortVersionString|ProductVersion/)
      }
      assert.equal(job.strategy, undefined)
      if (kind === 'generic') {
        assert.match(job.steps.at(-1).run, /TODO/)
        assert.equal(job.permissions, undefined)
        assert.equal(jobs.release, undefined)
      } else {
        assert.equal(job.steps.at(-1).with.name, `installers-${platform}`)
      }
    }
    if (kind === 'repository') {
      const verify = jobs.macos.steps.find(step => step.name?.startsWith('Verify macOS')).run
      assert.equal(verify.match(/codesign --verify --deep --strict/g).length, 2)
      assert.match(verify, /hdiutil verify/)
    }
  })

  test(`${kind} fails explicitly when the branch advances`, () => {
    const mismatch = jobs.sha_mismatch
    assert.equal(mismatch.if, 'inputs.expected_sha && inputs.expected_sha != github.sha')
    assert.equal(mismatch.needs, undefined)
    assert.match(mismatch.steps[0].run, /::error::.*expected_sha/)
    assert.match(mismatch.steps[0].run, /exit 1/)
  })

  if (kind === 'generic') continue
  const release = jobs.release
  const upload = release.steps.at(-1)
  test(`${kind} requires success on every requested platform`, () => {
    assert.deepEqual(release.needs, platforms)
    assert.equal(release.permissions.contents, 'write')
    assert.equal(release['timeout-minutes'], 30)
    assert.equal(release.if, [
      '!cancelled()',
      "((inputs.target == 'windows' && needs.macos.result == 'skipped') || needs.macos.result == 'success')",
      "((inputs.target == 'macos' && needs.windows.result == 'skipped') || needs.windows.result == 'success')",
    ].join(' && '))
    assert.equal(upload.env.VERSION, '${{ inputs.version }}')
    assert.equal(upload.env.TARGET, "${{ inputs.target || 'all' }}")
    assert.doesNotMatch(upload.run, /\$\{\{.*inputs/)
  })

  test(`${kind} validates and uploads only selected draft assets`, { skip: process.platform === 'win32' }, t => {
    const cwd = mkdtempSync(join(process.cwd(), '.workflow-test-'))
    t.after(() => rmSync(cwd, { recursive: true, force: true }))
    const sha = 'abcdef0123'.repeat(4)
    const run = (script, env) => spawnSync('bash', ['-c', script], {
      cwd, encoding: 'utf8', env: { PATH: process.env.PATH, GITHUB_REF_NAME: 'v1.0', GITHUB_EVENT_NAME: 'push', GITHUB_SHA: sha, COMMIT: sha, TARGET: 'all', ...env },
    })
    const packages = ['dmg/My App.dmg', 'nsis/My App.exe', 'msi/My App.msi']
    for (const file of packages) {
      const path = join(cwd, 'src-tauri/target/release/bundle', file)
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(path, 'fixture')
    }
    if (kind === 'tauri') {
      for (const platform of platforms) {
        const result = run(jobs[platform].steps.find(step => step.name === 'Collect installers').run)
        assert.equal(result.status, 0, result.stderr)
      }
      renameSync(join(cwd, 'release-bundles'), join(cwd, 'installers'))
    } else {
      mkdirSync(join(cwd, 'installers'))
      for (const ext of ['dmg', 'app.tar.gz', 'exe', 'msi']) writeFileSync(join(cwd, `installers/My App.${ext}`), 'fixture')
    }
    const script = `gh() {
      if [[ $2 == view ]]; then
        [[ $4 == --json && $5 == isDraft,targetCommitish ]] || return 1
        [[ $DRAFT != missing ]] || { echo 'release not found' >&2; return 1; }
        [[ $DRAFT != unavailable ]] || return 1
        printf '%s\\t%s\\n' "$DRAFT" "$COMMIT"
      else
        printf '%s\\n' "$@"
      fi
    }
    ${upload.run}`
    const mac = kind === 'tauri' ? ['dmg'] : ['dmg', 'app.tar.gz']
    const win = ['exe', 'msi']
    const dispatch = { GITHUB_EVENT_NAME: 'workflow_dispatch', VERSION: 'v2.0-rc+9' }
    for (const [TARGET, extensions] of [['all', [...mac, ...win]], ['windows', win], ['macos', mac]]) {
      for (const [DRAFT, command] of [['missing', 'create'], ['true', 'upload']]) {
        const result = run(script, { ...dispatch, TARGET, DRAFT })
        assert.equal(result.status, 0, result.stderr)
        const args = result.stdout.trim().split('\n')
        assert.deepEqual(args.slice(0, 3), ['release', command, dispatch.VERSION])
        if (command === 'create') {
          assert.ok(args.includes('--draft') && args.includes('--prerelease'))
          assert.equal(args[args.indexOf('--target') + 1], sha)
        } else {
          assert.ok(args.includes('--clobber'))
        }
        assert.deepEqual(args.filter(arg => arg.startsWith('installers/')), extensions.map(ext => `installers/My App.${ext}`))
      }
    }
    assert.equal(run(script, { DRAFT: 'true' }).stdout.split('\n')[2], 'v1.0')
    assert.equal(run(script, { ...dispatch, VERSION: '', DRAFT: 'true' }).stdout.split('\n')[2], `v0.1.0-dev.${sha}`)
    for (const COMMIT of ['f'.repeat(40), sha.slice(0, 12), 'main', 'null', '']) {
      const rejected = run(script, { ...dispatch, TARGET: 'windows', DRAFT: 'true', COMMIT })
      assert.equal(rejected.status, 1)
      assert.match(rejected.stdout, /Draft source SHA/)
      assert.doesNotMatch(rejected.stdout, /upload|create/)
    }
    const unavailable = run(script, { DRAFT: 'unavailable' })
    assert.equal(unavailable.status, 1)
    assert.match(unavailable.stdout, /Cannot verify/)
    assert.doesNotMatch(unavailable.stdout, /upload|create/)
    for (const VERSION of ['--help', 'v1..2', 'v1.lock', 'v1\n2', 'v1$(id)']) {
      const invalid = run(script, { ...dispatch, VERSION, DRAFT: 'missing' })
      assert.equal(invalid.status, 1)
      assert.match(invalid.stdout, /Invalid version/)
    }
    const published = run(script, { DRAFT: 'false' })
    assert.equal(published.status, 1)
    assert.match(published.stdout, /already published/)
    assert.doesNotMatch(published.stdout, /upload|create/)
    for (const [ext, target] of [['msi', 'macos'], ['dmg', 'windows']]) {
      const path = join(cwd, `installers/My App.${ext}`)
      rmSync(path)
      const incomplete = run(script, { DRAFT: 'true' })
      assert.equal(incomplete.status, 1)
      assert.ok(incomplete.stdout.includes(`Missing .${ext}`))
      assert.equal(run(script, { ...dispatch, TARGET: target, DRAFT: 'true' }).status, 0)
      writeFileSync(path, 'fixture')
    }
  })
}
