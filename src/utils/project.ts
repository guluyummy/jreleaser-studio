import { load as yamlLoad } from 'js-yaml'

export type ProjectConfigState = {
  projectDir: string
  name: string
  version: string
  description: string
  owner: string
  repo: string
  connectTimeout?: number
  readTimeout?: number
  artifacts: string[]
  /** 以下为引擎校验必填的项目元数据（可选填，留空不写入；不填则预演/发布会被引擎校验拦下） */
  javaGroupId: string
  copyright: string
  authors: string
  license: string
  homepage: string
  documentation: string
}

/** 后端 scan_project_info 返回结构（字段均可空）。 */
type ScanProjectInfo = {
  owner: string | null
  repo: string | null
  name: string | null
  version: string | null
}

/** 分发分发 key：与 YAML 中 distributions.<key> 一致，固定为 app（与官方 init 模板默认一致）。 */
const DISTRIBUTION_KEY = 'app'

export function toPosix(path: string): string {
  return path.replace(/\\/g, '/')
}

export function githubRelease(config: ProjectConfigState) {
  const github: Record<string, unknown> = {}
  if (config.owner.trim()) github.owner = config.owner.trim()
  if (config.repo.trim()) github.name = config.repo.trim()
  github.overwrite = true
  github.connectTimeout = config.connectTimeout ?? 60
  github.readTimeout = config.readTimeout ?? 300
  return github
}

export function blankConfig(projectDir: string): ProjectConfigState {
  return {
    projectDir, name: '', version: '', description: '', owner: '', repo: '', artifacts: [],
    javaGroupId: '', copyright: '', authors: '', license: '', homepage: '', documentation: '',
  }
}

/** 从已解析的 YAML 对象回填表单状态；未知/缺失字段保持原样（仅覆盖能识别的字段）。 */
export function configFromParsed(parsed: unknown, projectDir: string): Partial<ProjectConfigState> {
  const patch: Partial<ProjectConfigState> = {}
  if (!parsed || typeof parsed !== 'object') return patch
  const root = parsed as Record<string, unknown>

  const project = (root.project ?? {}) as Record<string, unknown>
  if (typeof project.name === 'string') patch.name = project.name
  if (typeof project.version === 'string') patch.version = project.version
  if (typeof project.description === 'string') patch.description = project.description
  if (typeof project.copyright === 'string') patch.copyright = project.copyright
  if (typeof project.license === 'string') patch.license = project.license
  if (Array.isArray(project.authors)) {
    patch.authors = project.authors.filter((a): a is string => typeof a === 'string').join(', ')
  }
  const linksRaw = (project.links ?? {}) as Record<string, unknown>
  if (typeof linksRaw.homepage === 'string') patch.homepage = linksRaw.homepage
  if (typeof linksRaw.documentation === 'string') patch.documentation = linksRaw.documentation
  const languagesRaw = (project.languages ?? {}) as Record<string, unknown>
  const javaRaw = (languagesRaw.java ?? {}) as Record<string, unknown>
  if (typeof javaRaw.groupId === 'string') patch.javaGroupId = javaRaw.groupId

  const release = (root.release ?? {}) as Record<string, unknown>
  const github = (release.github ?? {}) as Record<string, unknown>
  for (const key of ['connectTimeout', 'readTimeout'] as const) {
    const seconds = github[key]
    if (typeof seconds === 'number' && Number.isSafeInteger(seconds) && seconds >= 0) patch[key] = seconds
  }
  if (typeof github.owner === 'string') patch.owner = github.owner
  if (typeof github.name === 'string') patch.repo = github.name
  else if (typeof github.repo === 'string') patch.repo = github.repo

  const distributions = (root.distributions ?? {}) as Record<string, unknown>
  const dist = ((distributions[DISTRIBUTION_KEY] ?? distributions.app ?? Object.values(distributions)[0]) ?? {}) as Record<string, unknown>
  const rawArtifacts = Array.isArray(dist.artifacts) ? dist.artifacts : []
  const absArtifacts: string[] = []
  for (const item of rawArtifacts) {
    const p = typeof item === 'string' ? item : item?.path
    if (typeof p !== 'string' || !p) continue
    const path = toPosix(p)
    absArtifacts.push(!projectDir || /^(?:[A-Za-z]:)?\//.test(path)
      ? path : toPosix(projectDir).replace(/\/+$/, '') + '/' + path.replace(/^\.\//, ''))
  }
  if (absArtifacts.length) patch.artifacts = absArtifacts
  return patch
}

export function configIsDirty(config: ProjectConfigState, saved: ProjectConfigState | null, draft: string | null) {
  if (draft !== null || !saved) return true
  const keys = Object.keys(config) as (keyof ProjectConfigState)[]
  return keys.some(key => key === 'artifacts'
    ? config.artifacts.length !== saved.artifacts.length || config.artifacts.some((path, i) => toPosix(path) !== toPosix(saved.artifacts[i]))
    : config[key] !== saved[key])
}

export type ProjectLoad = {
  config: ProjectConfigState
  saved: ProjectConfigState
  exists: boolean
  diskText: string | null | undefined
  error?: 'read' | 'parse'
  filled: string[]
  scanFailed: boolean
}

export function createProjectLoader() {
  let sequence = 0
  let session = 0
  return {
    current: () => session,
    async load(dir: string, read: () => Promise<string | null>, scan: () => Promise<ScanProjectInfo>,
      commit: (result: ProjectLoad, id: number) => void,
      reject?: (error: NonNullable<ProjectLoad['error']>) => void) {
      const id = ++sequence
      const saved = blankConfig(dir)
      let exists = true
      let diskText: string | null | undefined
      let error: ProjectLoad['error']
      try {
        const text = await read()
        diskText = text
        if (id !== sequence) return
        exists = text !== null
        if (text !== null) {
          try {
            const parsed = yamlLoad(text)
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
            Object.assign(saved, configFromParsed(parsed, dir))
          } catch { error = 'parse' }
        }
      } catch { error = 'read' }
      if (id !== sequence) return
      // 初次打开仍允许手动补全。切换失败时保留旧会话和产物暂存标识。
      if (error && (session || reject)) return reject?.(error)
      const config = { ...saved }
      const filled: string[] = []
      let scanFailed = false
      try {
        const info = await scan()
        for (const key of ['name', 'version', 'owner', 'repo'] as const) {
          const value = info[key]?.trim()
          if (value && !config[key].trim()) {
            config[key] = value
            filled.push(key + '=' + value)
          }
        }
      } catch { scanFailed = true }
      if (id !== sequence) return
      session = id
      commit({ config, saved, exists, diskText, error, filled, scanFailed }, id)
    },
  }
}
