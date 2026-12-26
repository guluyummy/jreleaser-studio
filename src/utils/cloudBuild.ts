export function cleanRepoPart(value: string): string {
  return value.replace(/^[\s/]+|[\s/]+$/g, '')
}

export type CloudTarget = 'all' | 'macos' | 'windows'
export type CloudProject = { projectDir: string; owner: string; repo: string; version: string; target?: CloudTarget }
type Target = { tag: string; headSha: string; workflow: string; branch?: string; requestId?: string; target?: CloudTarget }
type Progress = {
  status: 'waiting' | 'queued' | 'in_progress' | 'completed'
  conclusion: 'success' | 'failure' | 'cancelled' | null
}
type BuildStatus = Progress & {
  jobs: (Progress & { name: string })[]
  actionsUrl: string
  releasesUrl: string
}
type Run = Target & Pick<CloudProject, 'owner' | 'repo'>
export type UploadPreview = {
  status: 'clean' | 'dirty'; branch: string; commit: string | null
  excludedFiles: string[]
  ignoredArtifacts: string[]
}
export type UploadResult = { status: string; branch: string; committed: boolean; commit: string | null; pushed: boolean; remote: string }
// 与后端 repo_setup.rs 的 CheckResult / EnsureResult（camelCase）对齐；远端字段不可知时为 null。
export type CheckResult = {
  status: string; hasGit: boolean; hasOrigin: boolean; repoExists: boolean | null
  defaultBranch: string | null; empty: boolean | null; ready: boolean; httpCode: number | null
}
export type EnsureResult = {
  status: string; repoCreated: boolean; gitInitialized: boolean; originAdded: boolean
  initialCommitPushed: boolean; httpCode: number | null
}
export type WorkflowTemplateResult = { workflowPath: string; kind: 'tauri' | 'generic' }
export type CloudNotice = 'workflow_generated' | 'repo_created' | 'repo_ready'
export type CloudState = {
  phase?: 'checking' | 'confirming' | 'pushing' | 'uploadPreview' | 'uploadConfirm' | 'uploading'
    | 'repoCheck' | 'repoCreate' | 'workflowGenerate'
  preview?: Target
  uploadSetup?: 'create' | 'link'
  uploadRetry?: 'identity' | 'sync'
  upload?: UploadPreview
  message?: string
  includeUntracked?: boolean
  excludeArtifacts?: boolean
  run?: Run
  result?: BuildStatus
  polling?: boolean
  waitingTimedOut?: boolean
  refreshing?: boolean
  retryVersion?: string
  error?: string
  repo?: CheckResult | null
  // 仓库 setup 区专用错误，与主 error（云端打包/上传错误）隔离；setupError 为同值别名。
  repoError?: string
  setupError?: string
  publicRepo?: boolean
  notice?: CloudNotice
  generatedNotice?: CloudNotice
}

type Invoke = <T>(command: string, args: Record<string, unknown>) => Promise<T>

export function cloudError(reason: unknown) {
  return typeof reason === 'string' && /^[a-z_]+$/.test(reason) ? reason : 'unknown'
}

export function githubLink(run: Pick<Run, 'owner' | 'repo'>, section: 'actions' | 'releases', url?: string) {
  const base = `https://github.com/${encodeURIComponent(cleanRepoPart(run.owner))}/${encodeURIComponent(cleanRepoPart(run.repo))}/${section}`
  return url && (url === base || url.startsWith(`${base}/`) || url.startsWith(`${base}?`)) ? url : base
}

export function repoSetupAction(repo: CloudState['repo']) {
  if (repo?.status !== 'ok') return
  if (repo.repoExists === false) return 'create'
  if (repo.repoExists && !repo.hasOrigin) return 'link'
}

const RETRYABLE_RELEASE_ERRORS = new Set(['network', 'push_unknown', 'push_failed', 'dispatch_failed', 'api_failed'])

// Each mounted project owns its lock, timer and request generation.
export function createCloudSession(input: CloudProject, invoke: Invoke,
  publish: (state: CloudState) => void, setBusy: (busy: boolean) => void) {
  const project = { ...input, owner: cleanRepoPart(input.owner), repo: cleanRepoPart(input.repo) }
  if (project.target === 'all') delete project.target
  let selection: { target?: CloudTarget } = project.target ? { target: project.target } : {}
  let state: CloudState = { publicRepo: false }
  const repoArgs = { projectDir: project.projectDir, owner: project.owner, repo: project.repo }
  let retryOptions: { identityName?: string; identityEmail?: string; syncRemote?: boolean } = {}
  let confirmedUpload: Pick<UploadPreview, 'branch' | 'commit'> | undefined
  // One immediate lookup and twelve 10-second intervals. Stop counting once Actions finds the run.
  let remainingLookups: number | undefined
  let disposed = false
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  function update(change: CloudState) {
    const locked = Boolean(state.phase)
    state = { ...state, ...change }
    if (!state.error || state.repo?.status === 'origin_mismatch' || repoSetupAction(state.repo)) {
      state.uploadRetry = undefined
    }
    // repoError 与 setupError、notice 与 generatedNotice 同步为同一值，供两种命名口径读取。
    if ('repoError' in change) state.setupError = change.repoError
    if ('setupError' in change && !('repoError' in change)) state.repoError = change.setupError
    if ('notice' in change) state.generatedNotice = change.notice
    if ('generatedNotice' in change && !('notice' in change)) state.notice = change.generatedNotice
    if (locked !== Boolean(state.phase)) setBusy(!locked)
    publish(state)
  }

  // 建仓可能部分成功，恢复检测时优先保留原始失败原因。
  async function reloadRepo(id: number, failure?: string) {
    try {
      const repo = await invoke<CheckResult>('check_github_repo_ready',
        { projectDir: project.projectDir, owner: project.owner, repo: project.repo })
      if (generation !== id || disposed) return
      update({ repo, repoError: failure ?? (repo.status === 'ok' ? undefined : cloudError(repo.status)) })
    } catch (reason) {
      if (generation !== id || disposed) return
      update({ repo: null, repoError: failure ?? cloudError(reason) })
    }
  }

  // 对外刷新：phase='repoCheck' 锁 busy；成功清 repoError，失败保留 repo=null 并写 repoError。
  async function refreshRepo() {
    if (disposed || state.phase || state.polling || state.refreshing) return
    const id = invalidate()
    update({ phase: 'repoCheck', notice: undefined })
    await reloadRepo(id)
    if (generation === id && !disposed && state.phase === 'repoCheck') update({ phase: undefined })
  }

  function setPublicRepo(value: boolean) {
    if (disposed || (state.phase && !(state.phase === 'uploadConfirm' && state.uploadSetup === 'create'))) return
    update({ publicRepo: value })
  }

  async function prepareRepo(id: number, isPublic: boolean) {
    update({ phase: 'repoCreate', publicRepo: isPublic, repoError: undefined, notice: undefined })
    let notice: CloudNotice | undefined
    let failure: string | undefined
    try {
      const result = await invoke<EnsureResult>('create_blank_github_repo',
        { projectDir: project.projectDir, owner: project.owner, repo: project.repo, isPublic })
      if (result.status !== 'ok') failure = cloudError(result.status)
      else notice = result.repoCreated ? 'repo_created' : 'repo_ready'
    } catch (reason) {
      failure = cloudError(reason)
    }
    if (generation !== id || disposed) return
    await reloadRepo(id, failure)
    if (generation !== id || disposed) return
    return notice
  }

  async function createBlankRepo(isPublic: boolean = state.publicRepo ?? false) {
    if (disposed || state.phase || state.polling || state.refreshing) return
    const id = invalidate()
    const notice = await prepareRepo(id, isPublic)
    if (generation !== id || disposed) return
    update({ phase: undefined, notice, error: notice && state.error === 'origin_missing' ? undefined : state.error })
  }

  // 生成工作流模板：成功后自动 refreshRepo 刷新仓库状态并 notice='workflow_generated'，
  // 同时清掉 workflow_missing 主错误。注意生成后 check() 仍会因工作流未提交/未推送而失败
  //（预期），组件需提示先点①上传代码再②打包。失败只写 repoError，不污染主 error。
  async function generateWorkflow() {
    if (disposed || state.phase || state.polling || state.refreshing) return
    const id = invalidate()
    update({ phase: 'workflowGenerate', repoError: undefined, notice: undefined })
    try {
      await invoke<WorkflowTemplateResult>('generate_cloud_workflow_template', { projectDir: project.projectDir })
    } catch (reason) {
      if (generation === id && !disposed) update({ phase: undefined, repoError: cloudError(reason) })
      return
    }
    if (generation !== id || disposed) return
    await reloadRepo(id)
    if (generation !== id || disposed) return
    update({ phase: undefined, error: state.error === 'workflow_missing' ? undefined : state.error, notice: 'workflow_generated' })
  }

  function invalidate() {
    clearTimeout(timer)
    return ++generation
  }

  async function loadUploadPreview(id: number) {
    try {
      const upload = await invoke<UploadPreview>('check_upload_code', repoArgs)
      if (generation !== id) return
      if (typeof upload?.branch !== 'string' || !upload.branch || (upload.commit !== null && typeof upload.commit !== 'string')) {
        update({ phase: undefined, error: 'repo_changed' })
        return
      }
      update({ phase: 'uploadConfirm', upload })
    } catch (reason) {
      if (generation === id) update({ phase: undefined, error: cloudError(reason) })
    }
  }

  async function checkUpload() {
    if (disposed || state.phase || state.polling || state.refreshing) return
    const id = invalidate()
    retryOptions = {}
    confirmedUpload = undefined
    const uploadSetup = repoSetupAction(state.repo)
    update({ phase: uploadSetup ? 'uploadConfirm' : 'uploadPreview', uploadSetup, uploadRetry: undefined,
      error: undefined, notice: undefined, upload: undefined, message: '', includeUntracked: true, excludeArtifacts: true })
    if (uploadSetup) return
    if (state.repo?.status === 'origin_mismatch') {
      update({ phase: undefined, error: 'origin_mismatch' })
      return
    }
    await loadUploadPreview(id)
  }

  function setUploadOptions(message: string, includeUntracked: boolean, excludeArtifacts = state.excludeArtifacts ?? true) {
    if (disposed || state.phase !== 'uploadConfirm') return
    update({ message, includeUntracked, excludeArtifacts })
  }

  async function confirmUpload() {
    if (disposed || state.phase !== 'uploadConfirm') return
    const id = invalidate()
    const setup = state.uploadSetup
    if (setup) {
      update({ phase: 'repoCheck', uploadSetup: undefined })
      await reloadRepo(id)
      if (generation !== id || disposed) return
      if (repoSetupAction(state.repo) !== setup) {
        update({ phase: undefined, error: state.repoError ?? 'repo_changed' })
        return
      }
      const notice = await prepareRepo(id, setup === 'create' && !!state.publicRepo)
      if (generation !== id || disposed) return
      if (!notice || state.repoError || notice !== (setup === 'create' ? 'repo_created' : 'repo_ready') ||
          !state.repo?.hasGit || !state.repo.hasOrigin || state.repo.repoExists !== true) {
        update({ phase: undefined, error: state.repoError ?? 'repo_changed' })
        return
      }
      update({ phase: 'uploadPreview', notice })
      return loadUploadPreview(id)
    }
    if (!state.upload) return
    confirmedUpload = { branch: state.upload.branch, commit: state.upload.commit }
    await pushUpload(id)
  }

  async function retryUpload(identity?: { identityName: string; identityEmail: string }) {
    if (disposed || state.phase || state.polling || state.refreshing || !state.uploadRetry) return
    if (state.uploadRetry === 'identity') {
      const name = identity?.identityName.trim()
      const email = identity?.identityEmail.trim()
      if (!name || /[<>\r\n]/.test(name) || !email || !/^[^@\s<>]+@[^@\s<>]+$/.test(email)) return
      retryOptions = { ...retryOptions, identityName: name, identityEmail: email }
    } else {
      retryOptions.syncRemote = true
    }
    await pushUpload(invalidate())
  }

  async function pushUpload(id: number) {
    if (!confirmedUpload) return
    update({ phase: 'uploading', upload: undefined, error: undefined, notice: undefined })
    try {
      await invoke<UploadResult>('upload_code', {
        ...repoArgs,
        expectedBranch: confirmedUpload.branch,
        expectedHead: confirmedUpload.commit,
        message: state.message?.trim() ? state.message : undefined,
        includeUntracked: state.includeUntracked ?? true,
        excludeArtifacts: state.excludeArtifacts ?? true,
        ...retryOptions,
      })
      if (generation !== id) return
      confirmedUpload = undefined
      retryOptions = {}
      update({ phase: undefined, message: undefined, includeUntracked: undefined, excludeArtifacts: undefined })
    } catch (reason) {
      if (generation !== id) return
      const error = cloudError(reason)
      const uploadRetry = ['identity_required', 'identity'].includes(error) ? 'identity'
        : ['behind', 'diverged'].includes(error) ? 'sync' : undefined
      if (!uploadRetry) {
        confirmedUpload = undefined
        retryOptions = {}
      }
      update({ phase: undefined, error, uploadRetry })
    }
  }

  async function check() {
    if (disposed || state.phase || state.polling || state.refreshing) return
    const id = invalidate()
    const version = state.retryVersion ?? project.version
    update({ phase: 'checking', error: undefined, notice: undefined, run: undefined, result: undefined, waitingTimedOut: false })
    try {
      const preview = await invoke<Target>('check_cloud_build_ready', { ...project, version })
      if (generation === id) update({ phase: 'confirming', preview: { ...preview, ...selection } })
    } catch (reason) {
      if (generation === id) {
        const error = cloudError(reason)
        const retryVersion = RETRYABLE_RELEASE_ERRORS.has(error) ? version : error === 'tag_exists' ? undefined : state.retryVersion
        update({ phase: undefined, error, retryVersion })
      }
    }
  }

  function cancel() {
    if (disposed) return
    if (state.phase === 'confirming') update({ phase: undefined, preview: undefined })
    if (state.phase === 'uploadConfirm') {
      update({ phase: undefined, upload: undefined, uploadSetup: undefined, message: undefined, includeUntracked: undefined, excludeArtifacts: undefined })
    }
  }

  async function confirm() {
    if (disposed || state.phase !== 'confirming' || !state.preview) return
    const id = invalidate()
    const version = state.retryVersion ?? project.version
    const { headSha: expectedHead, branch } = state.preview
    if (project.target && !branch) {
      update({ phase: undefined, preview: undefined, error: 'branch_missing' })
      return
    }
    update({ phase: 'pushing', preview: undefined, notice: undefined })
    try {
      const target = await invoke<Target>('trigger_cloud_build', { ...project, version, expectedHead, ...(project.target ? { expectedBranch: branch } : {}) })
      if (generation !== id) return
      const run = { ...target, ...selection, owner: project.owner, repo: project.repo }
      remainingLookups = 13
      update({ phase: undefined, run, result: undefined, polling: true, retryVersion: undefined })
      void refresh()
    } catch (reason) {
      if (generation === id) {
        const error = cloudError(reason)
        const retryVersion = RETRYABLE_RELEASE_ERRORS.has(error) ? version : error === 'tag_exists' ? undefined : state.retryVersion
        update({ phase: undefined, error, retryVersion })
      }
    }
  }

  async function refresh() {
    if (disposed || !state.run || state.phase || state.refreshing) return
    const id = invalidate()
    update({ refreshing: true, error: undefined })
    try {
      const result = await invoke<BuildStatus>('get_cloud_build_status', { ...state.run })
      if (generation !== id) return
      if (result.status !== 'waiting' || result.jobs.length) remainingLookups = undefined
      else if (remainingLookups && state.polling) remainingLookups--
      const waitingTimedOut = remainingLookups === 0
      const polling = state.polling && !waitingTimedOut && result.status !== 'completed'
      update({ result, refreshing: false, polling, waitingTimedOut })
      if (polling) timer = setTimeout(refresh, 10_000)
    } catch (reason) {
      if (generation === id) update({ refreshing: false, polling: false, waitingTimedOut: false, error: cloudError(reason) })
    }
  }

  function stop() {
    if (disposed || !state.polling) return
    invalidate()
    update({ polling: false, refreshing: false })
  }

  function setTarget(next: CloudTarget) {
    if (disposed || state.phase || state.polling || state.refreshing) return
    const normalized = next === 'all' ? undefined : next
    if (project.target === normalized) return
    invalidate()
    if (normalized) project.target = normalized
    else delete project.target
    selection = normalized ? { target: normalized } : {}
    remainingLookups = undefined
    update({ run: undefined, result: undefined, waitingTimedOut: false, error: undefined, notice: undefined })
  }

  function dispose() {
    if (disposed) return
    disposed = true
    invalidate()
    if (state.phase) setBusy(false)
  }

  return { check, cancel, confirm, refresh, stop, dispose, checkUpload, setUploadOptions, confirmUpload, retryUpload,
    refreshRepo, createBlankRepo, generateWorkflow, setPublicRepo, setTarget }
}
