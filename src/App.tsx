import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { open as openDialog, ask } from '@tauri-apps/plugin-dialog'
import { openUrl } from '@tauri-apps/plugin-opener'
import { dump as yamlDump, load as yamlLoad } from 'js-yaml'
import { Activity, AlertTriangle, Box, Check, ChevronDown, ChevronRight, ChevronsUpDown, Clock, ExternalLink, File, FolderOpen, KeyRound, Loader2, OctagonX, Play, Plus, Rocket, Send, Settings, Settings2, Terminal, Trash2, X, XCircle } from 'lucide-react'
import { translateErrors, type ErrorDiagnostic } from './utils/errorTranslator'
import { SettingsModal } from './components/SettingsModal'
import { SettingsProvider, useI18n, type Dictionary } from './i18n'

type LogEvent = {
  stream: string
  line: string
  stage: string | null
  timestamp: number
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/* ---------------- 共享状态（App 层）：各页共用同一 projectDir 与运行状态 ---------------- */

type ProjectConfigState = {
  projectDir: string
  name: string
  version: string
  description: string
  owner: string
  repo: string
  artifacts: string[]
  /** 以下为引擎校验必填的项目元数据（可选填，留空不写入；不填则预演/发布会被引擎校验拦下） */
  javaGroupId: string
  copyright: string
  authors: string
  license: string
  homepage: string
  documentation: string
}

type SharedState = {
  config: ProjectConfigState
  setConfigField: (patch: Partial<ProjectConfigState>) => void
  configExists: boolean
  setConfigExists: (value: boolean) => void
}

const SharedContext = createContext<SharedState | null>(null)

/* ---------------- 最近项目（localStorage）与项目切换 ---------------- */

const RECENT_PROJECTS_KEY = 'jreleaser-studio.recentProjects'
const CURRENT_PROJECT_DIR_KEY = 'jreleaser-studio.currentProjectDir'

type RecentProject = {
  projectDir: string
  name: string
  owner: string
  repo: string
  lastOpenedAt: number
}

function loadRecentProjects(): RecentProject[] {
  try {
    const raw = localStorage.getItem(RECENT_PROJECTS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is RecentProject =>
        typeof item === 'object' && item !== null && typeof (item as RecentProject).projectDir === 'string',
    )
  } catch {
    return []
  }
}

function saveRecentProjects(list: RecentProject[]) {
  try {
    localStorage.setItem(RECENT_PROJECTS_KEY, JSON.stringify(list))
  } catch { /* 存储不可用时静默降级 */ }
}

function loadCurrentProjectDir(): string {
  try {
    return localStorage.getItem(CURRENT_PROJECT_DIR_KEY) ?? ''
  } catch {
    return ''
  }
}

function saveCurrentProjectDir(dir: string) {
  try {
    if (dir) localStorage.setItem(CURRENT_PROJECT_DIR_KEY, dir)
    else localStorage.removeItem(CURRENT_PROJECT_DIR_KEY)
  } catch { /* 存储不可用时静默降级 */ }
}

/** 后端 scan_project_info 返回结构（字段均可空）。 */
type ScanProjectInfo = {
  owner: string | null
  repo: string | null
  name: string | null
  version: string | null
}

/** 后端 stage_artifact_with_clean_name 返回结构。 */
type StagedArtifact = {
  originalPath: string
  stagedPath: string
  cleanedFileName: string
  wasRenamed: boolean
}

/**
 * 产物文件名空格清洗：仅 basename 含空格时调后端命令复制到暂存目录，
 * 返回替换后的路径列表与实际改名的记录；无空格原样返回不复制；
 * 后端调用失败时静默保留原路径（由调用方按现有失败提示兜底）。
 */
async function stageArtifacts(projectDir: string, files: string[]): Promise<{ paths: string[]; staged: StagedArtifact[] }> {
  const staged: StagedArtifact[] = []
  const paths: string[] = []
  for (const file of files) {
    if (!baseName(file).includes(' ')) {
      paths.push(file)
      continue
    }
    try {
      const result = await invoke<StagedArtifact>('stage_artifact_with_clean_name', {
        projectDir,
        sourcePath: file,
      })
      if (result.wasRenamed) {
        staged.push(result)
        paths.push(result.stagedPath)
      } else {
        paths.push(file)
      }
    } catch {
      paths.push(file)
    }
  }
  return { paths, staged }
}

/** 合并暂存记录：只保留仍在产物列表中的暂存路径，并追加本次新改名的（按路径去重）。 */
function mergeStagedArtifacts(prev: StagedArtifact[], next: StagedArtifact[], mergedPaths: string[]): StagedArtifact[] {
  const kept = prev.filter((s) => mergedPaths.includes(s.stagedPath))
  for (const item of next) {
    if (!kept.some((k) => k.stagedPath === item.stagedPath)) kept.push(item)
  }
  return kept
}

/**
 * 把版本字符串的最后一个数字段 +1：`1.0.0`→`1.0.1`，`1.2`→`1.3`，
 * `1.0.0-SNAPSHOT`→`1.0.1-SNAPSHOT`（后缀原样保留），`v1`→`v2`；
 * 空值填 `0.0.1`；无数字段时原样返回。
 */
function bumpVersion(version: string): string {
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


function useShared(): SharedState {
  const ctx = useContext(SharedContext)
  const { t } = useI18n()
  if (!ctx) throw new Error(t.common.sharedStateMissing)
  return ctx
}

/** 分发分发 key：与 YAML 中 distributions.<key> 一致，固定为 app（与官方 init 模板默认一致）。 */
const DISTRIBUTION_KEY = 'app'

function toPosix(path: string): string {
  return path.replace(/\\/g, '/')
}

function baseName(path: string): string {
  const parts = toPosix(path).split('/').filter(Boolean)
  return parts.length ? parts[parts.length - 1] : path
}

/** 计算产物相对项目目录的路径；不在目录内返回 null（由调用方提示警告）。 */
function relativeOrNull(projectDir: string, target: string): string | null {
  if (!projectDir) return null
  const dir = toPosix(projectDir).replace(/\/+$/, '')
  const file = toPosix(target)
  if (file === dir) return null
  if (file.startsWith(`${dir}/`)) {
    return file.slice(dir.length + 1)
  }
  return null
}

const ARTIFACT_SUFFIXES = ['.tar.gz', '.dmg', '.exe', '.zip', '.msi', '.pkg', '.tgz'] as const

/** 拖拽入选判断：产物扩展名（.tar.gz 双后缀特判，大小写不敏感）。 */
function isArtifactPath(path: string): boolean {
  const lower = toPosix(path).toLowerCase()
  return ARTIFACT_SUFFIXES.some((suffix) => lower.endsWith(suffix))
}

/** 引擎校验必填、但表单里可选填的项目元数据键（留空时预演会被引擎拦，保存不拦）。 */
const ENGINE_REQUIRED_META: { key: keyof ProjectConfigState; label: string }[] = [
  { key: 'javaGroupId', label: 'Java groupId' },
  { key: 'copyright', label: 'copyright' },
  { key: 'authors', label: 'authors' },
  { key: 'license', label: 'license' },
  { key: 'homepage', label: 'links.homepage' },
  { key: 'documentation', label: 'links.documentation' },
]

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

  const github: Record<string, unknown> = {}
  if (config.owner.trim()) github.owner = config.owner.trim()
  if (config.repo.trim()) github.name = config.repo.trim()
  github.overwrite = true

  const obj: Record<string, unknown> = {}
  if (Object.keys(project).length) obj.project = project
  obj.release = { github }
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

function dumpYaml(config: ProjectConfigState): string {
  return yamlDump(buildConfigObject(config), { lineWidth: 120, noRefs: true })
}

/** 从已解析的 YAML 对象回填表单状态；未知/缺失字段保持原样（仅覆盖能识别的字段）。 */
function configFromParsed(parsed: unknown, projectDir: string): Partial<ProjectConfigState> {
  const patch: Partial<ProjectConfigState> = {}
  if (!parsed || typeof parsed !== 'object') return patch
  const root = parsed as Record<string, unknown>

  const project = (root.project ?? {}) as Record<string, unknown>
  if (typeof project.name === 'string') patch.name = project.name
  if (typeof project.version === 'string') patch.version = project.version.replace(/-SNAPSHOT$/i, '')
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
  if (typeof github.owner === 'string') patch.owner = github.owner
  if (typeof github.name === 'string') patch.repo = github.name
  else if (typeof github.repo === 'string') patch.repo = github.repo

  const distributions = (root.distributions ?? {}) as Record<string, unknown>
  const dist = ((distributions[DISTRIBUTION_KEY] ?? distributions.app ?? Object.values(distributions)[0]) ?? {}) as Record<string, unknown>
  const rawArtifacts = Array.isArray(dist.artifacts) ? dist.artifacts : []
  const absArtifacts: string[] = []
  for (const item of rawArtifacts) {
    if (typeof item === 'string' && item) {
      absArtifacts.push(projectDir ? `${toPosix(projectDir).replace(/\/+$/, '')}/${toPosix(item).replace(/^\.?\//, '')}` : item)
    } else if (item && typeof item === 'object') {
      const p = (item as Record<string, unknown>).path
      if (typeof p === 'string' && p) {
        const isAbsolute = p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p)
        absArtifacts.push(isAbsolute ? p : projectDir ? `${toPosix(projectDir).replace(/\/+$/, '')}/${toPosix(p).replace(/^\.?\//, '')}` : p)
      }
    }
  }
  if (absArtifacts.length) patch.artifacts = absArtifacts
  return patch
}

/**
 * 读取并解析项目目录下已有 `jreleaser.yml`，返回表单补丁与提示。
 * 供 ProjectPage 的 onPickDir 与 AppShell 的项目切换器共用（切换器在左上角，
 * 需要同样的「切换目录即回填」行为）；解析/读取失败只给提示，不改当前表单。
 */
async function loadExistingConfigShared(
  dir: string,
  texts: { noConfig: string; loaded: string; parseFailed: string; readFailed: string },
): Promise<{
  configExists: boolean
  patch: Partial<ProjectConfigState> | null
  notice: string
}> {
  try {
    const content = await invoke<string | null>('read_project_config', { projectDir: dir })
    if (content == null) {
      return { configExists: false, patch: null, notice: texts.noConfig }
    }
    try {
      const parsed = yamlLoad(content) as unknown
      const patch = configFromParsed(parsed, dir)
      return {
        configExists: true,
        patch: Object.keys(patch).length ? patch : null,
        notice: texts.loaded,
      }
    } catch (e) {
      return { configExists: true, patch: null, notice: texts.parseFailed + errMsg(e) }
    }
  } catch (e) {
    return { configExists: false, patch: null, notice: texts.readFailed + errMsg(e) }
  }
}

/* ---------------- 密钥管理页（保持第 2 步行为） ---------------- */

type VerifyResult = {
  status: 'ok' | 'invalid' | 'forbidden' | 'rate_limited' | 'network' | 'no_token' | 'http' | string
  login?: string | null
  repoScope?: 'yes' | 'no' | 'unknown' | null
  httpCode?: number | null
}

function KeysPage() {
  const { t } = useI18n()
  const [token, setToken] = useState('')
  const [savedMasked, setSavedMasked] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  // 测活与保存/删除分离：verifying 时只禁测试+保存+删除，不复用 busy 把状态搞混。
  const [verifying, setVerifying] = useState(false)
  const [verifyResult, setVerifyResult] = useState<VerifyResult | null>(null)
  const [verifyHint, setVerifyHint] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const value = await invoke<string | null>('get_secret')
        if (!cancelled) setSavedMasked(value)
      } catch (e) {
        if (!cancelled) setError(`${t.keys.errorPrefix}${errMsg(e)}`)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [t])

  async function onSave() {
    const value = token.trim()
    if (!value) {
      setError(t.keys.emptyTokenError)
      return
    }
    setBusy(true)
    setError('')
    try {
      const masked = await invoke<string>('save_secret', { token: value })
      setSavedMasked(masked)
      setToken('')
      // 保存后测试结果清空，避免拿旧 Token 的测活结论误导当前凭据。
      setVerifyResult(null)
      setVerifyHint('')
    } catch (e) {
      setError(`${t.keys.errorPrefix}${errMsg(e)}`)
    } finally {
      setBusy(false)
    }
  }

  async function onTestConnection() {
    // 未保存 Token 时测试按钮可点，但只给友好提示、不白屏、不调后端。
    if (!savedMasked) {
      setVerifyResult(null)
      setVerifyHint(t.keys.testNeedSaved)
      setError('')
      return
    }
    setVerifying(true)
    setVerifyHint('')
    setError('')
    try {
      const result = await invoke<VerifyResult>('verify_github_token')
      setVerifyResult(result)
      setVerifyHint('')
    } catch {
      // 后端含糊细节不外泄，只显示本地化通用文案。
      setVerifyResult(null)
      setVerifyHint(t.keys.testFailed)
    } finally {
      setVerifying(false)
    }
  }

  function verifyFailureText(result: VerifyResult): string {
    switch (result.status) {
      case 'invalid':
        return t.keys.testInvalid
      case 'forbidden':
        return t.keys.testForbidden
      case 'rate_limited':
        return t.keys.testRateLimited
      case 'network':
        return t.keys.testNetwork
      case 'no_token':
        return t.keys.testNoToken
      case 'http':
        return t.keys.testHttpError(String(result.httpCode ?? t.common.unknown))
      default:
        return t.keys.testFailed
    }
  }

  async function onDelete() {
    setBusy(true)
    setError('')
    try {
      await invoke('delete_secret')
      setSavedMasked(null)
      setToken('')
      setVerifyResult(null)
      setVerifyHint('')
    } catch (e) {
      setError(`${t.keys.errorPrefix}${errMsg(e)}`)
    } finally {
      setBusy(false)
    }
  }

  const statusText = loading
    ? t.keys.statusLoading
    : savedMasked
      ? t.keys.statusSaved(savedMasked)
      : t.keys.statusNotSaved

  return (
    <div className="panel">
      <h3>{t.keys.title}</h3>
      <p className="panel-desc">{t.keys.description}</p>
      <form
        className="token-form"
        onSubmit={(e) => { e.preventDefault(); void onSave() }}
      >
        <div className="field">
          <label htmlFor="github-token">{t.keys.tokenLabel}</label>
          <input
            id="github-token"
            type="password"
            className="token-input"
            placeholder={t.keys.tokenPlaceholder}
            value={token}
            autoComplete="off"
            onChange={(e) => setToken(e.target.value)}
          />
        </div>
        <div className="form-actions">
          <button type="submit" className="btn btn-primary" disabled={busy || verifying || loading}>
            {busy ? t.keys.saving : t.keys.save}
          </button>
          <button type="button" className="btn btn-ghost" disabled={busy || verifying || loading} onClick={() => void onTestConnection()}>
            <Activity size={14} strokeWidth={1.7} /> {verifying ? t.keys.testing : t.keys.testConnection}
          </button>
          <button type="button" className="btn btn-ghost" disabled={busy || verifying || loading || !savedMasked} onClick={() => void onDelete()}>
            <Trash2 size={14} strokeWidth={1.7} /> {t.keys.delete}
          </button>
        </div>
      </form>
      <p className="status-line" role="status" aria-live="polite">
        <span className={savedMasked ? 'status-dot status-dot-ok' : 'status-dot'} />
        {statusText}
      </p>
      {verifyHint && <p className="status-line verify-result" role="status" aria-live="polite">{verifyHint}</p>}
      {verifyResult?.status === 'ok' && verifyResult.login && (
        <p className="status-line verify-result" role="status" aria-live="polite">
          <span className="status-dot status-dot-ok" />
          {t.keys.connected(verifyResult.login)}
          {' · '}
          {verifyResult.repoScope === 'yes'
            ? t.keys.repoYes
            : verifyResult.repoScope === 'no'
              ? t.keys.repoNo
              : t.keys.repoUnknown}
        </p>
      )}
      {verifyResult && verifyResult.status !== 'ok' && (
        <p className="status-line verify-result" role="alert">
          <span className="status-dot status-dot-fail" />
          {verifyFailureText(verifyResult)}
        </p>
      )}
      {error && <p className="error-text" role="alert">{error}</p>}
      <p className="hint">{t.keys.hint}</p>
    </div>
  )
}

/* ---------------- 项目配置页 ---------------- */

function ProjectPage() {
  const { t } = useI18n()
  const tp = t.project
  const { config, setConfigField, configExists, setConfigExists } = useShared()
  const [view, setView] = useState<'form' | 'yaml'>('form')
  const [yamlDraft, setYamlDraft] = useState('')
  const [yamlError, setYamlError] = useState('')
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const [loadingConfig, setLoadingConfig] = useState(false)
  // 红字提示时机（仅呈现层，不改校验与保存逻辑）：未交互过的字段不显示红字，字段失焦后为空才显示该字段红字。
  const [touchedKeys, setTouchedKeys] = useState<Partial<Record<keyof ProjectConfigState, boolean>>>({})
  const [hasInteracted, setHasInteracted] = useState(false)
  const [saveAttempted, setSaveAttempted] = useState(false)
  const [metaNotice, setMetaNotice] = useState('')
  const [dragOver, setDragOver] = useState(false)
  // 含空格文件名经后端暂存改名后的记录：列表行下小字提示用（按暂存路径匹配）。
  const [stagedArtifacts, setStagedArtifacts] = useState<StagedArtifact[]>([])
  // 拖拽事件是整窗事件且只注册一次：用 ref 镜像最新 projectDir/artifacts/词典，
  // 处理函数读 ref 而非闭包旧值，避免 stale closure，也不必随 config 变化反复注销重注册。
  const dragContextRef = useRef({ projectDir: config.projectDir, artifacts: config.artifacts, tp, stagedArtifacts })
  dragContextRef.current = { projectDir: config.projectDir, artifacts: config.artifacts, tp, stagedArtifacts }

  function markTouched(key: keyof ProjectConfigState) {
    setTouchedKeys((prev) => (prev[key] ? prev : { ...prev, [key]: true }))
    setHasInteracted(true)
  }

  function noteInteraction() {
    setHasInteracted(true)
  }

  function showFieldWarn(key: keyof ProjectConfigState) {
    return Boolean(touchedKeys[key] || saveAttempted)
  }

  const generatedYaml = useMemo(() => {
    try {
      return dumpYaml(config)
    } catch {
      return ''
    }
  }, [config])

  const outsideArtifacts = useMemo(
    () => config.artifacts.filter((abs) => !relativeOrNull(config.projectDir, abs)),
    [config.artifacts, config.projectDir],
  )

  const validation: string[] = []
  if (!config.projectDir.trim()) validation.push(tp.validation.projectDir)
  if (!config.name.trim()) validation.push(tp.validation.name)
  if (!config.version.trim()) validation.push(tp.validation.version)
  if (!config.owner.trim()) validation.push(tp.validation.owner)
  if (!config.repo.trim()) validation.push(tp.validation.repo)
  if (config.artifacts.length === 0) validation.push(tp.validation.artifacts)

  const META_FIELD_LABELS: Partial<Record<keyof ProjectConfigState, string>> = {
    javaGroupId: tp.metaLabels.javaGroupId,
    copyright: tp.metaLabels.copyright,
    authors: tp.metaLabels.authors,
    license: tp.metaLabels.license,
    homepage: tp.metaLabels.homepage,
    documentation: tp.metaLabels.documentation,
  }
  const missingMeta = ENGINE_REQUIRED_META.filter(({ key }) => !String(config[key]).trim()).map((m) => META_FIELD_LABELS[m.key] ?? m.label)
  const showValidationSummary = hasInteracted || saveAttempted
  const canSave = validation.length === 0 && !saving

  async function loadExistingConfig(dir: string) {
    setLoadingConfig(true)
    try {
      const loaded = await loadExistingConfigShared(dir, {
        noConfig: tp.noConfigNotice,
        loaded: tp.configLoadedNotice,
        parseFailed: tp.configParseFailedNotice(''),
        readFailed: tp.configReadFailedNotice(''),
      })
      setConfigExists(loaded.configExists)
      setNotice(loaded.notice)
      if (loaded.patch) setConfigField(loaded.patch)
    } finally {
      setLoadingConfig(false)
    }
  }

  async function onPickDir() {
    markTouched('projectDir')
    try {
      const selected = await openDialog({ directory: true, multiple: false, title: tp.folderLabel })
      if (typeof selected !== 'string' || !selected) return
      setConfigField({ projectDir: selected })
      setNotice('')
      await loadExistingConfig(selected)
    } catch (e) {
      setNotice(tp.chooseFolderFailedNotice(errMsg(e)))
    }
  }

  async function onPickArtifacts() {
    if (!config.projectDir) {
      setNotice(tp.artifactsNeedFolderNotice)
      return
    }
    markTouched('artifacts')
    try {
      const selected = await openDialog({
        multiple: true,
        directory: false,
        title: tp.chooseArtifactsDialogTitle,
        defaultPath: config.projectDir,
      })
      if (!selected) return
      const files = (Array.isArray(selected) ? selected : [selected]).filter((p): p is string => typeof p === 'string' && Boolean(p))
      if (!files.length) return
      const { paths, staged } = await stageArtifacts(config.projectDir, files)
      const merged = [...config.artifacts]
      for (const f of paths) {
        if (!merged.includes(f)) merged.push(f)
      }
      setConfigField({ artifacts: merged })
      setStagedArtifacts((prev) => mergeStagedArtifacts(prev, staged, merged))
      const firstStaged = staged[0]
      const outside = paths.filter((f) => !relativeOrNull(config.projectDir, f))
      if (firstStaged) {
        setNotice(tp.artifactStagedNotice(baseName(firstStaged.originalPath), baseName(firstStaged.stagedPath)))
      } else {
        setNotice(
          outside.length
            ? tp.artifactsAddedOutsideNotice(outside.length)
            : tp.artifactsAddedNotice,
        )
      }
    } catch (e) {
      setNotice(tp.artifactsAddFailedNotice(errMsg(e)))
    }
  }

  // Tauri 整窗拖放（getCurrentWebview().onDragDropEvent）：effect 只注册一次，
  // 卸载时 unlisten；处理函数从 ref 读最新目录/产物/词典，防 stale closure 与重复注册。
  // 局限：drop 落点是否精确落在产物区内无法凭整窗事件判定，以 enter 命中为准——
  // 拖到窗口任意位置松手也会加入产物，产物区高亮仅为反馈。
  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | undefined
    getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload
        const { projectDir, artifacts, tp: texts } = dragContextRef.current
        if (payload.type === 'enter') {
          if (payload.paths.some(isArtifactPath)) setDragOver(true)
          return
        }
        if (payload.type === 'over') return
        if (payload.type === 'leave') {
          setDragOver(false)
          return
        }
        // drop（异步清洗含空格文件名后才合并进列表；用 ref 取最新值防连拖竞态）
        setDragOver(false)
        const accepted = payload.paths.filter(isArtifactPath)
        const ignored = payload.paths.length - accepted.length
        if (!projectDir) {
          setNotice(texts.dragNeedFolder)
          return
        }
        const freshIn: string[] = []
        for (const file of accepted) {
          if (!artifacts.includes(file) && !freshIn.includes(file)) freshIn.push(file)
        }
        if (freshIn.length === 0) {
          if (ignored > 0) setNotice(texts.dragIgnoredFiles(ignored))
          else setNotice(texts.artifactsAddedNotice)
          return
        }
        markTouched('artifacts')
        noteInteraction()
        void (async () => {
          const latest = dragContextRef.current
          const { paths, staged } = await stageArtifacts(latest.projectDir, freshIn)
          const fresh: string[] = []
          for (const file of paths) {
            if (!latest.artifacts.includes(file) && !fresh.includes(file)) fresh.push(file)
          }
          const mergedArtifacts = [...latest.artifacts, ...fresh]
          setConfigField({ artifacts: mergedArtifacts })
          setStagedArtifacts((prev) => mergeStagedArtifacts(prev, staged, mergedArtifacts))
          dragContextRef.current = { ...latest, artifacts: mergedArtifacts }
          const firstStaged = staged[0]
          const outside = fresh.filter((f) => !relativeOrNull(latest.projectDir, f))
          if (firstStaged) {
            setNotice(texts.artifactStagedNotice(baseName(firstStaged.originalPath), baseName(firstStaged.stagedPath)))
          } else if (outside.length > 0 && ignored > 0) {
            setNotice(`${texts.artifactsAddedOutsideNotice(outside.length)} ${texts.dragIgnoredFiles(ignored)}`)
          } else if (outside.length > 0) {
            setNotice(texts.artifactsAddedOutsideNotice(outside.length))
          } else if (ignored > 0) {
            setNotice(texts.artifactsAddedAndIgnoredNotice(ignored))
          } else {
            setNotice(texts.artifactsAddedNotice)
          }
        })()
      })
      .then((u) => {
        if (cancelled) u()
        else unlisten = u
      })
      .catch(() => { /* 非桌面预览环境忽略拖拽监听 */ })
    return () => { cancelled = true; unlisten?.() }
    // 只注册一次；markTouched/noteInteraction/setConfigField 均为 App 层稳定回调，读值走 ref。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function removeArtifact(abs: string) {
    noteInteraction()
    setConfigField({ artifacts: config.artifacts.filter((a) => a !== abs) })
    setStagedArtifacts((prev) => prev.filter((s) => s.stagedPath !== abs))
  }

  function fillDefaultMeta() {
    const year = new Date().getFullYear()
    const displayName = config.name.trim() || tp.defaultName
    const patch: Partial<ProjectConfigState> = {}
    if (!config.license.trim()) patch.license = 'MIT'
    if (!config.copyright.trim()) patch.copyright = `Copyright ${year} ${displayName}`
    if (!config.authors.trim()) patch.authors = tp.defaultName
    const filledKeys = Object.keys(patch) as (keyof ProjectConfigState)[]
    if (filledKeys.length) {
      setConfigField(patch)
      for (const key of filledKeys) markTouched(key)
      setMetaNotice(tp.metaFilledNotice)
    } else {
      noteInteraction()
      setMetaNotice(tp.metaAlreadyFilledNotice)
    }
  }

  function switchToYaml() {
    setYamlDraft(generatedYaml)
    setYamlError('')
    setView('yaml')
  }

  function applyYaml() {
    try {
      const parsed = yamlLoad(yamlDraft) as unknown
      if (!parsed || typeof parsed !== 'object') {
        setYamlError(tp.yamlNotConfigError)
        return
      }
      const patch = configFromParsed(parsed, config.projectDir)
      setConfigField(patch)
      setYamlError('')
      setNotice(tp.yamlAppliedNotice)
      setView('form')
    } catch (e) {
      setYamlError(tp.yamlParseFailedError(errMsg(e)))
    }
  }

  async function onSave() {
    if (validation.length) {
      setNotice(tp.cannotSave(validation.join(tp.joinValidation)))
      return
    }
    setSaving(true)
    setNotice('')
    try {
      const target = `${toPosix(config.projectDir).replace(/\/+$/, '')}/jreleaser.yml`
      if (configExists) {
        const confirmed = await ask(tp.overwriteMessage(target), { title: tp.overwriteTitle, kind: 'warning' })
        if (!confirmed) {
          setNotice(tp.overwriteCancelledNotice)
          return
        }
      }
      const written = await invoke<string>('write_project_config', {
        projectDir: config.projectDir,
        content: generatedYaml,
      })
      setConfigExists(true)
      setNotice(tp.savedNotice(written))
    } catch (e) {
      setNotice(tp.saveFailedNotice(errMsg(e)))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="panel view-switch-bar">
        <div>
          <h3>{tp.title}</h3>
          <p className="panel-desc">{tp.description}</p>
        </div>
        <div className="segmented" role="tablist" aria-label={tp.viewLabel}>
          <button type="button" role="tab" aria-selected={view === 'form'} className={view === 'form' ? 'seg-btn seg-active' : 'seg-btn'} onClick={() => setView('form')}>
            {tp.formTab}
          </button>
          <button type="button" role="tab" aria-selected={view === 'yaml'} className={view === 'yaml' ? 'seg-btn seg-active' : 'seg-btn'} onClick={switchToYaml}>
          {tp.yamlTab}
          </button>
        </div>
      </div>

      {view === 'form' ? (
        <div className="panel">
          <div className="field">
            <label>{tp.folderLabel}</label>
            <div className="row-actions">
              <button type="button" className="btn btn-primary" onClick={() => void onPickDir()} disabled={loadingConfig}>
                <FolderOpen size={14} strokeWidth={1.7} /> {loadingConfig ? tp.readingConfig : tp.chooseFolder}
              </button>
              <input
                className="token-input path-input"
                readOnly
                placeholder={tp.folderPlaceholder}
                value={config.projectDir}
                aria-label={tp.folderAriaLabel}
              />
            </div>
            {!config.projectDir && showFieldWarn('projectDir') && <p className="field-hint field-hint-warn">{tp.folderMissingWarn}</p>}
            {configExists && config.projectDir && <p className="field-hint">{tp.folderExistsHint}</p>}
          </div>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="proj-name">{tp.nameLabel}</label>
              <input id="proj-name" className="token-input" placeholder={tp.namePlaceholder} value={config.name} onBlur={() => markTouched('name')} onChange={(e) => { noteInteraction(); setConfigField({ name: e.target.value }) }} />
              {!config.name.trim() && showFieldWarn('name') && <p className="field-hint field-hint-warn">{tp.nameWarn}</p>}
            </div>
            <div className="field">
              <label htmlFor="proj-version">{tp.versionLabel}</label>
              <div className="version-row">
                <input id="proj-version" className="token-input" placeholder={tp.versionPlaceholder} value={config.version} onBlur={() => markTouched('version')} onChange={(e) => { noteInteraction(); setConfigField({ version: e.target.value }) }} />
                <button
                  type="button"
                  className="btn btn-ghost btn-sm version-bump-btn"
                  title={tp.versionBumpTitle}
                  aria-label={tp.versionBumpTitle}
                  onClick={() => { setConfigField({ version: bumpVersion(config.version) }); markTouched('version'); noteInteraction() }}
                >
                  +0.0.1
                </button>
              </div>
              {!config.version.trim() && showFieldWarn('version') && <p className="field-hint field-hint-warn">{tp.versionWarn}</p>}
            </div>
          </div>

          <div className="field">
            <label htmlFor="proj-desc">{tp.descriptionLabel}</label>
            <input id="proj-desc" className="token-input" placeholder={tp.descriptionPlaceholder} value={config.description} onBlur={() => markTouched('description')} onChange={(e) => { noteInteraction(); setConfigField({ description: e.target.value }) }} />
          </div>

          <div className="field meta-block">
            <div className="meta-head-row">
              <label>{tp.metaTitle}</label>
              <button type="button" className="btn btn-ghost btn-sm meta-fill-btn" onClick={fillDefaultMeta} title={tp.metaFillTitle}>
                {tp.metaFill}
              </button>
            </div>
            <p className="field-hint">{tp.metaHint}</p>
            <div className="form-grid meta-grid">
              <div className="field">
                <label htmlFor="meta-group">{tp.metaLabels.javaGroupId}</label>
                <input id="meta-group" className="token-input" placeholder={tp.metaPlaceholders.javaGroupId} value={config.javaGroupId} onBlur={() => markTouched('javaGroupId')} onChange={(e) => { noteInteraction(); setConfigField({ javaGroupId: e.target.value }) }} />
              </div>
              <div className="field">
                <label htmlFor="meta-copyright">{tp.metaLabels.copyright}</label>
                <input id="meta-copyright" className="token-input" placeholder={tp.metaPlaceholders.copyright} value={config.copyright} onBlur={() => markTouched('copyright')} onChange={(e) => { noteInteraction(); setMetaNotice(''); setConfigField({ copyright: e.target.value }) }} />
              </div>
              <div className="field">
                <label htmlFor="meta-authors">{tp.metaAuthorsLabel}</label>
                <input id="meta-authors" className="token-input" placeholder={tp.metaPlaceholders.authors} value={config.authors} onBlur={() => markTouched('authors')} onChange={(e) => { noteInteraction(); setMetaNotice(''); setConfigField({ authors: e.target.value }) }} />
              </div>
              <div className="field">
                <label htmlFor="meta-license">{tp.metaLabels.license}</label>
                <input id="meta-license" className="token-input" placeholder={tp.metaPlaceholders.license} value={config.license} onBlur={() => markTouched('license')} onChange={(e) => { noteInteraction(); setMetaNotice(''); setConfigField({ license: e.target.value }) }} />
              </div>
              <div className="field">
                <label htmlFor="meta-homepage">{tp.metaLabels.homepage}</label>
                <input id="meta-homepage" className="token-input" placeholder={tp.metaPlaceholders.homepage} value={config.homepage} onBlur={() => markTouched('homepage')} onChange={(e) => { noteInteraction(); setConfigField({ homepage: e.target.value }) }} />
              </div>
              <div className="field">
                <label htmlFor="meta-docs">{tp.metaLabels.documentation}</label>
                <input id="meta-docs" className="token-input" placeholder={tp.metaPlaceholders.documentation} value={config.documentation} onBlur={() => markTouched('documentation')} onChange={(e) => { noteInteraction(); setConfigField({ documentation: e.target.value }) }} />
              </div>
            </div>
            {metaNotice && <p className="field-hint">{metaNotice}</p>}
            {missingMeta.length > 0 ? (
              hasInteracted ? (
                <p className="field-hint field-hint-warn">{tp.metaMissingWarn(missingMeta.join(tp.metaMissingJoin))}</p>
              ) : null
            ) : (
              <p className="field-hint">{tp.metaComplete}</p>
            )}
          </div>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="gh-owner">{tp.ownerLabel}</label>
              <input id="gh-owner" className="token-input" placeholder={tp.ownerPlaceholder} value={config.owner} onBlur={() => markTouched('owner')} onChange={(e) => { noteInteraction(); setConfigField({ owner: e.target.value }) }} />
              {!config.owner.trim() && showFieldWarn('owner') && <p className="field-hint field-hint-warn">{tp.ownerWarn}</p>}
            </div>
            <div className="field">
              <label htmlFor="gh-repo">{tp.repoLabel}</label>
              <input id="gh-repo" className="token-input" placeholder={tp.repoPlaceholder} value={config.repo} onBlur={() => markTouched('repo')} onChange={(e) => { noteInteraction(); setConfigField({ repo: e.target.value }) }} />
              {!config.repo.trim() && showFieldWarn('repo') && <p className="field-hint field-hint-warn">{tp.repoWarn}</p>}
            </div>
          </div>

          <div className={`field artifact-block${dragOver ? ' drag-over' : ''}`}>
            <label>{tp.artifactsLabel}</label>
            <div className="row-actions">
              <button type="button" className="btn" onClick={() => void onPickArtifacts()} disabled={!config.projectDir}>
                <File size={14} strokeWidth={1.7} /> {tp.addArtifacts}
              </button>
              {!config.projectDir && <span className="field-hint">{tp.artifactsNeedFolder}</span>}
              <span className="field-hint">{tp.dragHint}</span>
            </div>
            {config.artifacts.length === 0 ? (
              showFieldWarn('artifacts') ? (
                <p className="field-hint field-hint-warn">{tp.artifactsEmptyWarn}</p>
              ) : null
            ) : (
              <ul className="artifact-list">
                {config.artifacts.map((abs) => {
                  const rel = relativeOrNull(config.projectDir, abs)
                  const stagedRecord = stagedArtifacts.find((s) => s.stagedPath === abs)
                  return (
                    <li key={abs} className="artifact-row">
                      <File size={14} strokeWidth={1.7} />
                      <div className="artifact-meta">
                        <span className="artifact-name">{baseName(abs)}</span>
                        <span className="artifact-path">{rel ? tp.artifactInFolder(rel) : tp.artifactOutside(abs)}</span>
                        {!rel && <span className="artifact-warn"><AlertTriangle size={12} /> {tp.artifactOutsideWarn}</span>}
                        {stagedRecord && <span className="artifact-staged-note">{tp.artifactStagedNote}</span>}
                      </div>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => removeArtifact(abs)} aria-label={tp.removeArtifactLabel(baseName(abs))}>
                        <Trash2 size={13} strokeWidth={1.7} /> {tp.removeArtifact}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
            {outsideArtifacts.length > 0 && (
              <p className="field-hint field-hint-warn">{tp.artifactsOutsideWarn(outsideArtifacts.length)}</p>
            )}
          </div>

          {showValidationSummary && validation.length > 0 && (
            <p className="error-text" role="alert">{tp.validationSummary(validation.join(tp.joinValidation))}</p>
          )}

          <div className="form-actions save-row" onMouseDown={() => setSaveAttempted(true)}>
            <button type="button" className="btn btn-primary" disabled={!canSave} onClick={() => void onSave()}>
              {saving ? tp.saving : tp.save}
            </button>
            <button type="button" className="btn btn-ghost" onClick={switchToYaml}>{tp.viewYaml}</button>
            <span className="field-hint">{tp.targetFile(config.projectDir ? `${toPosix(config.projectDir).replace(/\/+$/, '')}/jreleaser.yml` : null)}</span>
          </div>
          {notice && <p className="status-line" role="status" aria-live="polite"><span className="status-dot status-dot-ok" />{notice}</p>}
        </div>
      ) : (
        <div className="panel">
          <h3>{tp.yamlTitle}</h3>
          <p className="panel-desc">{tp.yamlDescription}</p>
          <textarea
            className="yaml-editor"
            value={yamlDraft}
            onChange={(e) => setYamlDraft(e.target.value)}
            aria-label={tp.yamlAriaLabel}
            spellCheck={false}
          />
          {yamlError && <p className="error-text" role="alert">{yamlError}</p>}
          <div className="form-actions save-row">
            <button type="button" className="btn btn-primary" onClick={applyYaml}>{tp.yamlApply}</button>
            <button type="button" className="btn btn-ghost" onClick={() => { setYamlDraft(generatedYaml); setYamlError('') }}>{tp.yamlRegenerate}</button>
            <button type="button" className="btn btn-ghost" onClick={() => setView('form')}>{tp.yamlBack}</button>
          </div>
          <p className="hint">{tp.yamlLiveHint}</p>
          <pre className="version-box yaml-preview" aria-label={tp.yamlLiveHint}>{generatedYaml || tp.yamlEmptyPreview}</pre>
        </div>
      )}
    </>
  )
}

/* ---------------- 发布流水线页 ---------------- */

const STAGE_IDS = ['checksum', 'sign', 'release', 'package', 'announce'] as const

type NodeState = 'waiting' | 'running' | 'done' | 'failed'

type RunOutcome = { success: boolean; code: number | null; cancelled?: boolean } | null

type RunReleaseResult = { success: boolean; code: number | null; cancelled?: boolean }

/** 后端 check_github_repo_ready 返回结构（远端字段可为 null 表示未知）。 */
type CheckRepoResult = {
  status: string
  hasGit: boolean
  hasOrigin: boolean
  repoExists: boolean | null
  remoteHasMain: boolean | null
  ready: boolean
  httpCode?: number | null
}

/** 后端 ensure_github_repo_ready 返回结构。 */
type EnsureRepoResult = {
  status: string
  repoCreated: boolean
  gitInitialized: boolean
  originAdded: boolean
  initialCommitPushed: boolean
  httpCode?: number | null
}

type SetupStepId = 'repo' | 'git' | 'origin' | 'branch'
type SetupStepState = 'waiting' | 'running' | 'done' | 'skipped' | 'failed'

type ProgressEventPayload = { step: string; state: string }

function setupStepLabel(env: Dictionary['pipeline']['env'], step: SetupStepId): string {
  switch (step) {
    case 'repo':
      return env.stepRepo
    case 'git':
      return env.stepGit
    case 'origin':
      return env.stepOrigin
    case 'branch':
      return env.stepBranch
  }
}

function setupStateLabel(env: Dictionary['pipeline']['env'], state: SetupStepState): string {
  switch (state) {
    case 'running':
      return env.stepRunning
    case 'done':
      return env.stepDone
    case 'skipped':
      return env.stepSkipped
    case 'failed':
      return env.stepFailed
    default:
      return env.stepWaiting
  }
}

/** ensure 结果 status → 本地化文案（与 check 同风格的枚举映射）。 */
function ensureStatusText(result: { status: string; httpCode?: number | null }, env: Dictionary['pipeline']['env']): string {
  switch (result.status) {
    case 'ok':
      return env.statusOk
    case 'no_token':
      return env.statusNoToken
    case 'invalid':
      return env.statusInvalid
    case 'forbidden':
      return env.statusForbidden
    case 'rate_limited':
      return env.statusRateLimited
    case 'network':
      return env.statusNetwork
    case 'http':
      return env.statusHttp(String(result.httpCode ?? ''))
    case 'git_failed':
      return env.statusGitFailed
    default:
      return env.statusGeneric
  }
}

/** 环境缺失项标签（按固定顺序）；远端未知时也据此决定「一键准备」是否可点。 */
function repoMissingItems(state: CheckRepoResult | null, env: Dictionary['pipeline']['env']): string[] {
  if (!state) return []
  const missing: string[] = []
  if (!state.hasGit) missing.push(env.missingGit)
  if (!state.hasOrigin) missing.push(env.missingOrigin)
  if (state.repoExists === false) missing.push(env.missingRepo)
  if (state.remoteHasMain === false) missing.push(env.missingMain)
  return missing
}

function PipelinePage() {
  const { t, locale } = useI18n()
  const tpl = t.pipeline
  const { config } = useShared()
  const [checking, setChecking] = useState(false)
  const [version, setVersion] = useState('')
  const [error, setError] = useState('')
  const [logs, setLogs] = useState<LogEvent[]>([])
  const [running, setRunning] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [runDryRun, setRunDryRun] = useState<boolean | null>(null)
  const [outcome, setOutcome] = useState<RunOutcome>(null)
  const [logOpen, setLogOpen] = useState(false)
  const [dismissedDiagIds, setDismissedDiagIds] = useState<Set<string>>(new Set())
  const logBoxRef = useRef<HTMLDivElement>(null)
  // v0.2.0 环境状态区：只读检测结果、防抖重测、ensure 四步进度与结果提示。
  const [envState, setEnvState] = useState<CheckRepoResult | null>(null)
  const [envChecking, setEnvChecking] = useState(false)
  const [ensuring, setEnsuring] = useState(false)
  const [ensureNotice, setEnsureNotice] = useState('')
  const [ensureError, setEnsureError] = useState('')
  const [setupSteps, setSetupSteps] = useState<Record<SetupStepId, SetupStepState>>({
    repo: 'waiting',
    git: 'waiting',
    origin: 'waiting',
    branch: 'waiting',
  })
  const envRequestRef = useRef(0)

  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | undefined
    listen<LogEvent>('jreleaser-log', (event) => {
      if (!cancelled) setLogs((prev) => [...prev.slice(-499), event.payload])
    }).then((u) => {
      if (cancelled) u()
      else unlisten = u
    }).catch(() => { /* 非桌面预览环境忽略事件监听 */ })
    return () => { cancelled = true; unlisten?.() }
  }, [])

  useEffect(() => {
    const el = logBoxRef.current
    if (el && logOpen) el.scrollTop = el.scrollHeight
  }, [logs, logOpen])

  // 监听 ensure 进度事件：各步开始/完成/跳过/失败实时驱动四步展示（未知 step/state 忽略）。
  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | undefined
    listen<ProgressEventPayload>('github-repo-setup-progress', (event) => {
      if (cancelled) return
      const { step, state } = event.payload
      if (step !== 'repo' && step !== 'git' && step !== 'origin' && step !== 'branch') return
      if (state !== 'running' && state !== 'done' && state !== 'skipped' && state !== 'failed') return
      setSetupSteps((prev) => ({ ...prev, [step as SetupStepId]: state as SetupStepState }))
    })
      .then((u) => {
        if (cancelled) u()
        else unlisten = u
      })
      .catch(() => { /* 非桌面预览环境忽略事件监听 */ })
    return () => { cancelled = true; unlisten?.() }
  }, [])

  // 环境状态防抖自检：projectDir/owner/repo 变化后 500ms 触发一次只读检测；
  // 用请求序号丢弃过期响应，避免快速改名时旧结果覆盖新结果。
  const refreshEnv = useCallback(async () => {
    const requestId = (envRequestRef.current += 1)
    if (!config.projectDir.trim()) {
      setEnvState(null)
      setEnvChecking(false)
      return
    }
    setEnvChecking(true)
    try {
      const result = await invoke<CheckRepoResult>('check_github_repo_ready', {
        projectDir: config.projectDir,
        owner: config.owner,
        repo: config.repo,
      })
      if (envRequestRef.current === requestId) setEnvState(result)
    } catch {
      // 只读检测不报错：异常时保持上一结果，清检测中状态（顶部仍可点一键准备重试）。
      if (envRequestRef.current === requestId) setEnvChecking(false)
      return
    }
    if (envRequestRef.current === requestId) setEnvChecking(false)
  }, [config.projectDir, config.owner, config.repo])

  useEffect(() => {
    const timer = window.setTimeout(() => { void refreshEnv() }, 500)
    return () => window.clearTimeout(timer)
  }, [refreshEnv])

  /**
   * 一键准备：调 ensure 并按结果给提示；成功后刷新环境状态。
   * 返回 true 表示环境已就绪（status === 'ok'），供发布前确认流程判断是否可继续。
   */
  async function runEnsure(): Promise<boolean> {
    if (ensuring) return false
    setEnsuring(true)
    setEnsureError('')
    setEnsureNotice('')
    setSetupSteps({ repo: 'waiting', git: 'waiting', origin: 'waiting', branch: 'waiting' })
    try {
      const result = await invoke<EnsureRepoResult>('ensure_github_repo_ready', {
        projectDir: config.projectDir,
        owner: config.owner,
        repo: config.repo,
        isPublic: true,
      })
      if (result.status === 'ok') {
        setEnsureNotice(tpl.env.successNotice)
        await refreshEnv()
        return true
      }
      setEnsureError(ensureStatusText(result, tpl.env))
      return false
    } catch (e) {
      setEnsureError(`${tpl.env.statusGeneric} ${errMsg(e)}`)
      return false
    } finally {
      setEnsuring(false)
    }
  }

  const diagnostics: ErrorDiagnostic[] = useMemo(() => {
    const all = translateErrors(logs.map((l) => l.line), 10, locale)
    return all.filter((d) => !dismissedDiagIds.has(d.id)).slice(-3)
  }, [logs, dismissedDiagIds, locale])

  const nodeStates: NodeState[] = useMemo(() => {
    let lastIdx = -1
    const hitIdx = new Set<number>()
    for (const entry of logs) {
      if (!entry.stage) continue
      const idx = STAGE_IDS.findIndex((n) => n === entry.stage)
      if (idx >= 0) {
        hitIdx.add(idx)
        if (idx > lastIdx) lastIdx = idx
      }
    }
    if (lastIdx < 0) return STAGE_IDS.map(() => 'waiting' as NodeState)
    if (outcome?.success) {
      return STAGE_IDS.map((_, i) => (i <= lastIdx ? 'done' : 'waiting'))
    }
    if (outcome && !outcome.success) {
      return STAGE_IDS.map((_, i) => {
        if (i < lastIdx) return 'done' as NodeState
        if (i === lastIdx) return 'failed' as NodeState
        return 'waiting' as NodeState
      })
    }
    return STAGE_IDS.map((_, i) => {
      if (i === lastIdx) return 'running' as NodeState
      if (i < lastIdx && hitIdx.has(i)) return 'done' as NodeState
      return 'waiting' as NodeState
    })
  }, [logs, outcome])

  const overallText = running
    ? tpl.running
    : outcome
      ? outcome.cancelled
        ? tpl.overallCancelled
        : outcome.success
          ? tpl.overallSuccess
          : tpl.overallFailed(String(outcome.code ?? t.common.unknown))
      : logs.length
        ? tpl.overallWaitingLogs
        : tpl.overallIdle
  const githubUrl = `https://github.com/${encodeURIComponent(config.owner.trim())}/${encodeURIComponent(config.repo.trim())}/releases`
  const showGitHubButton = Boolean(outcome?.success && !outcome.cancelled && runDryRun === false && config.owner.trim() && config.repo.trim())
  const env = tpl.env
  const ownerRepoFilled = Boolean(config.owner.trim() && config.repo.trim())
  const missingItems = repoMissingItems(envState, env)
  const envReady = Boolean(envState?.ready)
  const envUnknown = Boolean(
    envState
    && !envState.ready
    && envState.status !== 'ok'
    && missingItems.length === 0,
  )
  const showSetupSteps = ensuring || Object.values(setupSteps).some((s) => s !== 'waiting')

  async function onCheck() {
    setChecking(true)
    setError('')
    setVersion('')
    try {
      const value = await invoke<string>('check_engine')
      setVersion(value.trim())
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setChecking(false)
    }
  }

  /**
   * 发布前环境确认：状态未就绪且 owner/repo 已填时弹窗询问是否一键修复。
   * 确认 → 先 ensure（失败则中止本次发布并提示）；拒绝 → 继续原流程；
   * 弹窗不可用时跳过询问按原流程继续。返回 true 表示可继续本次运行。
   */
  async function confirmEnvReady(): Promise<boolean> {
    if (envReady || !ownerRepoFilled) return true
    const items = missingItems.length ? missingItems.join('、') : env.unknownStatus
    let repair: boolean
    try {
      repair = await ask(env.confirmMessage(items), { title: env.confirmTitle, kind: 'warning' })
    } catch {
      setError(env.confirmUnavailable)
      return true
    }
    if (!repair) return true
    const ok = await runEnsure()
    if (!ok) {
      setError(env.abortedNotice)
      return false
    }
    return true
  }

  async function execute(dryRun: boolean) {
    if (!config.projectDir.trim()) {
      setError(dryRun ? tpl.needFolderDryRun : tpl.needFolderRelease)
      return
    }
    if (!(await confirmEnvReady())) return
    setRunning(true)
    setCancelling(false)
    setOutcome(null)
    setRunDryRun(dryRun)
    setError('')
    setLogs([])
    setDismissedDiagIds(new Set())
    setLogOpen(true)
    try {
      const result = await invoke<RunReleaseResult>('run_release', {
        projectDir: config.projectDir,
        dryRun,
      })
      const cancelled = Boolean(result.cancelled)
      setOutcome({ success: cancelled ? false : result.success, code: result.code ?? null, cancelled })
      if (cancelled) {
        // 取消不弹红色失败通知：以灰字说明行呈现，并保持节点失败态（不标 done）。
        setError(tpl.cancelledNotice)
      } else if (!result.success) {
        setError(tpl.failedNotice(String(result.code ?? t.common.unknown)))
      }
    } catch (e) {
      setOutcome({ success: false, code: null })
      setError(errMsg(e))
    } finally {
      setRunning(false)
      setCancelling(false)
    }
  }

  async function onCancel() {
    if (cancelling || !running) return
    setCancelling(true)
    setError('')
    try {
      await invoke<{ cancelled: boolean }>('cancel_release')
      // 后端不额外 emit 取消行：前端在日志尾追加一条本地化系统行（stream:'system'）。
      setLogs((prev) => [
        ...prev.slice(-499),
        { stream: 'system', line: tpl.cancelledLog, stage: null, timestamp: Date.now() },
      ])
    } catch {
      setError(tpl.cancelFailed)
      setCancelling(false)
    }
  }

  async function onOpenGitHub() {
    if (!config.owner.trim() || !config.repo.trim()) {
      setError(tpl.githubUrlMissing)
      return
    }
    setError('')
    try {
      await openUrl(githubUrl)
    } catch {
      setError(tpl.openGitHubFailed)
    }
  }

  async function onPublish() {
    if (!config.projectDir.trim()) {
      setError(tpl.needFolderRelease)
      return
    }
    // 正式发布：先做环境确认（未就绪弹窗一键修复，失败中止），再保持原有二次确认语义。
    if (!(await confirmEnvReady())) return
    try {
      const confirmed = await ask(
        tpl.releaseConfirmMessage(config.projectDir),
        { title: tpl.releaseConfirmTitle, kind: 'warning' },
      )
      if (!confirmed) return
    } catch {
      setError(tpl.releaseConfirmUnavailable)
      return
    }
    void execute(false)
  }

  const stateMeta: Record<NodeState, { label: string; icon: typeof Clock }> = {
    waiting: { label: tpl.stateWaiting, icon: Clock },
    running: { label: tpl.stateRunning, icon: Loader2 },
    done: { label: tpl.stateDone, icon: Check },
    failed: { label: tpl.stateFailed, icon: XCircle },
  }

  return (
    <>
      <div className="panel">
        <h3>{tpl.title}</h3>
        <p className="panel-desc">{tpl.currentFolder}{config.projectDir ? <code className="inline-code">{config.projectDir}</code> : <span className="field-hint-warn">{tpl.noFolderWarn}</span>}</p>

        <div className="env-status" aria-live="polite">
          <div className="env-status-head">
            <span className={envReady ? 'status-dot status-dot-ok' : envUnknown || missingItems.length ? 'status-dot status-dot-fail' : 'status-dot'} />
            <strong className="env-status-title">{env.title}</strong>
          </div>
          {!config.projectDir.trim() ? (
            <p className="field-hint">{env.noFolder}</p>
          ) : envChecking ? (
            <p className="status-line env-status-line" role="status"><Loader2 size={13} className="spin" />{env.checking}</p>
          ) : envReady ? (
            <p className="status-line env-status-line" role="status"><span className="status-dot status-dot-ok" />{env.ready}</p>
          ) : (
            <>
              {missingItems.length > 0 && (
                <p className="env-missing">
                  <span className="env-missing-label">{env.missingLabel}</span>
                  {missingItems.join('、')}
                </p>
              )}
              {envUnknown && <p className="field-hint">{env.unknownStatus}</p>}
              {!ownerRepoFilled && <p className="field-hint">{env.needOwnerRepo}</p>}
            </>
          )}
          {config.projectDir.trim() && !envReady && (
            <div className="form-actions env-action-row">
              <button
                type="button"
                className="btn btn-primary"
                disabled={ensuring || running || !ownerRepoFilled}
                onClick={() => void runEnsure()}
              >
                {ensuring ? <Loader2 size={14} strokeWidth={1.7} className="spin" /> : <Rocket size={14} strokeWidth={1.7} />}
                {ensuring ? env.actionRunning : env.action}
              </button>
            </div>
          )}
          {showSetupSteps && (
            <div className="setup-steps" role="list" aria-label={env.stepsLabel}>
              {(Object.keys(setupSteps) as SetupStepId[]).map((step) => {
                const state = setupSteps[step]
                const Icon = state === 'running' ? Loader2 : state === 'done' || state === 'skipped' ? Check : state === 'failed' ? XCircle : Clock
                return (
                  <div key={step} role="listitem" className={`setup-step setup-step-${state}`}>
                    <span className="setup-step-icon" aria-hidden="true">
                      <Icon size={13} strokeWidth={1.8} className={state === 'running' ? 'spin' : undefined} />
                    </span>
                    <span className="setup-step-label">{setupStepLabel(env, step)}</span>
                    <span className="setup-step-state">{setupStateLabel(env, state)}</span>
                  </div>
                )
              })}
            </div>
          )}
          {ensureNotice && <p className="status-line" role="status"><span className="status-dot status-dot-ok" />{ensureNotice}</p>}
          {ensureError && <p className="error-text" role="alert">{ensureError}</p>}
        </div>

        <div className="pipeline-track" role="list" aria-label={tpl.stagesLabel}>
          {STAGE_IDS.map((id, i) => {
            const node = tpl.nodes[i]
            const state = nodeStates[i]
            const meta = stateMeta[state]
            const Icon = meta.icon
            return (
              <div key={id} role="listitem" className={`pipe-node pipe-${state}`}>
                <span className="pipe-icon" aria-hidden="true">
                  <Icon size={15} strokeWidth={1.8} className={state === 'running' ? 'spin' : undefined} />
                </span>
                <span className="pipe-label">{node.label}</span>
                <span className="pipe-sub">{id}</span>
                <span className={`pipe-state pipe-state-${state}`}>{meta.label}</span>
                {i < STAGE_IDS.length - 1 && <span className="pipe-arrow" aria-hidden="true">→</span>}
              </div>
            )
          })}
        </div>
        <p className="status-line" role="status" aria-live="polite">
          <span className={outcome?.success ? 'status-dot status-dot-ok' : outcome && !outcome.success ? 'status-dot status-dot-fail' : 'status-dot'} />
          {tpl.overallStatus}{overallText}{running ? tpl.runningButtonsNote : ''}
        </p>

        <div className="form-actions save-row">
          <button type="button" className="btn btn-primary btn-dry" disabled={running || ensuring || !config.projectDir.trim()} onClick={() => void execute(true)}>
            <Play size={14} strokeWidth={1.7} /> {running ? tpl.running : tpl.dryRun}
          </button>
          <button type="button" className="btn btn-danger" disabled={running || ensuring || !config.projectDir.trim()} onClick={() => void onPublish()}>
            <Send size={14} strokeWidth={1.7} /> {running ? tpl.running : tpl.release}
          </button>
          {running && (
            <button type="button" className="btn btn-danger" disabled={cancelling} onClick={() => void onCancel()}>
              <OctagonX size={14} strokeWidth={1.7} /> {cancelling ? tpl.cancelling : tpl.cancel}
            </button>
          )}
          {showGitHubButton && (
            <button type="button" className="btn btn-ghost" onClick={() => void onOpenGitHub()}>
              <ExternalLink size={14} strokeWidth={1.7} /> {tpl.viewOnGitHub}
            </button>
          )}
          <button type="button" className="btn btn-ghost" disabled={checking} onClick={() => void onCheck()}>
            <Terminal size={14} strokeWidth={1.7} /> {checking ? tpl.checking : tpl.checkEngine}
          </button>
        </div>
        {!config.projectDir.trim() && <p className="field-hint field-hint-warn">{tpl.noFolderButtonsWarn}</p>}
        {checking && <p className="status-line" role="status">{tpl.checkingStatus}</p>}
        {version && (
          <div className="engine-result">
            <span className="result-label">{tpl.engineVersionLabel}</span>
            <pre className="version-box">{version}</pre>
          </div>
        )}
        {error && <p className="error-text" role="alert">{error}</p>}
      </div>

      {diagnostics.length > 0 && (
        <div className="diag-list" aria-label={tpl.diagnosticsLabel}>
          {diagnostics.map((d) => (
            <div key={d.id} className="diag-card" role="alert">
              <div className="diag-head">
                <AlertTriangle size={15} strokeWidth={1.8} />
                <strong>{d.title}</strong>
                <button
                  type="button"
                  className="diag-close"
                  aria-label={tpl.diagnosticCloseLabel(d.title)}
                  onClick={() => setDismissedDiagIds((prev) => new Set(prev).add(d.id))}
                >
                  <X size={13} />
                </button>
              </div>
              <p className="diag-detail">{d.detail}</p>
              <p className="diag-action">{tpl.diagnosticActionPrefix}{d.action}</p>
            </div>
          ))}
        </div>
      )}

      <div className="panel">
        <div className="log-head">
          <div>
            <h3>{tpl.logsTitle}</h3>
            <p className="panel-desc">{tpl.logsDescription}</p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLogOpen((v) => !v)} aria-expanded={logOpen}>
            {logOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />} {logOpen ? tpl.logsCollapse : tpl.logsExpand}
          </button>
        </div>
        {logOpen && (
          <div className="log-box" ref={logBoxRef} aria-label={tpl.logsAriaLabel}>
            {logs.length === 0 ? (
              <p className="log-empty">{tpl.logsEmpty}</p>
            ) : (
              logs.map((entry, i) => (
                <div className="log-line" data-stream={entry.stream} key={`${entry.timestamp}-${i}`}>
                  {entry.stage && <span className="stage-chip">{entry.stage}</span>}
                  <span className="log-stream">[{entry.stream}]</span> {entry.line}
                </div>
              ))
            )}
          </div>
        )}
        {!logOpen && <p className="hint">{tpl.logsCollapsedHint(logs.length)}</p>}
      </div>
    </>
  )
}

function AppShell() {
  const { t } = useI18n()
  const [activeId, setActiveId] = useState<string>('project')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [config, setConfig] = useState<ProjectConfigState>({
    projectDir: '',
    name: '',
    version: '',
    description: '',
    owner: '',
    repo: '',
    artifacts: [],
    javaGroupId: '',
    copyright: '',
    authors: '',
    license: '',
    homepage: '',
    documentation: '',
  })
  const [configExists, setConfigExists] = useState(false)
  const pages = [
    { id: 'project', label: t.nav.project, icon: Settings2, description: t.nav.projectDescription },
    { id: 'keys', label: t.nav.keys, icon: KeyRound, description: t.nav.keysDescription },
    { id: 'pipeline', label: t.nav.pipeline, icon: Rocket, description: t.nav.pipelineDescription },
  ] as const
  const page = pages.find((item) => item.id === activeId) ?? pages[0]

  const setConfigField = useCallback((patch: Partial<ProjectConfigState>) => {
    setConfig((prev) => ({ ...prev, ...patch }))
  }, [])

  const shared = useMemo<SharedState>(
    () => ({ config, setConfigField, configExists, setConfigExists }),
    [config, setConfigField, configExists],
  )

  // 最近项目与当前目录（切换器状态）：localStorage 恢复，AppShell 持有以便左上角切换。
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>(() => loadRecentProjects())
  const [switcherNotice, setSwitcherNotice] = useState('')
  const configRef = useRef(config)
  configRef.current = config
  const switcherRef = useRef<HTMLDivElement>(null)

  /** 记住一个项目到列表头部（同目录去重），并把扫到的回填展示名同步进列表。 */
  const rememberProject = useCallback((dir: string, meta: { name: string; owner: string; repo: string }) => {
    setRecentProjects((prev) => {
      const rest = prev.filter((item) => item.projectDir !== dir)
      const next = [{ projectDir: dir, name: meta.name, owner: meta.owner, repo: meta.repo, lastOpenedAt: Date.now() }, ...rest]
      saveRecentProjects(next)
      return next
    })
    saveCurrentProjectDir(dir)
  }, [])

  /**
   * 共享切换逻辑：回填 projectDir → 读已有 jreleaser.yml 回填表单 →
   * （可选）扫描本地项目并仅填空缺字段。ProjectPage 手动选目录的旧路径
   * （onPickDir → loadExistingConfig）行为不变，切换器走本函数复用同一 loader。
   */
  const switchToProject = useCallback(
    async (dir: string, opts: { scan: boolean }) => {
      const texts = t.project
      setConfigField({ projectDir: dir })
      const loaded = await loadExistingConfigShared(dir, {
        noConfig: texts.noConfigNotice,
        loaded: texts.configLoadedNotice,
        parseFailed: texts.configParseFailedNotice(''),
        readFailed: texts.configReadFailedNotice(''),
      })
      setConfigExists(loaded.configExists)
      if (loaded.patch) setConfigField(loaded.patch)
      let notice = loaded.notice
      let meta = { name: baseName(dir), owner: '', repo: '' }
      if (opts.scan) {
        try {
          const info = await invoke<ScanProjectInfo>('scan_project_info', { projectDir: dir })
          const current = configRef.current
          const patch: Partial<ProjectConfigState> = {}
          const filled: string[] = []
          if (info.owner && !current.owner.trim()) { patch.owner = info.owner; filled.push(`owner=${info.owner}`) }
          if (info.repo && !current.repo.trim()) { patch.repo = info.repo; filled.push(`repo=${info.repo}`) }
          if (info.name && !current.name.trim()) { patch.name = info.name; filled.push(`name=${info.name}`) }
          if (info.version && !current.version.trim()) { patch.version = info.version; filled.push(`version=${info.version}`) }
          if (Object.keys(patch).length) setConfigField(patch)
          meta = {
            name: patch.name ?? current.name.trim() ?? baseName(dir),
            owner: patch.owner ?? current.owner.trim(),
            repo: patch.repo ?? current.repo.trim(),
          }
          notice = filled.length ? t.nav.scanNotice(filled.join(', ')) : t.nav.scanEmptyNotice
        } catch (e) {
          notice = t.nav.scanFailedNotice(errMsg(e))
        }
      } else {
        const current = configRef.current
        meta = {
          name: current.name.trim() || baseName(dir),
          owner: current.owner.trim(),
          repo: current.repo.trim(),
        }
      }
      rememberProject(dir, meta)
      if (notice) setSwitcherNotice(notice)
    },
    [setConfigField, setConfigExists, rememberProject, t],
  )

  // 启动恢复：上次的当前目录若存在则静默回填（不扫描、不打扰表单里的手动输入）。
  useEffect(() => {
    const savedDir = loadCurrentProjectDir()
    if (!savedDir || savedDir === configRef.current.projectDir) return
    setConfigField({ projectDir: savedDir })
    void loadExistingConfigShared(savedDir, {
      noConfig: t.project.noConfigNotice,
      loaded: t.project.configLoadedNotice,
      parseFailed: t.project.configParseFailedNotice(''),
      readFailed: t.project.configReadFailedNotice(''),
    }).then((loaded) => {
      setConfigExists(loaded.configExists)
      if (loaded.patch) setConfigField(loaded.patch)
    })
    // 仅启动挂载时执行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const [switcherOpen, setSwitcherOpen] = useState(false)

  // 切换器菜单：点击外部关闭、Esc 关闭（菜单本身也要能键盘回归触发按钮）。
  useEffect(() => {
    if (!switcherOpen) return
    function onPointerDown(event: PointerEvent) {
      const root = switcherRef.current
      if (root && event.target instanceof Node && !root.contains(event.target)) {
        setSwitcherOpen(false)
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setSwitcherOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [switcherOpen])

  /** 切换器：添加本地项目（选目录后扫描回填）。扫描失败不阻断选目录流程。 */
  async function onAddProjectFromSwitcher() {
    try {
      const selected = await openDialog({ directory: true, multiple: false, title: t.project.folderLabel })
      if (typeof selected !== 'string' || !selected) return
      setSwitcherNotice('')
      await switchToProject(selected, { scan: true })
    } catch (e) {
      setSwitcherNotice(t.project.chooseFolderFailedNotice(errMsg(e)))
    }
  }

  function onRemoveRecentProject(projectDir: string) {
    setRecentProjects((prev) => {
      const removed = prev.find((item) => item.projectDir === projectDir)
      const next = prev.filter((item) => item.projectDir !== projectDir)
      saveRecentProjects(next)
      if (removed) {
        setSwitcherNotice(t.nav.projectRemovedNotice(removed.name || baseName(projectDir)))
      }
      return next
    })
    // 移除的若是当前项目：清当前目录记录（不改表单里的 projectDir，磁盘文件不动）
    if (configRef.current.projectDir === projectDir) {
      saveCurrentProjectDir('')
    }
  }

  return (
    <SharedContext.Provider value={shared}>
      <div className="app-shell">
        <aside className="sidebar flex flex-col">
          <div className="drag-region" data-tauri-drag-region />
          <div className="brand-wrap" ref={switcherRef}>
            <button
              type="button"
              className="brand brand-switcher"
              aria-haspopup="menu"
              aria-expanded={switcherOpen}
              aria-label={t.nav.switchProject}
              title={t.nav.switchProject}
              onClick={() => setSwitcherOpen((v) => !v)}
            >
              <span className="brand-icon"><Box size={21} strokeWidth={1.6} /></span>
              <span className="brand-text">
                <span className="brand-name">{config.projectDir ? (recentProjects.find((item) => item.projectDir === config.projectDir)?.name || baseName(config.projectDir)) : 'JReleaser'}</span>
                <span className="brand-subtitle">{config.projectDir ? t.nav.currentProject : 'Studio'}</span>
              </span>
              <ChevronsUpDown size={14} strokeWidth={1.7} className="brand-chevron" />
            </button>
            {switcherOpen && (
              <div className="switcher-menu" role="menu" aria-label={t.nav.switchProject}>
                {recentProjects.length === 0 ? (
                  <p className="switcher-empty">{t.nav.noRecentProjects}</p>
                ) : (
                  <ul className="switcher-list">
                    {recentProjects.map((item) => {
                      const isCurrent = item.projectDir === config.projectDir
                      return (
                        <li key={item.projectDir} className={isCurrent ? 'switcher-item switcher-item-active' : 'switcher-item'}>
                          <button
                            type="button"
                            className="switcher-item-main"
                            role="menuitem"
                            aria-current={isCurrent ? 'true' : undefined}
                            onClick={() => { setSwitcherOpen(false); void switchToProject(item.projectDir, { scan: false }) }}
                          >
                            <span className="switcher-item-check">{isCurrent ? <Check size={14} strokeWidth={1.8} /> : null}</span>
                            <span className="switcher-item-meta">
                              <span className="switcher-item-name">{item.name || baseName(item.projectDir)}</span>
                              <span className="switcher-item-dir">{item.projectDir}</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            className="switcher-remove"
                            aria-label={t.nav.removeProject(item.name || baseName(item.projectDir))}
                            title={t.nav.removeProject(item.name || baseName(item.projectDir))}
                            onClick={() => onRemoveRecentProject(item.projectDir)}
                          >
                            <X size={13} strokeWidth={1.8} />
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
                <button
                  type="button"
                  className="switcher-add"
                  role="menuitem"
                  onClick={() => { setSwitcherOpen(false); void onAddProjectFromSwitcher() }}
                >
                  <Plus size={14} strokeWidth={1.7} /> {t.nav.addProject}
                </button>
                {switcherNotice && <p className="switcher-notice" role="status" aria-live="polite">{switcherNotice}</p>}
              </div>
            )}
          </div>
          <div className="nav-caption">{t.nav.caption}</div>
          <nav aria-label={t.nav.caption} className="flex flex-col gap-1">
            {pages.map(({ id, label, icon: Icon }) => (
              <button key={id} type="button" onClick={() => setActiveId(id)} aria-current={id === activeId ? 'page' : undefined} className="nav-item flex items-center gap-3" data-active={id === activeId}>
                <Icon size={17} strokeWidth={1.7} /><span>{label}</span>
              </button>
            ))}
          </nav>
          <div className="sidebar-foot mt-auto">
            <button type="button" className="nav-item sidebar-settings flex items-center gap-3" onClick={() => setSettingsOpen(true)}>
              <Settings size={17} strokeWidth={1.7} /><span>{t.nav.settings}</span>
            </button>
            <div className="sidebar-footer version">v0.2.0 · macOS/Windows</div>
          </div>
        </aside>
        <main className="workspace flex min-w-0 flex-col">
          <div className="workspace-scroll">
            <section key={page.id} className="page-content" aria-labelledby="page-title">
              <div className="page-heading">
                <h1 id="page-title">{page.label}</h1><p>{page.description}</p>
              </div>
              {page.id === 'project' && <ProjectPage />}
              {page.id === 'keys' && <KeysPage />}
              {page.id === 'pipeline' && <PipelinePage />}
            </section>
          </div>
        </main>
      </div>
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </SharedContext.Provider>
  )
}

export default function App() {
  return (
    <SettingsProvider>
      <AppShell />
    </SettingsProvider>
  )
}
