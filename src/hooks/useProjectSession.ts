import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ask, message } from '@tauri-apps/plugin-dialog'
import { useI18n } from '../i18n'
import type { SharedState } from '../context/ProjectContext'
import { baseName, errMsg, validateConfig } from '../utils/appHelpers'
import { blankConfig, configIsDirty, createProjectLoader, toPosix, type ProjectConfigState } from '../utils/project'
import { allowProjectSwitch, dumpYaml, sameProject, withProjectVersion } from '../utils/projectEditor'
import { mergeArtifacts, stageBatch, type ArtifactRecord } from '../utils/release'
import { studio, type RecentProject } from '../utils/studioState'

// Keep the session mounted across pages so switching views preserves drafts and staged files.
export function useProjectSession() {
  const { t } = useI18n()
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
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>(() => studio.snapshot().recentProjects)
  const [switcherNotice, setSwitcherNotice] = useState('')

  /** 记住一个项目到列表头部（同目录去重），并把扫到的回填展示名同步进列表。 */
  const rememberProject = useCallback((dir: string, meta: { name: string; owner: string; repo: string }) => {
    const rest = studio.snapshot().recentProjects.filter(item => item.projectDir !== dir)
    const next = [{ projectDir: dir, ...meta, lastOpenedAt: Date.now() }, ...rest]
    studio.update({ recentProjects: next, activeProjectDir: dir })
    setRecentProjects(next)
  }, [])

  const [baseline, setBaseline] = useState(fields)
  const [confirmingSwitch, setConfirmingSwitch] = useState(false)
  const switching = useRef(false)

  async function switchToProject(dir: string, mode: 'open' | 'restore' | 'rollback' = 'open') {
    if (busy || pending || switching.current || session !== loader.current()) return
    if (mode !== 'rollback' && sameProject(config.projectDir, dir)) return
    switching.current = true
    setConfirmingSwitch(true)
    const tp = t.project
    try {
      const allowed = await allowProjectSwitch(config, baseline, draft, async () => {
        const canSave = draft === null && !!config.projectDir
        const choice = await message(canSave ? tp.switchPrompt : tp.discardPrompt, {
          kind: 'warning', title: t.nav.switchProject,
          buttons: canSave
            ? { yes: tp.saveSwitch, no: tp.discardSwitch, cancel: tp.cancelSwitch }
            : { ok: tp.discardSwitch, cancel: tp.cancelSwitch },
        })
        if (choice === tp.saveSwitch) return 'save'
        return choice === tp.discardSwitch ? 'discard' : 'cancel'
      }, () => saveConfig(false))
      if (!allowed) return
      setConfirmingSwitch(false)
      setLoading(true)
      await loader.load(dir,
        () => invoke('read_project_config', { projectDir: dir }),
        () => invoke('scan_project_info', { projectDir: dir }),
        (result, id) => {
          reloadAfterRollback.current = false
          setSession(id)
          setDraft(null)
          setPublic(true)
          setBaseline(result.config)
          diskText.current = result.diskText
          setFields(result.config)
          setRecords(result.config.artifacts.map(path => ({ path, source: path })))
          setConfigExists(result.exists)
          setSaved(result.exists && !result.error ? result.saved : null)
          const notice = result.error === 'read' ? tp.readError : result.error === 'parse' ? tp.parseError
            : result.exists ? tp.configLoadedNotice : tp.noConfigNotice
          const scan = result.scanFailed ? tp.scanError : result.filled.length ? t.nav.scanNotice(result.filled.join(', ')) : ''
          setSwitcherNotice([notice, scan].filter(Boolean).join(' '))
          if (mode !== 'restore') rememberProject(dir, { name: result.config.name || baseName(dir), owner: result.config.owner, repo: result.config.repo })
        },
        config.projectDir || configIsDirty(config, baseline, draft)
          ? error => setSwitcherNotice(dir + ' — ' + (error === 'read' ? tp.readError : tp.parseError))
          : undefined,
      )
    } catch (e) {
      setSwitcherNotice(tp.saveFailedNotice(errMsg(e)))
    } finally {
      switching.current = false
      setConfirmingSwitch(false)
      setLoading(false)
    }
  }

  useEffect(() => {
    const dir = studio.snapshot().activeProjectDir
    if (dir && !loader.current()) void switchToProject(dir, 'restore')
  }, [])

  function setConfigField(patch: Partial<ProjectConfigState>) {
    setFields(prev => ({ ...prev, ...patch }))
    if (patch.artifacts) {
      const paths = [...new Set(patch.artifacts)]
      setRecords(prev => paths.map(path => prev.find(item => toPosix(item.path) === toPosix(path)) ?? { source: path, path }))
    }
  }

  async function addArtifacts(files: string[]) {
    if (busy || loading || switching.current || draft !== null || session !== loader.current()) return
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
      if (!(await ask(withProjectVersion(message, tp.versionLabel, config), { title: tp.save, kind: 'warning' }))) return null
    }
    await verifyDisk()
    const content = dumpYaml(config)
    const written = await invoke<string>('write_project_config', { projectDir: config.projectDir, content })
    if (session !== loader.current()) return null
    diskText.current = content
    setSwitcherNotice('')
    setBaseline(config)
    setSaved(config)
    setConfigExists(true)
    return tp.savedNotice(written)
  }

  const shared = useMemo<SharedState>(() => ({
    config, configExists, setConfigField, switchToProject, isDirty, saveConfig, verifyDisk,
    busy: busy || loading || confirmingSwitch, setBusy, records, addArtifacts, staging: pending > 0, stagingFailed,
    isPublic, setPublic, draft, setDraft,
  }), [baseline, config, configExists, isDirty, busy, loading, confirmingSwitch, session, records, pending, stagingFailed, isPublic, draft, t])

  function onRemoveRecentProject(projectDir: string) {
    const { recentProjects: list, activeProjectDir } = studio.snapshot()
    const removed = list.find(item => item.projectDir === projectDir)
    const next = list.filter(item => item.projectDir !== projectDir)
    studio.update({ recentProjects: next, activeProjectDir: activeProjectDir === projectDir ? '' : activeProjectDir })
    setRecentProjects(next)
    if (removed) setSwitcherNotice(t.nav.projectRemovedNotice(removed.name || baseName(projectDir)))
  }

  function onRolledBack() {
    reloadAfterRollback.current = true
    setSwitcherNotice('')
  }

  function refreshAfterRollback() {
    if (!reloadAfterRollback.current) return
    // Preserve unsaved form edits. verifyDisk will reject stale writes.
    if (!isDirty) void switchToProject(config.projectDir, 'rollback')
    reloadAfterRollback.current = false
  }

  return {
    shared, session, loading, onRolledBack, refreshAfterRollback,
    switcher: { recentProjects, switcherNotice, setSwitcherNotice, onRemoveRecentProject },
  }
}
