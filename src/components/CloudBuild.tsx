import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { ChevronDown, Cloud, ExternalLink, RefreshCw, Upload, Loader2, OctagonX } from 'lucide-react'
import { useI18n } from '../i18n'
import { cleanRepoPart, type CloudTarget, cloudError, type UploadPreview, createCloudSession, githubLink, repoSetupAction, type CloudProject, type CloudState } from '../utils/cloudBuild'
import { PipelineTrack, type NodeState } from './PipelineTrack'
import { cloudStages } from '../utils/cloudStages'
import './cloud-build.css'

function UploadPaths({ title, paths }: { title: string; paths: string[] }) {
  return <section className="cb-paths">
    <strong>{title} ({paths.length})</strong>
    {paths.length > 0 && <ul aria-label={title} tabIndex={0}>
      {paths.map(path => <li key={path}><code>{path}</code></li>)}
    </ul>}
  </section>
}

type Props = Omit<CloudProject, 'target'> & { children: ReactNode; busy: boolean; setBusy: (busy: boolean) => void }

export function CloudBuild(props: Props) {
  const [target, setTarget] = useState<CloudTarget>('all')
  const owner = cleanRepoPart(props.owner)
  const repo = cleanRepoPart(props.repo)
  return <BuildCard key={JSON.stringify([props.projectDir, owner, repo, props.version, target])}
    {...props} owner={owner} repo={repo} target={target} setTarget={setTarget} />
}

function BuildCard({ projectDir, owner, repo, version, children, busy, setBusy, target, setTarget }:
  Props & { target: CloudTarget; setTarget: (target: CloudTarget) => void }) {
  const { t: { cloudBuild: c, pipeline: p } } = useI18n()
  const { env } = p
  const single = target !== 'all'
  const labels = { all: c.both, windows: c.windowsOnly, macos: c.macOnly }
  const start = { all: c.start, windows: c.startWindows, macos: c.startMac }
  const triggering = single ? c.dispatching : c.pushing
  const [state, setState] = useState<CloudState>({})
  const [openFailed, setOpenFailed] = useState(false)
  const session = useRef<ReturnType<typeof createCloudSession> | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const uploadDialog = useRef<HTMLDialogElement>(null)
  const lock = useRef(setBusy)
  useLayoutEffect(() => { lock.current = setBusy }, [setBusy])
  useLayoutEffect(() => {
    const current = createCloudSession({ projectDir, owner, repo, version, target }, invoke, setState, value => lock.current(value))
    session.current = current
    const canCheck = [projectDir, owner, repo].every(value => value.trim())
    if (canCheck) void current.refreshRepo()
    return () => current.dispose()
  }, [projectDir, owner, repo, version, target])

  const { phase, preview, upload, uploadSetup, uploadRetry, message: draftMessage, includeUntracked, run, result, polling, refreshing, error,
    repo: repoStatus, repoError, notice, publicRepo } = state
  const setupErrors: Record<string, string> = {
    ...c.errors, no_token: env.statusNoToken, invalid: env.statusInvalid, forbidden: env.statusForbidden,
    rate_limited: env.statusRateLimited, http: env.statusGeneric, branch_missing: env.branchMissing,
  }
  const noticeText = notice === 'workflow_generated' ? c.workflowGeneratedHint
    : notice === 'repo_created' ? c.repoCreatedHint : notice === 'repo_ready' ? c.repoReadyHint : undefined
  useLayoutEffect(() => {
    if (!preview) return
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [preview])
  useLayoutEffect(() => {
    if (!upload && !uploadSetup) return
    const node = uploadDialog.current!
    node.showModal()
    return () => node.close()
  }, [upload, uploadSetup])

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

  const blocked = busy || !!phase || polling || refreshing
  const tree = upload ?? snapshot.tree
  // 仓库复检完成后以新的预检结果为准，保留上传、推送和轮询的实际失败原因。
  const rechecked = !run && ready && !repoError && snapshot.tree && !snapshot.checking && error &&
    ['dirty', 'unpushed', 'workflow_missing', 'tag_exists'].includes(error)
  const operationError = rechecked ? undefined : error
  const issue = operationError ?? (action || phase ? undefined : snapshot.issue)
  const stages = cloudStages({ ...state, error: issue }, tree, target)
  const nodes = ['git sync', single ? 'dispatch' : 'git tag', 'macos', 'windows', 'release'].map((id, i) => {
    const stage = stages[i]
    const style: NodeState = stage === 'pending' ? 'waiting' : stage === 'cancelled' ? 'failed' : stage
    const caption = stage === 'pending' ? c.pending : stage === 'skipped' ? c.skipped
      : stage === 'cancelled' ? c.status.cancelled : i === 0 && stage === 'done' ? c.synced : undefined
    return { id, label: single && i === 1 ? c.dispatch : c.nodes[i], state: style, caption }
  })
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
  const envDot = envReady ? 'status-dot status-dot-ok' : envProblem || issue ? 'status-dot status-dot-fail' : 'status-dot'
  const progress = phase === 'uploading' ? c.uploading : phase === 'uploadPreview' ? c.uploadChecking
    : phase === 'checking' ? c.checking : phase === 'pushing' ? triggering : undefined
  const overall = progress || checking || (operationError ? p.stateFailed : run ? c.status[result?.conclusion ?? result?.status ?? 'waiting']
    : envProblem ? c.blocked : uploadFirst ? c.pending : envReady ? c.idle : c.blocked)
  const failed = result?.conclusion === 'failure' || result?.conclusion === 'cancelled'
  const success = result?.conclusion === 'success'
  const linksDisabled = !owner || !repo || repoStatus?.repoExists === false
  function open(section: 'actions' | 'releases') {
    setOpenFailed(false)
    const url = githubLink({ owner, repo }, section, section === 'actions' ? result?.actionsUrl : result?.releasesUrl)
    void openUrl(url).catch(() => setOpenFailed(true))
  }

  return <>
    <div className="panel cloud-build">
      {children}
      <div className="env-status" aria-live="polite">
        <div className="env-status-head"><span className={envDot} /><strong className="env-status-title">{env.title}</strong></div>
        <p className="status-line env-status-line" role="status">
          {checking ? <Loader2 size={13} className="spin" /> : <span className={envDot} />}
          {checking || envProblem || (envReady ? c.ready : uploadFirst ? c.pending : single ? c.singleHint : c.hint)}
        </p>
        <p className="field-hint">GitHub · {owner || '—'}/{repo || '—'} · {c.branch} {tree?.branch ?? repoStatus?.defaultBranch ?? '—'} · {c.targetVersion} {version ? 'v' + version.replace(/^v/, '') : '—'}</p>
        {missingWorkflow && <div className="form-actions env-action-row">
          <button type="button" className="btn btn-primary" disabled={blocked}
            onClick={() => session.current?.generateWorkflow()}>{c.generateWorkflow}</button>
        </div>}
        {noticeText && <p className="status-line" role="status"><span className="status-dot status-dot-ok" />{noticeText}</p>}
      </div>
      <PipelineTrack nodes={nodes} />
      <p className="status-line" role="status" aria-live="polite">
        <span className={failed || operationError || issue === 'tag_exists' ? 'status-dot status-dot-fail' : success ? 'status-dot status-dot-ok' : 'status-dot'} />
        {p.overallStatus}{overall}{run && (polling ? ' · ' + c.polling : result?.status !== 'completed' && ' · ' + c.stopped)}
      </p>
      {state.waitingTimedOut && <p className="field-hint" role="status">{c.waitingTimeout}</p>}
      {issue && issue !== repoError && !['dirty', 'workflow_missing'].includes(issue) && <p className="error-text" role="alert">
        {run && issue === 'head_changed' ? c.statusHeadChanged : describe(issue)}
      </p>}
      {uploadRetry === 'identity' && <form className="cb-identity" onSubmit={event => {
        event.preventDefault()
        const fields = new FormData(event.currentTarget)
        void session.current?.retryUpload({ identityName: String(fields.get('identityName')), identityEmail: String(fields.get('identityEmail')) })
      }}>
        <label className="cb-field">{c.identityName}
          <input name="identityName" required maxLength={200} pattern="[^<>]*[\p{L}\p{N}][^<>]*" disabled={blocked} />
        </label>
        <label className="cb-field">{c.identityEmail}
          <input name="identityEmail" type="email" required maxLength={254} pattern=".+@.+\..+" disabled={blocked} />
        </label>
        <button className="btn btn-primary" type="submit" disabled={blocked}>{c.identityRetry}</button>
      </form>}
      {uploadRetry === 'sync' && <div>
        <p className="field-hint">{c.syncHint}</p>
        <button type="button" className="btn btn-primary" disabled={blocked}
          onClick={() => session.current?.retryUpload()}>{c.syncRetry}</button>
      </div>}
      <div className="form-actions save-row">
        <button type="button" className={uploadFirst ? 'btn btn-primary btn-dry' : 'btn btn-ghost'} disabled={!uploadReady || blocked || repoStatus?.status === 'origin_mismatch'}
          onClick={() => session.current?.checkUpload()}><Upload size={14} strokeWidth={1.7} />{phase === 'uploadPreview' ? c.uploadChecking : phase === 'uploading' ? c.uploading : c.upload}</button>
        <div className="cb-split" role="group" aria-label={c.platform}>
          <button type="button" className={uploadFirst ? 'btn btn-ghost' : 'btn btn-primary btn-dry'} disabled={!ready || blocked}
            onClick={() => session.current?.check()}><Cloud size={14} strokeWidth={1.7} />{phase === 'checking' ? c.checking : phase === 'pushing' ? triggering : start[target]}</button>
          <label className={uploadFirst ? 'btn btn-ghost cb-select' : 'btn btn-primary cb-select'} title={c.platform}>
            <ChevronDown size={15} aria-hidden="true" />
            <select aria-label={c.platform} value={target} disabled={blocked}
              onChange={event => setTarget(event.target.value as CloudTarget)}>
              {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        </div>
        {polling ? <button type="button" className="btn btn-ghost cb-refresh" onClick={() => session.current?.stop()}><OctagonX size={14} />{c.stop}</button>
          : <button type="button" className="btn btn-ghost cb-refresh" disabled={blocked || !projectDir || !owner || !repo}
            onClick={() => run ? session.current?.refresh() : session.current?.refreshRepo()}>
            <RefreshCw size={14} className={refreshing || checking ? 'spin' : undefined} />{refreshing ? c.refreshing : c.refresh}
          </button>}
      </div>
    </div>
    <div className="panel cb-links">
      <div className="log-head">
        <div><h3>{c.logTitle}</h3><p className="panel-desc">{single ? c.singleHint : c.logDescription}</p></div>
        <div className="form-actions">
          <button type="button" className={failed ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm'} disabled={linksDisabled} onClick={() => open('actions')}>
            <ExternalLink size={14} />{c.actions}</button>
          <button type="button" className={success ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm'} disabled={linksDisabled} onClick={() => open('releases')}>
            <ExternalLink size={14} />{c.releases}</button>
        </div>
      </div>
      {run && <p className="field-hint"><code title={run.headSha}>{run.owner}/{run.repo} · {labels[run.target ?? 'all']} · {run.branch && run.branch + ' · '}{run.tag} · {run.headSha.slice(0, 8)}</code></p>}
      {openFailed && <p className="error-text" role="alert">{c.openFailed}</p>}
    </div>
    {(upload || uploadSetup) && <dialog className="cb-confirm" ref={uploadDialog} aria-labelledby="cb-upload-title" onCancel={event => {
      event.preventDefault()
      session.current?.cancel()
    }}>
      <h2 id="cb-upload-title">{uploadSetup === 'create' ? c.createUploadHint(`${owner}/${repo}`) : c.uploadConfirm}</h2>
      {uploadSetup && <p>{uploadSetup === 'create' ? c.createUploadDetails : c.linkUploadHint(`${owner}/${repo}`)}</p>}
      {upload && notice === 'repo_created' && <p><strong>{c.createdPreview}</strong></p>}
      {upload && notice === 'repo_ready' && <p><strong>{c.linkedPreview}</strong></p>}
      {upload && <p>{c.uploadWarning}</p>}
      <dl>
        <dt>{c.repository}</dt><dd><strong>{owner}/{repo}</strong></dd>
        {uploadSetup === 'create' && <><dt>{c.visibility}</dt><dd>
          <select className="settings-select" aria-label={c.visibility} value={publicRepo ? 'public' : 'private'}
            onChange={event => session.current?.setPublicRepo(event.target.value === 'public')}>
            <option value="private">{c.private}</option><option value="public">{c.public}</option>
          </select>
        </dd></>}
        {upload && notice === 'repo_created' && <><dt>{c.visibility}</dt><dd>{publicRepo ? c.public : c.private}</dd></>}
        {upload && <>
        <dt>{c.branch}</dt><dd>{upload.branch}</dd>
        <dt>{c.worktree}</dt><dd>{upload.status === 'clean' ? c.worktreeClean : c.worktreeDirty}</dd>
        <dt>{c.commit}</dt><dd><code title={upload.commit ?? ''}>{upload.commit ? upload.commit.slice(0, 8) : '—'}</code></dd>
        </>}
      </dl>
      <label className="cb-field">{c.uploadMessage}
        <input value={draftMessage ?? ''} onChange={event => session.current?.setUploadOptions(event.target.value, includeUntracked ?? true)} />
      </label>
      <label className="cb-check"><input type="checkbox" checked={includeUntracked ?? true}
        onChange={event => session.current?.setUploadOptions(draftMessage ?? '', event.target.checked)} />{c.uploadUntracked}</label>
      <label className="cb-check"><input type="checkbox" checked={state.excludeArtifacts ?? true}
        onChange={event => session.current?.setUploadOptions(draftMessage ?? '', includeUntracked ?? true, event.target.checked)} />{c.excludeArtifacts}</label>
      <p>{c.ignoreHint}</p>
      {upload && <>
        <UploadPaths title={state.excludeArtifacts === false ? c.matchedFiles : c.excludedFiles} paths={upload.excludedFiles} />
        <UploadPaths title={c.ignoredArtifacts} paths={upload.ignoredArtifacts} />
      </>}
      <div className="cb-row">
        <button type="button" className="btn" onClick={() => session.current?.cancel()}>{c.cancel}</button>
        <button type="button" className="btn btn-primary" onClick={() => session.current?.confirmUpload()}>{uploadSetup === 'create' ? c.createUpload : uploadSetup === 'link' ? c.linkUpload : c.uploadCommit}</button>
      </div>
    </dialog>}
    {preview && <dialog className="cb-confirm" ref={dialog} aria-labelledby="cb-title" onCancel={event => {
      event.preventDefault()
      session.current?.cancel()
    }}>
      <h2 id="cb-title">{single ? c.confirmDispatch : c.confirm}</h2>
      <p>{single ? c.dispatchWarning : c.warning}</p>
      <dl>
        <dt>{c.repository}</dt><dd>{owner}/{repo}</dd>
        <dt>{c.platform}</dt><dd>{labels[target]}</dd>
        {single ? <>
          <dt>{c.branch}</dt><dd>{preview.branch}</dd>
          <dt>{c.targetVersion}</dt><dd>{version}</dd>
        </> : <><dt>{c.tag}</dt><dd>{preview.tag}</dd></>}
        <dt>{c.commit}</dt><dd><code title={preview.headSha}>{preview.headSha.slice(0, 8)}</code></dd>
        <dt>{c.workflow}</dt><dd>{preview.workflow}</dd>
      </dl>
      <div className="cb-row">
        <button type="button" className="btn" onClick={() => session.current?.cancel()}>{c.cancel}</button>
        <button type="button" className="btn btn-primary" onClick={() => session.current?.confirm()}>{single ? c.dispatchBuild : c.push}</button>
      </div>
    </dialog>}
  </>
}
