import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { open as openDialog, ask } from '@tauri-apps/plugin-dialog'
import { dump as yamlDump, load as yamlLoad } from 'js-yaml'
import { AlertTriangle, Box, Check, ChevronDown, ChevronRight, Clock, File, FolderOpen, KeyRound, Loader2, Play, Rocket, Send, Settings2, Terminal, Trash2, X, XCircle } from 'lucide-react'
import { translateErrors, type ErrorDiagnostic } from './utils/errorTranslator'
import { useSystemTheme } from './hooks/useSystemTheme'

const pages = [
  { id: 'project', label: '项目配置', icon: Settings2, description: '从产物目录开始，逐步组织你的发布配置。' },
  { id: 'keys', label: '密钥管理', icon: KeyRound, description: '集中管理发布所需的 GitHub 访问凭据。' },
  { id: 'pipeline', label: '发布流水线', icon: Rocket, description: '在一个地方查看验证、发布与执行日志。' },
] as const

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

function useShared(): SharedState {
  const ctx = useContext(SharedContext)
  if (!ctx) throw new Error('共享状态缺失')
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

/* ---------------- 密钥管理页（保持第 2 步行为） ---------------- */

function KeysPage() {
  const [token, setToken] = useState('')
  const [savedMasked, setSavedMasked] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const value = await invoke<string | null>('get_secret')
        if (!cancelled) setSavedMasked(value)
      } catch (e) {
        if (!cancelled) setError(errMsg(e))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [])

  async function onSave() {
    const value = token.trim()
    if (!value) {
      setError('请输入 GitHub Token 后再保存')
      return
    }
    setBusy(true)
    setError('')
    try {
      const masked = await invoke<string>('save_secret', { token: value })
      setSavedMasked(masked)
      setToken('')
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  async function onDelete() {
    setBusy(true)
    setError('')
    try {
      await invoke('delete_secret')
      setSavedMasked(null)
      setToken('')
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  const statusText = loading
    ? '状态：正在读取系统钥匙串…'
    : savedMasked
      ? `状态：已保存（${savedMasked}）`
      : '状态：未保存'

  return (
    <div className="panel">
      <h3>GitHub Token</h3>
      <p className="panel-desc">Token 保存在操作系统钥匙串 / 凭据管理器中，发布时由后端读取并通过环境变量注入，页面只显示脱敏值。</p>
      <form
        className="token-form"
        onSubmit={(e) => { e.preventDefault(); void onSave() }}
      >
        <div className="field">
          <label htmlFor="github-token">GitHub 访问令牌</label>
          <input
            id="github-token"
            type="password"
            className="token-input"
            placeholder="粘贴 GitHub Token（ghp_…）"
            value={token}
            autoComplete="off"
            onChange={(e) => setToken(e.target.value)}
          />
        </div>
        <div className="form-actions">
          <button type="submit" className="btn btn-primary" disabled={busy || loading}>
            {busy ? '处理中…' : '保存到系统钥匙串'}
          </button>
          <button type="button" className="btn btn-ghost" disabled={busy || loading || !savedMasked} onClick={() => void onDelete()}>
            <Trash2 size={14} strokeWidth={1.7} /> 删除
          </button>
        </div>
      </form>
      <p className="status-line" role="status" aria-live="polite">
        <span className={savedMasked ? 'status-dot status-dot-ok' : 'status-dot'} />
        {statusText}
      </p>
      {error && <p className="error-text" role="alert">{error}</p>}
      <p className="hint">仅保存在本机系统钥匙串中，不写入项目文件、YAML 或浏览器存储。</p>
    </div>
  )
}

/* ---------------- 项目配置页 ---------------- */

function ProjectPage() {
  const { config, setConfigField, configExists, setConfigExists } = useShared()
  const [view, setView] = useState<'form' | 'yaml'>('form')
  const [yamlDraft, setYamlDraft] = useState('')
  const [yamlError, setYamlError] = useState('')
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const [loadingConfig, setLoadingConfig] = useState(false)
  // 红字提示时机（仅呈现层，不改校验与保存逻辑）：未交互过的字段不显示红字，字段失焦后为空才显示该字段红字。
  // 保存按钮在漏填时为 disabled、无法真正点击触发提交，因此 saveAttempted 通过保存区 mousedown 设置，
  // 并以「用户已改过任意字段」(hasInteracted) 作为次级触发信号；按钮禁用与漏填拦截语义保持不变。
  const [touchedKeys, setTouchedKeys] = useState<Partial<Record<keyof ProjectConfigState, boolean>>>({})
  const [hasInteracted, setHasInteracted] = useState(false)
  const [saveAttempted, setSaveAttempted] = useState(false)
  const [metaNotice, setMetaNotice] = useState('')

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
  if (!config.projectDir.trim()) validation.push('还没选项目文件夹')
  if (!config.name.trim()) validation.push('项目名不能为空')
  if (!config.version.trim()) validation.push('版本号不能为空')
  if (!config.owner.trim()) validation.push('仓库所有者不能为空')
  if (!config.repo.trim()) validation.push('GitHub 仓库名不能为空')
  if (config.artifacts.length === 0) validation.push('还没添加任何产物文件')

  // 元数据字段的人话标签（仅展示用，内部字段名与生成逻辑不变）
  const META_FIELD_LABELS: Partial<Record<keyof ProjectConfigState, string>> = {
    javaGroupId: '项目标识（例如 com.example.myapp）',
    copyright: '版权声明',
    authors: '作者',
    license: '许可证',
    homepage: '主页链接',
    documentation: '文档链接',
  }
  const missingMeta = ENGINE_REQUIRED_META.filter(({ key }) => !String(config[key]).trim()).map((m) => META_FIELD_LABELS[m.key] ?? m.label)
  const showValidationSummary = hasInteracted || saveAttempted

  const canSave = validation.length === 0 && !saving

  async function loadExistingConfig(dir: string) {
    setLoadingConfig(true)
    try {
      const content = await invoke<string | null>('read_project_config', { projectDir: dir })
      if (content == null) {
        setConfigExists(false)
        setNotice('这个文件夹里还没有配置文件，将作为新项目填写。')
        return
      }
      setConfigExists(true)
      try {
        const parsed = yamlLoad(content) as unknown
        const patch = configFromParsed(parsed, dir)
        setConfigField(patch)
        setNotice('已读取这个文件夹里已有的配置文件并回填表单。')
      } catch (e) {
        setNotice(`已有配置文件解析失败，未覆盖表单：${errMsg(e)}`)
      }
    } catch (e) {
      setNotice(`读取已有配置失败：${errMsg(e)}`)
    } finally {
      setLoadingConfig(false)
    }
  }

  async function onPickDir() {
    markTouched('projectDir')
    try {
      const selected = await openDialog({ directory: true, multiple: false, title: '选择项目目录' })
      if (typeof selected !== 'string' || !selected) return
      setConfigField({ projectDir: selected })
      setNotice('')
      await loadExistingConfig(selected)
    } catch (e) {
      setNotice(`选择目录失败：${errMsg(e)}（请确认在桌面应用内操作）`)
    }
  }

  async function onPickArtifacts() {
    if (!config.projectDir) {
      setNotice('请先选择项目目录，再添加产物文件。')
      return
    }
    markTouched('artifacts')
    try {
      const selected = await openDialog({
        multiple: true,
        directory: false,
        title: '选择产物文件（可多选）',
        defaultPath: config.projectDir,
      })
      if (!selected) return
      const files = (Array.isArray(selected) ? selected : [selected]).filter((p): p is string => typeof p === 'string' && Boolean(p))
      if (!files.length) return
      const merged = [...config.artifacts]
      for (const f of files) {
        if (!merged.includes(f)) merged.push(f)
      }
      setConfigField({ artifacts: merged })
      const outside = files.filter((f) => !relativeOrNull(config.projectDir, f))
      setNotice(
        outside.length
          ? `已添加产物，但有 ${outside.length} 个文件不在项目文件夹内（见列表中的提示），保存前请确认路径。`
          : '产物已添加。',
      )
    } catch (e) {
      setNotice(`添加产物失败：${errMsg(e)}`)
    }
  }

  function removeArtifact(abs: string) {
    noteInteraction()
    setConfigField({ artifacts: config.artifacts.filter((a) => a !== abs) })
  }

  // 一键填充常用默认值：仅经已有 setConfigField 写表单 state，且已填字段绝不覆盖。
  // 只填许可证、版权声明、作者三项；主页、文档链接、项目标识留空跳过，不写假网址。
  function fillDefaultMeta() {
    const year = new Date().getFullYear()
    const displayName = config.name.trim() || 'Your Name'
    const patch: Partial<ProjectConfigState> = {}
    if (!config.license.trim()) patch.license = 'MIT'
    if (!config.copyright.trim()) patch.copyright = `Copyright ${year} ${displayName}`
    if (!config.authors.trim()) patch.authors = 'Your Name'
    const filledKeys = Object.keys(patch) as (keyof ProjectConfigState)[]
    if (filledKeys.length) {
      setConfigField(patch)
      for (const key of filledKeys) markTouched(key)
      setMetaNotice('已填入默认值，请改成你自己的信息。')
    } else {
      noteInteraction()
      setMetaNotice('这几项都已经填好了。')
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
        setYamlError('解析结果不是配置内容，已保留当前表单不覆盖。请检查格式。')
        return
      }
      const patch = configFromParsed(parsed, config.projectDir)
      setConfigField(patch)
      setYamlError('')
      setNotice('已应用并回填表单，产物路径已按项目文件夹重新计算。')
      setView('form')
    } catch (e) {
      setYamlError(`解析失败，已保留当前表单不覆盖：${errMsg(e)}`)
    }
  }

  async function onSave() {
    if (validation.length) {
      setNotice(`还不能保存：${validation.join('；')}`)
      return
    }
    setSaving(true)
    setNotice('')
    try {
      const target = `${toPosix(config.projectDir).replace(/\/+$/, '')}/jreleaser.yml`
      if (configExists) {
        const confirmed = await ask(`项目文件夹里已存在配置文件：\n${target}\n\n确定要覆盖它吗？`, { title: '覆盖确认', kind: 'warning' })
        if (!confirmed) {
          setNotice('已取消覆盖，原文件未改动。')
          return
        }
      }
      const written = await invoke<string>('write_project_config', {
        projectDir: config.projectDir,
        content: generatedYaml,
      })
      setConfigExists(true)
      setNotice(`已保存到：${written}`)
    } catch (e) {
      setNotice(`保存失败：${errMsg(e)}`)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="panel view-switch-bar">
        <div>
          <h3>发布配置</h3>
          <p className="panel-desc">填好项目与 GitHub 信息、添加产物后，保存会把配置写到所选项目文件夹里。</p>
        </div>
        <div className="segmented" role="tablist" aria-label="视图切换">
          <button type="button" role="tab" aria-selected={view === 'form'} className={view === 'form' ? 'seg-btn seg-active' : 'seg-btn'} onClick={() => setView('form')}>
            可视化表单
          </button>
          <button type="button" role="tab" aria-selected={view === 'yaml'} className={view === 'yaml' ? 'seg-btn seg-active' : 'seg-btn'} onClick={switchToYaml}>
          源码预览
          </button>
        </div>
      </div>

      {view === 'form' ? (
        <div className="panel">
          <div className="field">
            <label>项目目录</label>
            <div className="row-actions">
              <button type="button" className="btn btn-primary" onClick={() => void onPickDir()} disabled={loadingConfig}>
                <FolderOpen size={14} strokeWidth={1.7} /> {loadingConfig ? '读取已有配置…' : '选择项目目录'}
              </button>
              <input
                className="token-input path-input"
                readOnly
                placeholder="还没选目录 —— 点左侧按钮选择（发布与保存都依赖此目录）"
                value={config.projectDir}
                aria-label="当前项目目录"
              />
            </div>
            {!config.projectDir && showFieldWarn('projectDir') && <p className="field-hint field-hint-warn">未选项目文件夹时，保存和发布都会被拦住，先选一个文件夹。</p>}
            {configExists && config.projectDir && <p className="field-hint">这个文件夹里已有配置文件，保存时会先问你是否覆盖。</p>}
          </div>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="proj-name">项目名</label>
              <input id="proj-name" className="token-input" placeholder="例如 app" value={config.name} onBlur={() => markTouched('name')} onChange={(e) => { noteInteraction(); setConfigField({ name: e.target.value }) }} />
              {!config.name.trim() && showFieldWarn('name') && <p className="field-hint field-hint-warn">必填：项目名为空时无法保存。</p>}
            </div>
            <div className="field">
              <label htmlFor="proj-version">版本号</label>
              <input id="proj-version" className="token-input" placeholder="1.0.0" value={config.version} onBlur={() => markTouched('version')} onChange={(e) => { noteInteraction(); setConfigField({ version: e.target.value }) }} />
              {!config.version.trim() && showFieldWarn('version') && <p className="field-hint field-hint-warn">必填：版本号为空时无法保存（建议填 1.0.0 这样的格式）。</p>}
            </div>
          </div>

          <div className="field">
            <label htmlFor="proj-desc">描述（可选）</label>
            <input id="proj-desc" className="token-input" placeholder="一句话介绍这个项目（留空则不写入配置）" value={config.description} onBlur={() => markTouched('description')} onChange={(e) => { noteInteraction(); setConfigField({ description: e.target.value }) }} />
          </div>

          <div className="field meta-block">
            <div className="meta-head-row">
              <label>项目元数据（可选，留空不写入）</label>
              <button type="button" className="btn btn-ghost btn-sm meta-fill-btn" onClick={fillDefaultMeta} title="只填空着的许可证、版权声明和作者，主页、文档链接和项目标识不会乱填">
                填入常用默认值
              </button>
            </div>
            <p className="field-hint">再补齐下面几项，预演时更顺畅。留空也能保存，留空的内容不会写入配置，但发布前需要填好。点「填入常用默认值」可以快速填入几项，填好后请改成你自己的名字。</p>
            <div className="form-grid meta-grid">
              <div className="field">
                <label htmlFor="meta-group">项目标识（例如 com.example.myapp）</label>
                <input id="meta-group" className="token-input" placeholder="例如 com.example.myapp" value={config.javaGroupId} onBlur={() => markTouched('javaGroupId')} onChange={(e) => { noteInteraction(); setConfigField({ javaGroupId: e.target.value }) }} />
              </div>
              <div className="field">
                <label htmlFor="meta-copyright">版权声明</label>
                <input id="meta-copyright" className="token-input" placeholder="例如 Copyright 2026 张三" value={config.copyright} onBlur={() => markTouched('copyright')} onChange={(e) => { noteInteraction(); setMetaNotice(''); setConfigField({ copyright: e.target.value }) }} />
              </div>
              <div className="field">
                <label htmlFor="meta-authors">作者（多个作者用逗号隔开）</label>
                <input id="meta-authors" className="token-input" placeholder="例如 Duke, Alice" value={config.authors} onBlur={() => markTouched('authors')} onChange={(e) => { noteInteraction(); setMetaNotice(''); setConfigField({ authors: e.target.value }) }} />
              </div>
              <div className="field">
                <label htmlFor="meta-license">许可证</label>
                <input id="meta-license" className="token-input" placeholder="例如 Apache-2.0" value={config.license} onBlur={() => markTouched('license')} onChange={(e) => { noteInteraction(); setMetaNotice(''); setConfigField({ license: e.target.value }) }} />
              </div>
              <div className="field">
                <label htmlFor="meta-homepage">主页链接</label>
                <input id="meta-homepage" className="token-input" placeholder="你的网站主页地址（没有可留空）" value={config.homepage} onBlur={() => markTouched('homepage')} onChange={(e) => { noteInteraction(); setConfigField({ homepage: e.target.value }) }} />
              </div>
              <div className="field">
                <label htmlFor="meta-docs">文档链接</label>
                <input id="meta-docs" className="token-input" placeholder="文档页面地址（没有可留空）" value={config.documentation} onBlur={() => markTouched('documentation')} onChange={(e) => { noteInteraction(); setConfigField({ documentation: e.target.value }) }} />
              </div>
            </div>
            {metaNotice && <p className="field-hint">{metaNotice}</p>}
            {missingMeta.length > 0 ? (
              hasInteracted ? (
                <p className="field-hint field-hint-warn">还没填：{missingMeta.join('、')}。留空的不会写入配置，也能先保存；但预演/发布前建议补齐，缺了可能会被拦下。</p>
              ) : null
            ) : (
              <p className="field-hint">元数据已填齐。</p>
            )}
          </div>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="gh-owner">仓库所有者（GitHub 用户名或组织名）</label>
              <input id="gh-owner" className="token-input" placeholder="例如 myowner" value={config.owner} onBlur={() => markTouched('owner')} onChange={(e) => { noteInteraction(); setConfigField({ owner: e.target.value }) }} />
              {!config.owner.trim() && showFieldWarn('owner') && <p className="field-hint field-hint-warn">必填：仓库所有者为空时无法保存。</p>}
            </div>
            <div className="field">
              <label htmlFor="gh-repo">GitHub 仓库名</label>
              <input id="gh-repo" className="token-input" placeholder="例如 myrepo" value={config.repo} onBlur={() => markTouched('repo')} onChange={(e) => { noteInteraction(); setConfigField({ repo: e.target.value }) }} />
              {!config.repo.trim() && showFieldWarn('repo') && <p className="field-hint field-hint-warn">必填：仓库名为空时无法保存。</p>}
            </div>
          </div>

          <div className="field artifact-block">
            <label>产物文件</label>
            <div className="row-actions">
              <button type="button" className="btn" onClick={() => void onPickArtifacts()} disabled={!config.projectDir}>
                <File size={14} strokeWidth={1.7} /> 添加产物文件（可多选）
              </button>
              {!config.projectDir && <span className="field-hint">需先选项目目录才能添加产物。</span>}
            </div>
            {config.artifacts.length === 0 ? (
              showFieldWarn('artifacts') ? (
                <p className="field-hint field-hint-warn">还没产物：发布需要至少一个产物文件。</p>
              ) : null
            ) : (
              <ul className="artifact-list">
                {config.artifacts.map((abs) => {
                  const rel = relativeOrNull(config.projectDir, abs)
                  return (
                    <li key={abs} className="artifact-row">
                      <File size={14} strokeWidth={1.7} />
                      <div className="artifact-meta">
                        <span className="artifact-name">{baseName(abs)}</span>
                        <span className="artifact-path">{rel ? `文件夹内位置：${rel}` : `不在项目文件夹内：${abs}`}</span>
                        {!rel && <span className="artifact-warn"><AlertTriangle size={12} /> 将保存完整路径，换台电脑上可能找不到这个文件，请改选项目文件夹内的产物。</span>}
                      </div>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => removeArtifact(abs)} aria-label={`移除 ${baseName(abs)}`}>
                        <Trash2 size={13} strokeWidth={1.7} /> 移除
                      </button>
                    </li>
      )
                })}
              </ul>
            )}
            {outsideArtifacts.length > 0 && (
              <p className="field-hint field-hint-warn">提示：有 {outsideArtifacts.length} 个产物不在项目文件夹内，保存后换电脑或换文件夹可能找不到这些文件，建议改选文件夹内的产物。</p>
            )}
          </div>

          {showValidationSummary && validation.length > 0 && (
            <p className="error-text" role="alert">还差这些才能保存：{validation.join('；')}</p>
          )}

          <div className="form-actions save-row" onMouseDown={() => setSaveAttempted(true)}>
            <button type="button" className="btn btn-primary" disabled={!canSave} onClick={() => void onSave()}>
              {saving ? '保存中…' : '保存配置到项目目录'}
            </button>
            <button type="button" className="btn btn-ghost" onClick={switchToYaml}>查看源码预览</button>
            <span className="field-hint">目标文件：{config.projectDir ? `${toPosix(config.projectDir).replace(/\/+$/, '')}/jreleaser.yml` : '（未选目录）'}</span>
          </div>
          {notice && <p className="status-line" role="status" aria-live="polite"><span className="status-dot status-dot-ok" />{notice}</p>}
        </div>
      ) : (
        <div className="panel">
          <h3>源码预览（可编辑）</h3>
          <p className="panel-desc">内容与表单一一对应：改完点「应用并回填表单」回到表单页；解析失败只提示错误，不会覆盖当前表单。</p>
          <textarea
            className="yaml-editor"
            value={yamlDraft}
            onChange={(e) => setYamlDraft(e.target.value)}
            aria-label="配置文件源码"
            spellCheck={false}
          />
          {yamlError && <p className="error-text" role="alert">{yamlError}</p>}
          <div className="form-actions save-row">
            <button type="button" className="btn btn-primary" onClick={applyYaml}>应用并回填表单</button>
            <button type="button" className="btn btn-ghost" onClick={() => { setYamlDraft(generatedYaml); setYamlError('') }}>重新生成预览</button>
            <button type="button" className="btn btn-ghost" onClick={() => setView('form')}>返回表单</button>
          </div>
          <p className="hint">当前表单实时生成的预览：</p>
          <pre className="version-box yaml-preview" aria-label="实时生成预览">{generatedYaml || '（表单为空时暂时没有预览 —— 先填项目名、版本号、仓库所有者和 GitHub 仓库名，并添加产物）'}</pre>
        </div>
      )}
    </>
  )
}

/* ---------------- 发布流水线页 ---------------- */

const STAGE_NODES = [
  { id: 'checksum', label: '校验和', sub: 'checksum' },
  { id: 'sign', label: '签名', sub: 'sign' },
  { id: 'release', label: '发布', sub: 'release' },
  { id: 'package', label: '打包', sub: 'package' },
  { id: 'announce', label: '公告', sub: 'announce' },
] as const

type NodeState = 'waiting' | 'running' | 'done' | 'failed'

type RunOutcome = { success: boolean; code: number | null } | null

function PipelinePage() {
  const { config } = useShared()
  const [checking, setChecking] = useState(false)
  const [version, setVersion] = useState('')
  const [error, setError] = useState('')
  const [logs, setLogs] = useState<LogEvent[]>([])
  const [running, setRunning] = useState(false)
  const [outcome, setOutcome] = useState<RunOutcome>(null)
  const [logOpen, setLogOpen] = useState(false)
  const [dismissedDiagIds, setDismissedDiagIds] = useState<Set<string>>(new Set())
  const logBoxRef = useRef<HTMLDivElement>(null)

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

  const diagnostics: ErrorDiagnostic[] = useMemo(() => {
    const all = translateErrors(logs.map((l) => l.line), 10)
    return all.filter((d) => !dismissedDiagIds.has(d.id)).slice(-3)
  }, [logs, dismissedDiagIds])

  const nodeStates: NodeState[] = useMemo(() => {
    // 阶段顺序：checksum(0) → sign(1) → release(2) → package(3) → announce(4)
    // 新 stage 命中 → 该节点进行中、此前已完成；结束成功 → 已到达全完成；失败 → 当前失败。
    // 注：引擎日志可能先出现 "Releasing to ..."('release') 再出现 packaging/announcing 行，
    // 本地关键字识别天然乱序到达 —— 因此不能把“中间态无任何日志”默认标成进行中：
    // 运行中只把命中过的最后一个阶段标进行中，其余未命中保持等待，避免假进度。
    let lastIdx = -1
    const hitIdx = new Set<number>()
    for (const entry of logs) {
      if (!entry.stage) continue
      const idx = STAGE_NODES.findIndex((n) => n.id === entry.stage)
      if (idx >= 0) {
        hitIdx.add(idx)
        if (idx > lastIdx) lastIdx = idx
      }
    }
    if (lastIdx < 0) return STAGE_NODES.map(() => 'waiting' as NodeState)
    if (outcome?.success) {
      return STAGE_NODES.map((_, i) => (i <= lastIdx ? 'done' : 'waiting'))
    }
    if (outcome && !outcome.success) {
      return STAGE_NODES.map((_, i) => {
        if (i < lastIdx) return 'done' as NodeState
        if (i === lastIdx) return 'failed' as NodeState
        return 'waiting' as NodeState
      })
    }
    // 运行中 / 尚未返回：命中阶段之前且确实出现过的标完成；最后一个命中标进行中；其余等待。
    return STAGE_NODES.map((_, i) => {
      if (i === lastIdx) return 'running' as NodeState
      if (i < lastIdx && hitIdx.has(i)) return 'done' as NodeState
      return 'waiting' as NodeState
    })
  }, [logs, outcome])

  const overallText = running
    ? '执行中…'
    : outcome
      ? outcome.success
        ? '执行完成（成功）'
        : `执行失败（退出码 ${outcome.code ?? '未知'}）`
      : logs.length
        ? '已收到日志，等待完成…'
        : '等待执行'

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
    if (!config.projectDir.trim()) {
      setError('请先到「项目配置」页选择项目目录，再执行预演/发布。')
      return
    }
    setRunning(true)
    setOutcome(null)
    setError('')
    setLogs([])
    setDismissedDiagIds(new Set())
    setLogOpen(true)
    try {
      const result = await invoke<{ success: boolean; code: number | null }>('run_release', {
        projectDir: config.projectDir,
        dryRun,
      })
      setOutcome({ success: result.success, code: result.code ?? null })
      if (!result.success) {
        setError(`JReleaser 执行结束：失败（退出码 ${result.code ?? '未知'}）。日志已保留，可查看下方诊断卡片。`)
      }
    } catch (e) {
      setOutcome({ success: false, code: null })
      setError(errMsg(e))
    } finally {
      setRunning(false)
    }
  }

  async function onPublish() {
    if (!config.projectDir.trim()) {
      setError('请先到「项目配置」页选择项目目录，再执行正式发布。')
      return
    }
    try {
      const confirmed = await ask(
        `确定要正式发布吗？\n\n这将以 dry-run = false 正式创建 GitHub Release（不可当作预演）。\n项目目录：${config.projectDir}\n\n请确认配置已保存且产物无误。`,
        { title: '正式发布确认', kind: 'warning' },
      )
      if (!confirmed) return
    } catch {
      /* 非桌面环境或对话框不可用时不执行，回到自绘提示 */
      setError('当前环境无法弹出确认框，已为安全起见取消正式发布。请在桌面应用内操作。')
      return
    }
    void execute(false)
  }

  const stateMeta: Record<NodeState, { label: string; icon: typeof Clock }> = {
    waiting: { label: '等待', icon: Clock },
    running: { label: '进行中', icon: Loader2 },
    done: { label: '已完成', icon: Check },
    failed: { label: '失败', icon: XCircle },
  }

  return (
    <>
      <div className="panel">
        <h3>发布执行</h3>
        <p className="panel-desc">当前项目目录：{config.projectDir ? <code className="inline-code">{config.projectDir}</code> : <span className="field-hint-warn">尚未选择 —— 请先去「项目配置」页选择，预演与发布按钮依赖此目录。</span>}</p>

        <div className="pipeline-track" role="list" aria-label="流水线阶段">
          {STAGE_NODES.map((node, i) => {
            const state = nodeStates[i]
            const meta = stateMeta[state]
            const Icon = meta.icon
            return (
              <div key={node.id} role="listitem" className={`pipe-node pipe-${state}`}>
                <span className="pipe-icon" aria-hidden="true">
                  <Icon size={15} strokeWidth={1.8} className={state === 'running' ? 'spin' : undefined} />
                </span>
                <span className="pipe-label">{node.label}</span>
                <span className="pipe-sub">{node.sub}</span>
                <span className={`pipe-state pipe-state-${state}`}>{meta.label}</span>
                {i < STAGE_NODES.length - 1 && <span className="pipe-arrow" aria-hidden="true">→</span>}
              </div>
            )
          })}
        </div>
        <p className="status-line" role="status" aria-live="polite">
          <span className={outcome?.success ? 'status-dot status-dot-ok' : outcome && !outcome.success ? 'status-dot status-dot-fail' : 'status-dot'} />
          总状态：{overallText}{running ? '（按钮已禁用，等待子进程结束）' : ''}
        </p>

        <div className="form-actions save-row">
          <button type="button" className="btn btn-primary btn-dry" disabled={running || !config.projectDir.trim()} onClick={() => void execute(true)}>
            <Play size={14} strokeWidth={1.7} /> {running ? '执行中…' : '模拟预演 (Dry-Run)'}
          </button>
          <button type="button" className="btn btn-danger" disabled={running || !config.projectDir.trim()} onClick={() => void onPublish()}>
            <Send size={14} strokeWidth={1.7} /> {running ? '执行中…' : '正式发布'}
          </button>
          <button type="button" className="btn btn-ghost" disabled={checking} onClick={() => void onCheck()}>
            <Terminal size={14} strokeWidth={1.7} /> {checking ? '检测中…' : '检测内置引擎'}
          </button>
        </div>
        {!config.projectDir.trim() && <p className="field-hint field-hint-warn">未选目录：上方预演/正式发布已禁用，请先去配置页选择项目目录。</p>}
        {checking && <p className="status-line" role="status">正在运行内置引擎并读取版本信息…</p>}
        {version && (
          <div className="engine-result">
            <span className="result-label">内置引擎版本</span>
            <pre className="version-box">{version}</pre>
          </div>
        )}
        {error && <p className="error-text" role="alert">{error}</p>}
      </div>

      {diagnostics.length > 0 && (
        <div className="diag-list" aria-label="错误诊断">
          {diagnostics.map((d) => (
            <div key={d.id} className="diag-card" role="alert">
              <div className="diag-head">
                <AlertTriangle size={15} strokeWidth={1.8} />
                <strong>{d.title}</strong>
                <button
                  type="button"
                  className="diag-close"
                  aria-label={`关闭诊断：${d.title}`}
                  onClick={() => setDismissedDiagIds((prev) => new Set(prev).add(d.id))}
                >
                  <X size={13} />
                </button>
              </div>
              <p className="diag-detail">{d.detail}</p>
              <p className="diag-action">建议：{d.action}</p>
            </div>
          ))}
        </div>
      )}

      <div className="panel">
        <div className="log-head">
          <div>
            <h3>流水线日志</h3>
            <p className="panel-desc">发布执行时子进程输出在这里实时显示，顶部节点由日志阶段驱动；失败时日志现场保留不清空。</p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLogOpen((v) => !v)} aria-expanded={logOpen}>
            {logOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />} {logOpen ? '折叠日志' : '展开日志'}
          </button>
        </div>
        {logOpen && (
          <div className="log-box" ref={logBoxRef} aria-label="流水线日志">
            {logs.length === 0 ? (
              <p className="log-empty">暂无日志。执行预演或发布后将在这里实时显示输出。</p>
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
        {!logOpen && <p className="hint">日志已折叠（共 {logs.length} 行），点「展开日志」查看。</p>}
      </div>
    </>
  )
}

export default function App() {
  // 系统深色模式接口：invoke('get_system_theme') + 事件 + 媒体查询兜底，
  // 副作用是给 <html> 写 data-theme 与 style.colorScheme（见 hooks/useSystemTheme）。
  useSystemTheme()
  const [activeId, setActiveId] = useState<string>('project')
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
  const page = pages.find((item) => item.id === activeId) ?? pages[0]

  const setConfigField = useCallback((patch: Partial<ProjectConfigState>) => {
    setConfig((prev) => ({ ...prev, ...patch }))
  }, [])

  const shared = useMemo<SharedState>(
    () => ({ config, setConfigField, configExists, setConfigExists }),
    [config, setConfigField, configExists],
  )

  return (
    <SharedContext.Provider value={shared}>
      <div className="app-shell">
        <aside className="sidebar flex flex-col">
          <div className="drag-region" data-tauri-drag-region />
          <div className="brand flex items-center gap-3">
            <span className="brand-icon"><Box size={21} strokeWidth={1.6} /></span>
            <div><div className="brand-name">JReleaser</div><div className="brand-subtitle">Studio</div></div>
          </div>
          <div className="nav-caption">工作空间</div>
          <nav aria-label="工作空间" className="flex flex-col gap-1">
            {pages.map(({ id, label, icon: Icon }) => (
              <button key={id} type="button" onClick={() => setActiveId(id)} aria-current={id === activeId ? 'page' : undefined} className="nav-item flex items-center gap-3" data-active={id === activeId}>
                <Icon size={17} strokeWidth={1.7} /><span>{label}</span>
              </button>
            ))}
          </nav>
          <div className="sidebar-footer version mt-auto">v0.1.0 · macOS/Windows</div>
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
    </SharedContext.Provider>
  )
}
