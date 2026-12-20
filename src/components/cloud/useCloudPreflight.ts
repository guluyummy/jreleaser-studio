import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useI18n } from '../../i18n'
import { cloudError, repoSetupAction, type CloudProject, type CloudState, type UploadPreview } from '../../utils/cloudBuild'
import { cloudStages } from '../../utils/cloudStages'

export function useCloudPreflight(project: Required<CloudProject>, state: CloudState) {
  const { t: { cloudBuild: c, pipeline: { env } } } = useI18n()
  const { projectDir, owner, repo, version, target } = project
  const { phase, upload, run, error, repo: repoStatus, repoError, notice } = state
  const uploadReady = [projectDir, owner, repo].every(value => value.trim())
  const ready = uploadReady && !!version.trim()
  const action = repoSetupAction(repoStatus)
  const setupBusy = phase === 'repoCheck' ? c.repoChecking : phase === 'workflowGenerate' ? c.workflowGenerating
    : phase === 'repoCreate' ? (action === 'link' ? c.linkingRepo : c.repoCreating) : undefined
  const [snapshot, setSnapshot] = useState<{ tree?: UploadPreview; issue?: string; checking?: boolean }>({})
  // 只读检查不打开确认框。阶段切换或卸载时丢弃过期响应。
  useEffect(() => {
    if (phase) return
    if (!repoStatus?.hasOrigin || action) {
      setSnapshot({})
      return
    }
    let active = true
    const args = { projectDir, owner, repo }
    async function inspect() {
      setSnapshot(previous => ({ tree: previous.tree, checking: true }))
      let tree: UploadPreview | undefined
      try {
        tree = await invoke<UploadPreview>('check_upload_code', { ...args, includeIgnored: false })
        if (!active) return
        setSnapshot({ tree, checking: true })
        if (ready && !run && !repoError) await invoke('check_cloud_build_ready', { ...args, version, ...(target === 'all' ? {} : { target }) })
        if (active) setSnapshot({ tree })
      } catch (reason) {
        if (active) setSnapshot({ tree, issue: cloudError(reason) })
      }
    }
    void inspect()
    return () => { active = false }
  }, [projectDir, owner, repo, version, target, ready, repoStatus, action, phase, run, repoError])

  const tree = upload ?? snapshot.tree
  // 仓库复检完成后以新的预检结果为准，保留上传、推送和轮询的实际失败原因。
  const rechecked = !run && ready && !repoError && snapshot.tree && !snapshot.checking && error &&
    ['dirty', 'unpushed', 'workflow_missing', 'tag_exists'].includes(error)
  const operationError = rechecked ? undefined : error
  const issue = operationError ?? (action || phase ? undefined : snapshot.issue)
  const stages = cloudStages({ ...state, error: issue }, tree, target)
  const setupErrors: Record<string, string> = {
    ...c.errors, no_token: env.statusNoToken, invalid: env.statusInvalid, forbidden: env.statusForbidden,
    rate_limited: env.statusRateLimited, http: env.statusGeneric, branch_missing: env.branchMissing,
  }
  const uploadFirst = !!action || !ready || stages[0] === 'pending' || tree?.status === 'dirty'
  const checking = setupBusy || (!phase && !action && snapshot.checking && c.checking)
  const generated = notice === 'workflow_generated' || repoError === 'workflow_exists'
  const missingWorkflow = issue === 'workflow_missing' && !generated
  function describe(code: string) {
    return Object.hasOwn(setupErrors, code) ? setupErrors[code] : c.errors.unknown
  }
  const envProblem = repoError ? describe(repoError) : action === 'create' ? c.setupMissingRepo
    : action === 'link' ? c.errors.origin_missing : !uploadReady ? c.missing : !ready ? c.versionHint : missingWorkflow ? c.errors.workflow_missing : undefined
  const envReady = ready && tree?.status === 'clean' && !checking && !envProblem && !issue && !generated

  return { uploadReady, ready, tree, operationError, issue, stages, uploadFirst, checking, missingWorkflow, describe, envProblem, envReady }
}
