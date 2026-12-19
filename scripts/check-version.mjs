import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { load } from 'js-yaml'

// Select the application package explicitly. Dependency versions can coincide with ours.
function rustVersion(section) {
  return section?.match(/^version\s*=\s*"([^"]+)"/m)?.[1]
}

export function checkVersions(target = '', read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')) {
  const pkg = JSON.parse(read('package.json'))
  const lock = JSON.parse(read('package-lock.json'))
  const manifest = read('src-tauri/Cargo.toml').split(/^\[/m).find(s => s.startsWith('package]'))
  const locked = read('src-tauri/Cargo.lock').split(/^\[\[package\]\]/m)
    .find(s => /^name\s*=\s*"jreleaser-desktop"\s*$/m.test(s))
  const actual = {
    'package-lock.json': lock.version,
    'package-lock.json packages[""]': lock.packages?.['']?.version,
    'src-tauri/tauri.conf.json': JSON.parse(read('src-tauri/tauri.conf.json')).version,
    'src-tauri/Cargo.toml': rustVersion(manifest),
    'src-tauri/Cargo.lock': rustVersion(locked),
    'jreleaser.yml': load(read('jreleaser.yml'))?.project?.version,
  }
  if (target) actual['release version'] = target.replace(/^v/, '')
  if (typeof pkg.version !== 'string' || !pkg.version) throw new Error('Missing package.json version')
  const mismatches = Object.entries(actual).filter(([, value]) => value !== pkg.version)
  if (mismatches.length) {
    throw new Error(`Expected ${pkg.version} from package.json. Check ${mismatches.map(([name]) => name).join(', ')}`)
  }
  return pkg.version
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log(`Verified Studio ${checkVersions(process.argv[2])}`)
}
