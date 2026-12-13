import test from 'node:test'
import assert from 'node:assert/strict'
import { dump, load } from 'js-yaml'
import { blankConfig, configFromParsed, githubRelease } from '../src/utils/project.ts'
import { translateError, translateErrors } from '../src/utils/errorTranslator.ts'

test('GitHub YAML defaults to numeric connection and read timeouts in seconds', () => {
  const github = githubRelease({ ...blankConfig('/app'), owner: ' org ', repo: ' app ' })
  assert.deepEqual(load(dump({ release: { github } })).release.github, {
    owner: 'org', name: 'app', overwrite: true, connectTimeout: 60, readTimeout: 300,
  })
})

test('existing timeout overrides survive regeneration and missing fields get defaults', () => {
  for (const github of [{}, { readTimeout: 600 }, { connectTimeout: 90, readTimeout: 420 }]) {
    const config = { ...blankConfig('/app'), ...configFromParsed({ release: { github } }, '/app') }
    assert.deepEqual(githubRelease(config), { overwrite: true, connectTimeout: 60, readTimeout: 300, ...github })
  }
})

test('timeout variants share one actionable bilingual upload diagnostic', () => {
  const lines = ['java.net.SocketTimeoutException', 'READ TIMED OUT', 'java.net.SocketTimeoutException: Read timed out']
  for (const line of lines) {
    assert.equal(translateError(line).action, '上传安装包超时，请检查网络连接、开启代理 TUN 模式，或稍后重试。')
    assert.match(translateError(line, 'en').action, /TUN mode/)
  }
  assert.deepEqual(translateErrors(lines).map(d => d.id), ['upload-timeout'])
  assert.equal(translateError('connection refused').id, 'network-failure')
})
