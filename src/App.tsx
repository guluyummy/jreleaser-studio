import { studio, type RecentProject } from './utils/studioState'
import { useSyncExternalStore } from 'react'
import { blankConfig, githubRelease, configFromParsed, configIsDirty, createProjectLoader, toPosix, type ProjectConfigState } from './utils/project'
import { mergeArtifacts, repoBlocked, repoReady, runWorkflow, stageBatch, type Action, type ArtifactRecord, type CheckRepoResult } from './utils/release'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { open as openDialog, ask } from '@tauri-apps/plugin-dialog'
import { openUrl } from '@tauri-apps/plugin-opener'
import { dump as yamlDump, load as yamlLoad } from 'js-yaml'
import { Activity, AlertTriangle, Box, Check, ChevronDown, ChevronRight, ChevronsUpDown, Clock, ExternalLink, File, FolderOpen, KeyRound, Loader2, OctagonX, Play, Plus, Rocket, Send, Settings, Settings2, Terminal, Trash2, X, XCircle } from 'lucide-react'
import { translateErrors, type ErrorDiagnostic } from './utils/errorTranslator'
import { CloudBuild } from './components/CloudBuild'
import { GitHistory } from './components/GitHistory'
import { History } from 'lucide-react'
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

type SharedState = {
  config: ProjectConfigState
  setConfigField: (patch: Partial<ProjectConfigState>) => void
  configExists: boolean
  switchToProject: (dir: string) => void
  isDirty: boolean
  verifyDisk: () => Promise<void>
  saveConfig: (fromPipeline: boolean) => Promise<string | null>
  busy: boolean
  setBusy: (busy: boolean) => void
  records: ArtifactRecord[]
  addArtifacts: (files: string[]) => Promise<void>
  staging: boolean
  stagingFailed: boolean
  isPublic: boolean
  setPublic: (value: boolean) => void
  draft: string | null
  setDraft: (value: string | null) => void
}

const SharedContext = createContext<SharedState | null>(null)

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

const DISTRIBUTION_KEY = 'app'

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

function dumpYaml(config: ProjectConfigState): string {
  return yamlDump(buildConfigObject(config), { lineWidth: 120, noRefs: true })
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

function validateConfig(config: ProjectConfigState, tp: Dictionary['project']) {
  const validation: string[] = []
  if (!config.projectDir.trim()) validation.push(tp.validation.projectDir)
  if (!config.name.trim()) validation.push(tp.validation.name)
  if (!config.version.trim()) validation.push(tp.validation.version)
  if (!config.owner.trim()) validation.push(tp.validation.owner)
  if (!config.repo.trim()) validation.push(tp.validation.repo)
  return validation
}

function ProjectPage() {
  const { t } = useI18n()
  const tp = t.project
  const { config, setConfigField, configExists, switchToProject, isDirty, saveConfig, busy: saving, setBusy,
    records, addArtifacts, staging, draft, setDraft } = useShared()
  const [view, setView] = useState<'form' | 'yaml'>(draft === null ? 'form' : 'yaml')
  const [yamlError, setYamlError] = useState('')
  const [notice, setNotice] = useState('')
  // 红字提示时机（仅呈现层，不改校验与保存逻辑）：未交互过的字段不显示红字，字段失焦后为空才显示该字段红字。
  const [touchedKeys, setTouchedKeys] = useState<Partial<Record<keyof ProjectConfigState, boolean>>>({})
  const [hasInteracted, setHasInteracted] = useState(false)
  const [saveAttempted, setSaveAttempted] = useState(false)
  const [metaNotice, setMetaNotice] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const dragContextRef = useRef({ config, tp, addArtifacts, saving, view })
  dragContextRef.current = { config, tp, addArtifacts, saving, view }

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

  const validation = validateConfig(config, tp)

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
  const canSave = validation.length === 0 && !saving && !staging && isDirty && draft === null
  const yamlDraft = draft ?? generatedYaml

  async function onPickDir() {
    markTouched('projectDir')
    try {
      const selected = await openDialog({ directory: true, multiple: false, title: tp.folderLabel })
      if (typeof selected !== 'string' || !selected) return
      switchToProject(selected)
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
      setNotice('')
      await addArtifacts(files)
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
        const { config: { projectDir }, tp: texts, addArtifacts, saving, view } = dragContextRef.current
        if (cancelled || saving || view !== 'form') return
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
        setNotice(ignored ? texts.dragIgnoredFiles(ignored) : '')
        if (!accepted.length) return
        markTouched('artifacts')
        void addArtifacts(accepted)
      })
      .then((u) => {
        if (cancelled) u()
        else unlisten = u
      })
      .catch(() => { /* 非桌面预览环境忽略拖拽监听 */ })
    return () => { cancelled = true; unlisten?.() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function removeArtifact(abs: string) {
    noteInteraction()
    setConfigField({ artifacts: config.artifacts.filter((a) => a !== abs) })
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
    setYamlError('')
    setView('yaml')
  }

  function applyYaml() {
    try {
      const parsed = yamlLoad(yamlDraft) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setYamlError(tp.yamlNotConfigError)
        return
      }
      const patch = { ...blankConfig(config.projectDir), ...configFromParsed(parsed, config.projectDir) }
      setConfigField(patch)
      setYamlError('')
      setDraft(null)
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
    setBusy(true)
    setNotice('')
    try {
      setNotice((await saveConfig(false)) ?? tp.overwriteCancelledNotice)
    } catch (e) {
      setNotice(tp.saveFailedNotice(errMsg(e)))
    } finally {
      setBusy(false)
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
          <button type="button" role="tab" aria-selected={view === 'yaml'} className={view === 'yaml' ? 'seg-btn seg-active' : 'seg-btn'} disabled={staging} onClick={switchToYaml}>
          {tp.yamlTab}
          </button>
        </div>
      </div>

      {view === 'form' ? (
        <div className="panel">
          <div className="field">
            <label>{tp.folderLabel}</label>
            <div className="row-actions">
              <button type="button" className="btn btn-primary" onClick={() => void onPickDir()} disabled={saving}>
                <FolderOpen size={14} strokeWidth={1.7} /> {tp.chooseFolder}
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
            {staging && <p role="status">{tp.staging}</p>}
            {config.artifacts.length === 0 ? (
              <p className="field-hint">{tp.artifactsEmptyHint}</p>
            ) : (
              <ul className="artifact-list">
                {config.artifacts.map((abs) => {
                  const rel = relativeOrNull(config.projectDir, abs)
                  const record = records.find(item => item.path === abs)
                  const failed = record?.error || baseName(abs).includes(' ')
                  return (
                    <li key={abs} className="artifact-row">
                      <File size={14} strokeWidth={1.7} />
                      <div className="artifact-meta">
                        <span className="artifact-name">{baseName(abs)}</span>
                        <span className="artifact-path">{rel ? tp.artifactInFolder(rel) : tp.artifactOutside(abs)}</span>
                        {!rel && <span className="artifact-warn"><AlertTriangle size={12} /> {tp.artifactOutsideWarn}</span>}
                        {record && record.source !== abs && <span className="artifact-staged-note break-all">{tp.artifactStagedNote} · {record.source} → {abs}</span>}
                        {failed && <span role="alert" className="artifact-warn">{record?.error ? tp.stageErrors[record.error] : tp.needsStaging}</span>}
                      </div>
                      {failed && <button type="button" className="btn btn-ghost btn-sm" disabled={staging} onClick={() => void addArtifacts([abs])}>{tp.retry}</button>}
                      <button type="button" className="btn btn-ghost btn-sm" disabled={staging} onClick={() => removeArtifact(abs)} aria-label={tp.removeArtifactLabel(baseName(abs))}>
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
            <button type="button" className="btn btn-ghost" disabled={staging} onClick={switchToYaml}>{tp.viewYaml}</button>
            <span className="field-hint">{tp.targetFile(config.projectDir ? `${toPosix(config.projectDir).replace(/\/+$/, '')}/jreleaser.yml` : null)}</span>
          </div>
          {draft !== null && <p className="field-hint field-hint-warn">{tp.applyFirst}</p>}
          {notice && <p className="status-line" role="status" aria-live="polite">{notice}</p>}
        </div>
      ) : (
        <div className="panel">
          <h3>{tp.yamlTitle}</h3>
          <p className="panel-desc">{tp.yamlDescription}</p>
          <textarea
            className="yaml-editor"
            value={yamlDraft}
            onChange={(e) => setDraft(e.target.value === generatedYaml ? null : e.target.value)}
            aria-label={tp.yamlAriaLabel}
            spellCheck={false}
          />
          {yamlError && <p className="error-text" role="alert">{yamlError}</p>}
          <div className="form-actions save-row">
            <button type="button" className="btn btn-primary" onClick={applyYaml}>{tp.yamlApply}</button>
            <button type="button" className="btn btn-ghost" onClick={() => { setDraft(null); setYamlError('') }}>{tp.yamlRegenerate}</button>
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
    case 'origin_mismatch':
      return env.originMismatch
    case 'branch_missing':
      return env.branchMissing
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
  if (state.empty === true) missing.push(env.emptyRepo)
  return missing
}

function PipelinePage() {
  const { t, locale } = useI18n()
  const tpl = t.pipeline
  const [mode, setMode] = useState<'cloud' | 'local'>('cloud')
  const { config, configExists, isDirty, saveConfig, verifyDisk, busy, setBusy, staging, stagingFailed, isPublic, setPublic, draft } = useShared()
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
  // 环境状态区：只读检测结果、防抖重测、ensure 四步进度与结果提示。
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
  const refreshEnv = useCallback(async (): Promise<CheckRepoResult> => {
    const requestId = ++envRequestRef.current
    setEnvChecking(true)
    try {
      const result = await invoke<CheckRepoResult>('check_github_repo_ready', {
        projectDir: config.projectDir, owner: config.owner.trim(), repo: config.repo.trim(),
      })
      if (envRequestRef.current === requestId) setEnvState(result)
      return result
    } catch (error) {
      if (envRequestRef.current === requestId) setEnvState(null)
      throw error
    } finally {
      if (envRequestRef.current === requestId) setEnvChecking(false)
    }
  }, [config.projectDir, config.owner, config.repo])

  useEffect(() => {
    if (!config.projectDir || busy || envState) return
    const timer = window.setTimeout(() => { void refreshEnv().catch(() => setError(tpl.env.unknownStatus)) }, 500)
    return () => window.clearTimeout(timer)
  }, [refreshEnv, config.projectDir, busy, envState, tpl])

  async function runEnsure(): Promise<boolean> {
    if (ensuring) return false
    setEnsuring(true)
    setEnsureError('')
    setEnsureNotice('')
    setSetupSteps({ repo: 'waiting', git: 'waiting', origin: 'waiting', branch: 'waiting' })
    try {
      const result = await invoke<EnsureRepoResult>('ensure_github_repo_ready', {
        projectDir: config.projectDir,
        owner: config.owner.trim(),
        repo: config.repo.trim(),
        isPublic,
      })
      if (result.status === 'ok') return true
      if (repoBlocked(result.status)) {
        setEnvState(prev => prev && { ...prev, ready: false, status: result.status })
      } else setEnsureError(ensureStatusText(result, tpl.env))
      return false
    } catch {
      setEnsureError(tpl.env.statusGeneric)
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
  const envReady = envState && repoReady(envState)
  const blocked = repoBlocked(envState?.status)
  const envUnknown = envState && envState.status !== 'ok'
  const destination = config.owner.trim() + '/' + config.repo.trim()
  const disabled = busy || staging || !config.projectDir.trim() || draft !== null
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

  async function execute(dryRun: boolean) {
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

  async function start(action: Action) {
    if (disabled || (action !== 'dryRun' && (!ownerRepoFilled || blocked))) return
    setBusy(true)
    setError('')
    setEnsureError('')
    setEnsureNotice('')
    try {
      const completed = await runWorkflow(action, {
        stagingFailed, isDirty, configExists,
        save: async () => {
          try {
            return (await saveConfig(true)) !== null
          } catch (error) {
            throw new Error(t.project.saveFailedNotice(errMsg(error)))
          }
        },
        check: async () => {
          await verifyDisk()
          try { return await refreshEnv() } catch { throw new Error(env.unknownStatus) }
        },
        confirmRepair: state => ask(env.confirmMessage(
          config.projectDir, destination, isPublic ? env.public : env.private,
          repoMissingItems(state, env).join(', ') || env.unknownStatus,
        ), { title: env.confirmTitle, kind: 'warning' }),
        ensure: async () => { await verifyDisk(); return runEnsure() },
        confirmRelease: () => ask(tpl.releaseConfirmMessage(config.projectDir, destination), {
          title: tpl.releaseConfirmTitle, kind: 'warning',
        }),
        run: async dryRun => { await verifyDisk(); await execute(dryRun) },
      })
      if (!completed) setError(env.abortedNotice)
      else if (action === 'prepare') setEnsureNotice(env.successNotice)
    } catch (error) {
      setError(error instanceof Error ? error.message : env.confirmUnavailable)
    } finally {
      setBusy(false)
    }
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

        <div className="mode-tabs" role="tablist" aria-label={tpl.modeLabel}>
          {(['cloud', 'local'] as const).map((m) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m}
              className="mode-tab" data-active={mode === m}
              onClick={() => setMode(m)}>{tpl.modes[m]}</button>
          ))}
        </div>
        <p className="field-hint">{mode === 'cloud' ? tpl.cloudHint : tpl.localHint}</p>

        {mode === 'cloud' && (
          <>
            <ol className="cloud-steps" aria-label={tpl.cloudStepsLabel}>
              <li><strong>{tpl.cloudStep1}</strong><span>{tpl.cloudStep1Hint}</span></li>
              <li><strong>{tpl.cloudStep2}</strong><span>{tpl.cloudStep2Hint}</span></li>
            </ol>
            <CloudBuild
              projectDir={config.projectDir}
              owner={config.owner.trim()}
              repo={config.repo.trim()}
              version={config.version.trim()}
              busy={busy || staging || draft !== null}
              setBusy={setBusy}
            />
          </>
        )}

        {mode === 'local' && (
        <>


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
                  {missingItems.join(', ')}
                </p>
              )}
              {envUnknown && <p className="error-text" role="alert">{ensureStatusText(envState, env)}</p>}
              {ownerRepoFilled && envState?.status === 'ok' && envState.repoExists !== false && envState.empty == null && <p className="field-hint">{env.unknownStatus}</p>}
              {!ownerRepoFilled && <p className="field-hint">{env.needOwnerRepo}</p>}
            </>
          )}
          {ownerRepoFilled && <p className="field-hint">GitHub · {destination}{envState?.defaultBranch && ' · ' + env.defaultBranch + ' ' + envState.defaultBranch}</p>}
          {config.projectDir.trim() && (
            <div className="form-actions env-action-row">
              {envState?.repoExists === false && (
                <label>{env.visibility} <select className="settings-select" disabled={busy} value={isPublic ? 'public' : 'private'} onChange={event => setPublic(event.target.value === 'public')}>
                  <option value="public">{env.public}</option>
                  <option value="private">{env.private}</option>
                </select></label>
              )}
              {!envReady && <button
                type="button"
                className="btn btn-primary"
                disabled={disabled || blocked || !ownerRepoFilled}
                onClick={() => void start('prepare')}
              >
                {ensuring ? <Loader2 size={14} strokeWidth={1.7} className="spin" /> : <Rocket size={14} strokeWidth={1.7} />}
                {ensuring ? env.actionRunning : env.action}
              </button>}
            </div>
          )}
          {blocked && <button type="button" className="btn btn-ghost btn-sm" disabled={busy || envChecking} onClick={() => { setError(''); void refreshEnv().catch(() => setError(env.unknownStatus)) }}>{env.recheck}</button>}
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

        {staging && <p role="status">{t.project.staging}</p>}
        {stagingFailed && <p role="alert" className="error-text">{t.project.stageBlocked}</p>}
        {config.projectDir && isDirty && <p className="field-hint field-hint-warn">{draft !== null ? t.project.applyFirst : t.project.dirty}</p>}
        <div className="form-actions save-row">
          <button type="button" className="btn btn-primary btn-dry" disabled={disabled} onClick={() => void start('dryRun')}>
            <Play size={14} strokeWidth={1.7} /> {running ? tpl.running : tpl.dryRun}
          </button>
          <button type="button" className="btn btn-danger" disabled={disabled || blocked || !ownerRepoFilled || stagingFailed} onClick={() => void start('publish')}>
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
        </>
        )}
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

      {mode === 'local' && (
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
      )}
    </>
  )
}

function AppShell() {
  const { t } = useI18n()
  const [activeId, setActiveId] = useState<string>('project')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [loader] = useState(createProjectLoader)
  const reloadAfterRollback = useRef(false)
  const [session, setSession] = useState(0)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState(0)
  const [fields, setFields] = useState(() => blankConfig(''))
  const [records, setRecords] = useState<ArtifactRecord[]>([])
  const diskText = useRef<string | null | undefined>(undefined)
  const [saved, setSaved] = useState<ProjectConfigState | null>(null)
  const [configExists, setConfigExists] = useState(false)
  const [isPublic, setPublic] = useState(true)
  const [draft, setDraft] = useState<string | null>(null)
  const config = useMemo(() => ({ ...fields, artifacts: records.map(item => item.path) }), [fields, records])
  const isDirty = configIsDirty(config, saved, draft)
  const stagingFailed = records.some(item => item.error || baseName(item.path).includes(' '))
  const pages = [
    { id: 'project', label: t.nav.project, icon: Settings2, description: t.nav.projectDescription },
    { id: 'history', label: t.nav.history, icon: History, description: t.nav.historyDescription },
    { id: 'keys', label: t.nav.keys, icon: KeyRound, description: t.nav.keysDescription },
    { id: 'pipeline', label: t.nav.pipeline, icon: Rocket, description: t.nav.pipelineDescription },
  ] as const
  const page = pages.find((item) => item.id === activeId) ?? pages[0]

  const stateError = useSyncExternalStore(studio.subscribe, studio.failed)
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>(() => studio.snapshot().recentProjects)
  const [switcherNotice, setSwitcherNotice] = useState('')
  const switcherRef = useRef<HTMLDivElement>(null)

  /** 记住一个项目到列表头部（同目录去重），并把扫到的回填展示名同步进列表。 */
  const rememberProject = useCallback((dir: string, meta: { name: string; owner: string; repo: string }) => {
    const rest = studio.snapshot().recentProjects.filter(item => item.projectDir !== dir)
    const next = [{ projectDir: dir, ...meta, lastOpenedAt: Date.now() }, ...rest]
    studio.update({ recentProjects: next, activeProjectDir: dir })
    setRecentProjects(next)
  }, [])

  function switchToProject(dir: string, restoring = false) {
    if (busy) return
    reloadAfterRollback.current = false
    void loader.load(dir,
      () => invoke('read_project_config', { projectDir: dir }),
      () => invoke('scan_project_info', { projectDir: dir }),
      (blank, id) => {
        setSession(id)
        setLoading(true)
        setFields(blank)
        setRecords([])
        setPending(0)
        setDraft(null)
        diskText.current = undefined
        setSaved(null)
        setConfigExists(false)
        setPublic(true)
        setSwitcherNotice('')
      },
      result => {
        diskText.current = result.diskText
        setFields(result.config)
        setRecords(result.config.artifacts.map(path => ({ path, source: path })))
        setConfigExists(result.exists)
        setSaved(result.exists && !result.error ? result.saved : null)
        const tp = t.project
        const notice = result.error === 'read' ? tp.readError : result.error === 'parse' ? tp.parseError
          : result.exists ? tp.configLoadedNotice : tp.noConfigNotice
        const scan = result.scanFailed ? tp.scanError : result.filled.length ? t.nav.scanNotice(result.filled.join(', ')) : ''
        setSwitcherNotice([notice, scan].filter(Boolean).join(' '))
        if (!restoring) rememberProject(dir, { name: result.config.name || baseName(dir), owner: result.config.owner, repo: result.config.repo })
        setLoading(false)
      },
    )
  }

  useEffect(() => {
    const dir = studio.snapshot().activeProjectDir
    if (dir && !loader.current()) switchToProject(dir, true)
  }, [])

  function setConfigField(patch: Partial<ProjectConfigState>) {
    setFields(prev => ({ ...prev, ...patch }))
    if (patch.artifacts) {
      const paths = [...new Set(patch.artifacts)]
      setRecords(prev => paths.map(path => prev.find(item => toPosix(item.path) === toPosix(path)) ?? { source: path, path }))
    }
  }

  async function addArtifacts(files: string[]) {
    if (busy || loading || session !== loader.current()) return
    setPending(n => n + 1)
    try {
      await stageBatch(files,
        sourcePath => invoke('stage_artifact_with_clean_name', { projectDir: config.projectDir, sourcePath }),
        () => session === loader.current(),
        additions => setRecords(prev => mergeArtifacts(prev, additions)),
      )
    } finally {
      if (session === loader.current()) setPending(n => n - 1)
    }
  }

  async function verifyDisk() {
    let text: string | null
    try {
      text = await invoke<string | null>('read_project_config', { projectDir: config.projectDir })
    } catch {
      throw new Error(t.project.readError)
    }
    if (text !== diskText.current || session !== loader.current()) throw new Error(t.project.diskChanged)
  }

  async function saveConfig(fromPipeline: boolean) {
    if (!isDirty && configExists) return ''
    const tp = t.project
    if (draft !== null) throw new Error(tp.applyFirst)
    const missing = validateConfig(config, tp)
    if (missing.length) throw new Error(tp.cannotSave(missing.join(tp.joinValidation)))
    const target = toPosix(config.projectDir).replace(/\/+$/, '') + '/jreleaser.yml'
    if (configExists || fromPipeline) {
      const message = configExists ? tp.overwriteMessage(target) : tp.createMessage(target)
      if (!(await ask(message, { title: tp.save, kind: 'warning' }))) return null
    }
    await verifyDisk()
    const content = dumpYaml(config)
    const written = await invoke<string>('write_project_config', { projectDir: config.projectDir, content })
    if (session !== loader.current()) return null
    diskText.current = content
    setSwitcherNotice('')
    setSaved(config)
    setConfigExists(true)
    return tp.savedNotice(written)
  }

  const shared: SharedState = {
    config, configExists, setConfigField, switchToProject, isDirty, saveConfig, verifyDisk,
    busy, setBusy, records, addArtifacts, staging: pending > 0, stagingFailed,
    isPublic, setPublic, draft, setDraft,
  }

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
      switchToProject(selected)
    } catch (e) {
      setSwitcherNotice(t.project.chooseFolderFailedNotice(errMsg(e)))
    }
  }

  function onRemoveRecentProject(projectDir: string) {
    const { recentProjects: list, activeProjectDir } = studio.snapshot()
    const removed = list.find(item => item.projectDir === projectDir)
    const next = list.filter(item => item.projectDir !== projectDir)
    studio.update({ recentProjects: next, activeProjectDir: activeProjectDir === projectDir ? '' : activeProjectDir })
    setRecentProjects(next)
    if (removed) setSwitcherNotice(t.nav.projectRemovedNotice(removed.name || baseName(projectDir)))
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
              disabled={busy}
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
                            onClick={() => { setSwitcherOpen(false); switchToProject(item.projectDir) }}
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
              <button key={id} type="button" disabled={busy} onClick={() => {
                if (reloadAfterRollback.current && (id === 'project' || id === 'pipeline')) {
                  // Preserve unsaved form edits. verifyDisk will reject stale writes.
                  if (!isDirty) switchToProject(config.projectDir)
                  reloadAfterRollback.current = false
                }
                setActiveId(id)
              }} aria-current={id === activeId ? 'page' : undefined} className="nav-item flex items-center gap-3" data-active={id === activeId}>
                <Icon size={17} strokeWidth={1.7} /><span>{label}</span>
              </button>
            ))}
          </nav>
          <div className="sidebar-foot mt-auto">
            <button type="button" className="nav-item sidebar-settings flex items-center gap-3" onClick={() => setSettingsOpen(true)}>
              <Settings size={17} strokeWidth={1.7} /><span>{t.nav.settings}</span>
            </button>
            <div className="sidebar-footer version">v0.5.0 · macOS/Windows</div>
          </div>
        </aside>
        <main className="workspace flex min-w-0 flex-col">
          <div className="workspace-scroll">
            <section key={`${page.id}-${session}`} className="page-content" aria-labelledby="page-title">
              <div className="page-heading">
                <h1 id="page-title">{page.label}</h1><p>{page.description}</p>
              </div>
              {switcherNotice && <p role="status" className="field-hint">{switcherNotice}</p>}
              {stateError && <p role="alert" className="error-text">{t.nav.stateError}</p>}
              {loading && <p role="status">{t.project.readingConfig}</p>}
              {!loading && page.id === 'project' && <div inert={busy} className="contents"><ProjectPage /></div>}
              {!loading && page.id === 'history' && (
                <GitHistory projectDir={config.projectDir} busy={busy || pending > 0} setBusy={setBusy}
                  onRolledBack={() => { reloadAfterRollback.current = true; setSwitcherNotice('') }} />
              )}
              {page.id === 'keys' && <KeysPage />}
              {!loading && page.id === 'pipeline' && <PipelinePage />}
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
