import { useCallback, useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { useShared } from '../../context/ProjectContext'
import { useI18n } from '../../i18n'
import { repoBlocked, type CheckRepoResult } from '../../utils/release'
import { ensureStatusText } from './repoStatus'

/** 后端 ensure_github_repo_ready 返回结构。 */
type EnsureRepoResult = {
  status: string
  repoCreated: boolean
  gitInitialized: boolean
  originAdded: boolean
  initialCommitPushed: boolean
  httpCode?: number | null
}

export type SetupStepId = 'repo' | 'git' | 'origin' | 'branch'
export type SetupStepState = 'waiting' | 'running' | 'done' | 'skipped' | 'failed'

type ProgressEventPayload = { step: string; state: string }

export function useRepository(mode: 'cloud' | 'local', owner: string, repo: string, setError: (message: string) => void) {
  const { config, busy, isPublic } = useShared()
  const { t } = useI18n()
  const tpl = t.pipeline
  // 环境状态区：只读检测结果、防抖重测、ensure 四步进度与结果提示。
  const [envState, setEnvState] = useState<CheckRepoResult | null>(null)
  const [envChecking, setEnvChecking] = useState(false)
  const [ensuring, setEnsuring] = useState(false)
  const [ensureError, setEnsureError] = useState('')
  const [setupSteps, setSetupSteps] = useState<Record<SetupStepId, SetupStepState>>({
    repo: 'waiting',
    git: 'waiting',
    origin: 'waiting',
    branch: 'waiting',
  })
  const envRequestRef = useRef(0)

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
        projectDir: config.projectDir, owner, repo,
      })
      if (envRequestRef.current === requestId) setEnvState(result)
      return result
    } catch (error) {
      if (envRequestRef.current === requestId) setEnvState(null)
      throw error
    } finally {
      if (envRequestRef.current === requestId) setEnvChecking(false)
    }
  }, [config.projectDir, owner, repo])

  useEffect(() => {
    if (!config.projectDir || busy || envState) return
    if (mode !== 'local') return
    const timer = window.setTimeout(() => { void refreshEnv().catch(() => setError(tpl.env.unknownStatus)) }, 500)
    return () => window.clearTimeout(timer)
  }, [mode, refreshEnv, config.projectDir, busy, envState, tpl, setError])

  async function runEnsure(): Promise<boolean> {
    if (ensuring) return false
    setEnsuring(true)
    setEnsureError('')
    setSetupSteps({ repo: 'waiting', git: 'waiting', origin: 'waiting', branch: 'waiting' })
    try {
      const result = await invoke<EnsureRepoResult>('ensure_github_repo_ready', {
        projectDir: config.projectDir,
        owner,
        repo,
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

  const blocked = repoBlocked(envState?.status)
  function recheck() {
    setError('')
    void refreshEnv().catch(() => setError(tpl.env.unknownStatus))
  }

  return {
    ensuring, blocked, refreshEnv, runEnsure, clearEnsureError: () => setEnsureError(''),
    status: { envState, envChecking, ensureError, setupSteps, recheck },
  }
}
