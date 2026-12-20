import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ask } from '@tauri-apps/plugin-dialog'
import { openUrl } from '@tauri-apps/plugin-opener'
import { useShared } from '../../context/ProjectContext'
import { useI18n } from '../../i18n'
import { errMsg } from '../../utils/appHelpers'
import { withProjectVersion } from '../../utils/projectEditor'
import { runWorkflow, type Action } from '../../utils/release'
import { repoMissingItems } from './repoStatus'
import { useReleaseLogs } from './useReleaseLogs'
import { useRepository } from './useRepository'

export type RunReleaseResult = { success: boolean; code: number | null; cancelled?: boolean }

// Keep the log and setup listeners alive while switching between cloud and local views.
export function useRelease(mode: 'cloud' | 'local', owner: string, repo: string) {
  const { t } = useI18n()
  const tpl = t.pipeline
  const { config, configExists, isDirty, saveConfig, verifyDisk, busy, setBusy, staging, stagingFailed, isPublic, draft } = useShared()
  const [checking, setChecking] = useState(false)
  const [version, setVersion] = useState('')
  const [error, setError] = useState('')
  const [running, setRunning] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [runDryRun, setRunDryRun] = useState<boolean | null>(null)
  const [outcome, setOutcome] = useState<RunReleaseResult | null>(null)
  const { logs, resetLogs, appendSystemLog, panel } = useReleaseLogs()
  const { ensuring, blocked, refreshEnv, runEnsure, clearEnsureError, status } = useRepository(mode, owner, repo, setError)
  const githubUrl = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases`
  const showGitHubButton = Boolean(outcome?.success && !outcome.cancelled && runDryRun === false && owner && repo)
  const env = tpl.env
  const ownerRepoFilled = Boolean(owner && repo)
  const destination = owner + '/' + repo
  const disabled = busy || staging || !config.projectDir.trim() || draft !== null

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
    resetLogs()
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
      appendSystemLog(tpl.cancelledLog)
    } catch {
      setError(tpl.cancelFailed)
      setCancelling(false)
    }
  }

  async function onOpenGitHub() {
    if (!owner || !repo) {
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
    clearEnsureError()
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
        confirmRelease: () => ask(withProjectVersion(tpl.releaseConfirmMessage(config.projectDir, destination), t.project.versionLabel, config), {
          title: tpl.releaseConfirmTitle, kind: 'warning',
        }),
        run: async dryRun => { await verifyDisk(); await execute(dryRun) },
      })
      if (!completed) setError(env.abortedNotice)
    } catch (error) {
      setError(error instanceof Error ? error.message : env.confirmUnavailable)
    } finally {
      setBusy(false)
    }
  }

  return {
    ensuring, blocked, status, logs, panel, outcome, running, cancelling,
    disabled, ownerRepoFilled, showGitHubButton, checking, version, error,
    start, onCancel, onCheck, onOpenGitHub,
  }
}
