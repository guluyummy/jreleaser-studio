import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { checkVersions } from '../scripts/check-version.mjs'

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const version = JSON.parse(read('package.json')).version

test('local manifests, lockfiles and release target agree on the Studio version', () => {
  assert.equal(checkVersions(), version)
  assert.equal(checkVersions(`v${version}`), version)
  assert.equal(checkVersions(version), version)
})

test('check-version CLI fails a mismatched release before compilation', () => {
  const result = spawnSync(process.execPath, ['scripts/check-version.mjs', `v${version}-different`], { encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /release version/)
})

test('drift in any secondary manifest or missing Rust lock entry is rejected', () => {
  const mutations = {
    'package-lock.json': s => s.replace(`"version": "${version}"`, '"version": "0.0.0-test"'),
    'src-tauri/Cargo.toml': s => s.replace('[package]', '[missing]'),
    'src-tauri/Cargo.lock': s => s.replace('name = "jreleaser-desktop"', 'name = "other"'),
    'src-tauri/tauri.conf.json': () => '{}',
    'jreleaser.yml': () => 'project: {}',
  }
  for (const [path, mutate] of Object.entries(mutations)) {
    assert.throws(() => checkVersions('', file => file === path ? mutate(read(file)) : read(file)),
      error => error.message.includes(path))
  }
  const lock = JSON.parse(read('package-lock.json'))
  delete lock.packages[''].version
  assert.throws(() => checkVersions('', file => file === 'package-lock.json' ? JSON.stringify(lock) : read(file)), /packages/)
})
