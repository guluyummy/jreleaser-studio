export type CloudProject = { projectDir: string; owner: string; repo: string; version: string }
type Target = { tag: string; headSha: string; workflow: string }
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
export type UploadPreview = { status: 'clean' | 'dirty'; branch: string; commit: string | null }
export type UploadResult = { status: string; branch: string; committed: boolean; commit: string | null; pushed: boolean; remote: string }
export type CloudState = {
  phase?: 'checking' | 'confirming' | 'pushing' | 'uploadPreview' | 'uploadConfirm' | 'uploading'
  preview?: Target
  upload?: UploadPreview
  message?: string
  includeUntracked?: boolean
  run?: Run
  result?: BuildStatus
  polling?: boolean
  refreshing?: boolean
  error?: string
}

type Invoke = <T>(command: string, args: Record<string, unknown>) => Promise<T>

export function cloudError(reason: unknown) {
  return typeof reason === 'string' && /^[a-z_]+$/.test(reason) ? reason : 'unknown'
}

export function githubLink(run: Pick<Run, 'owner' | 'repo'>, section: 'actions' | 'releases', url?: string) {
  const base = `https://github.com/${encodeURIComponent(run.owner)}/${encodeURIComponent(run.repo)}/${section}`
  return url && (url === base || url.startsWith(`${base}/`) || url.startsWith(`${base}?`)) ? url : base
}

// Each mounted project owns its lock, timer and request generation.
export function createCloudSession(project: CloudProject, invoke: Invoke,
  publish: (state: CloudState) => void, setBusy: (busy: boolean) => void) {
  let state: CloudState = {}
  let disposed = false
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  function update(change: CloudState) {
    const locked = Boolean(state.phase)
    state = { ...state, ...change }
    if (locked !== Boolean(state.phase)) setBusy(!locked)
    publish(state)
  }

  function invalidate() {
    clearTimeout(timer)
    return ++generation
  }

  function openUploadPreview(id: number, preview: UploadPreview) {
    if (disposed || generation !== id || (state.phase && state.phase !== 'uploadPreview')) return false
    update({ phase: 'uploadConfirm', upload: preview, message: '', includeUntracked: true })
    return true
  }

  async function checkUpload() {
    if (disposed || state.phase || state.polling || state.refreshing) return
    const id = invalidate()
    update({ phase: 'uploadPreview', error: undefined, upload: undefined, message: '', includeUntracked: true })
    try {
      const upload = await invoke<UploadPreview>('check_upload_code', { projectDir: project.projectDir, owner: project.owner, repo: project.repo })
      if (generation === id && !openUploadPreview(id, upload)) update({ phase: undefined })
    } catch (reason) {
      if (generation === id) update({ phase: undefined, error: cloudError(reason) })
    }
  }

  function setUploadOptions(message: string, includeUntracked: boolean) {
    if (disposed || state.phase !== 'uploadConfirm') return
    update({ message, includeUntracked })
  }

  async function confirmUpload() {
    if (disposed || state.phase !== 'uploadConfirm') return
    const id = invalidate()
    update({ phase: 'uploading', upload: undefined })
    try {
      const result = await invoke<UploadResult>('upload_code', {
        projectDir: project.projectDir, owner: project.owner, repo: project.repo,
        message: state.message?.trim() ? state.message : undefined,
        includeUntracked: state.includeUntracked ?? true,
      })
      if (generation === id) update({ phase: undefined, error: undefined, message: undefined })
      void result
    } catch (reason) {
      if (generation === id) update({ phase: undefined, error: cloudError(reason) })
    }
  }

  async function check() {
    if (disposed || state.phase || state.polling || state.refreshing) return
    const id = invalidate()
    update({ phase: 'checking', error: undefined })
    try {
      const preview = await invoke<Target>('check_cloud_build_ready', { ...project })
      if (generation === id) update({ phase: 'confirming', preview })
    } catch (reason) {
      if (generation === id) update({ phase: undefined, error: cloudError(reason) })
    }
  }

  function cancel() {
    if (!disposed && state.phase === 'confirming') update({ phase: undefined, preview: undefined })
  }

  async function confirm() {
    if (disposed || state.phase !== 'confirming' || !state.preview) return
    const id = invalidate()
    const expectedHead = state.preview.headSha
    update({ phase: 'pushing', preview: undefined })
    try {
      const target = await invoke<Target>('trigger_cloud_build', { ...project, expectedHead })
      if (generation !== id) return
      const run = { ...target, owner: project.owner, repo: project.repo }
      update({ phase: undefined, run, result: undefined, polling: true })
      void refresh()
    } catch (reason) {
      if (generation === id) update({ phase: undefined, error: cloudError(reason) })
    }
  }

  async function refresh() {
    if (disposed || !state.run || state.phase || state.refreshing) return
    const id = invalidate()
    update({ refreshing: true, error: undefined })
    try {
      const result = await invoke<BuildStatus>('get_cloud_build_status', { ...state.run })
      if (generation !== id) return
      const polling = state.polling && result.status !== 'completed'
      update({ result, refreshing: false, polling })
      if (polling) timer = setTimeout(refresh, 10_000)
    } catch (reason) {
      if (generation === id) update({ refreshing: false, polling: false, error: cloudError(reason) })
    }
  }

  function stop() {
    if (disposed || !state.polling) return
    invalidate()
    update({ polling: false, refreshing: false })
  }

  function dispose() {
    if (disposed) return
    disposed = true
    invalidate()
    if (state.phase) setBusy(false)
  }

  return { check, cancel, confirm, refresh, stop, dispose, checkUpload, setUploadOptions, confirmUpload }
}
