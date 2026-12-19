import { dump as yamlDump, load as yamlLoad } from 'js-yaml'
import { blankConfig, configFromParsed, configIsDirty, githubRelease, toPosix, type ProjectConfigState } from './project.ts'

const DISTRIBUTION_KEY = 'app'

/**
 * 把版本字符串的最后一个数字段 +1：`1.0.0`→`1.0.1`，`1.2`→`1.3`，
 * `1.0.0-SNAPSHOT`→`1.0.1-SNAPSHOT`（后缀原样保留），`v1`→`v2`；
 * 空值填 `0.0.1`；无数字段时原样返回。
 */
export function bumpVersion(version: string): string {
  const trimmed = version.trim()
  if (!trimmed) return '0.0.1'
  // 最后一个数字段：从尾部向前找连续数字
  let end = trimmed.length
  while (end > 0 && !/[0-9]/.test(trimmed[end - 1])) end -= 1
  if (end === 0) return trimmed
  let start = end
  while (start > 0 && /[0-9]/.test(trimmed[start - 1])) start -= 1
  const current = Number.parseInt(trimmed.slice(start, end), 10)
  if (Number.isNaN(current)) return trimmed
  return `${trimmed.slice(0, start)}${current + 1}${trimmed.slice(end)}`
}


/** 计算产物相对项目目录的路径；不在目录内返回 null（由调用方提示警告）。 */
export function relativeOrNull(projectDir: string, target: string): string | null {
  if (!projectDir) return null
  const dir = toPosix(projectDir).replace(/\/+$/, '')
  const file = toPosix(target)
  if (file === dir) return null
  if (file.startsWith(`${dir}/`)) {
    return file.slice(dir.length + 1)
  }
  return null
}

/** 仅保留 YAML 顶层中存在且非空的字段；key 顺序稳定，便于人读与测试比对。 */
function buildConfigObject(config: ProjectConfigState): Record<string, unknown> {
  const project: Record<string, unknown> = {}
  if (config.name.trim()) project.name = config.name.trim()
  if (config.version.trim()) project.version = config.version.trim()
  if (config.description.trim()) project.description = config.description.trim()
  if (config.copyright.trim()) project.copyright = config.copyright.trim()
  const authors = config.authors.split(/[,，]/).map((s) => s.trim()).filter(Boolean)
  if (authors.length) project.authors = authors
  if (config.license.trim()) project.license = config.license.trim()
  const links: Record<string, string> = {}
  if (config.homepage.trim()) links.homepage = config.homepage.trim()
  if (config.documentation.trim()) links.documentation = config.documentation.trim()
  if (Object.keys(links).length) project.links = links
  if (config.javaGroupId.trim()) {
    project.languages = { java: { groupId: config.javaGroupId.trim() } }
  }

  const obj: Record<string, unknown> = {}
  if (Object.keys(project).length) obj.project = project
  obj.release = { github: githubRelease(config) }
  obj.checksum = { algorithms: ['SHA-256'] }

  const artifacts = config.artifacts
    .map((abs) => {
      const rel = relativeOrNull(config.projectDir, abs)
      return { path: rel ?? toPosix(abs) }
    })
  if (artifacts.length) {
    obj.distributions = { [DISTRIBUTION_KEY]: { artifacts } }
  }
  return obj
}

export function dumpYaml(config: ProjectConfigState): string {
  return yamlDump(buildConfigObject(config), { lineWidth: 120, noRefs: true })
}

export function parseDraft(text: string, projectDir: string) {
  const parsed = yamlLoad(text)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  return { ...blankConfig(projectDir), ...configFromParsed(parsed, projectDir) }
}

export function withProjectVersion(prompt: string, label: string, config: ProjectConfigState) {
  return `${prompt}\n\n${label} ${config.version.trim()}`
}

export function editorView(view: 'form' | 'yaml', draft: string | null) {
  return draft === null ? view : 'yaml'
}

export function sameProject(a: string, b: string) {
  const normalize = (path: string) => toPosix(path).replace(/\/+$/, '') || '/'
  return a && b ? normalize(a) === normalize(b) : a === b
}

// 自动扫描只影响保存判断。离开时只保护相对加载后或最近保存时的用户改动。
export async function allowProjectSwitch(config: ProjectConfigState, baseline: ProjectConfigState, draft: string | null,
  choose: () => Promise<'save' | 'discard' | 'cancel'>, save: () => Promise<string | null>) {
  if (!configIsDirty(config, baseline, draft)) return true
  const choice = await choose()
  if (choice === 'save') return (await save()) !== null
  return choice === 'discard'
}
