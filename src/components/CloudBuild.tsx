import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { ChevronDown, Cloud, ExternalLink, RefreshCw, Upload, Loader2, OctagonX } from 'lucide-react'
import { useI18n } from '../i18n'
import { cleanRepoPart, type CloudTarget, createCloudSession, githubLink, type CloudProject, type CloudState } from '../utils/cloudBuild'
import { PipelineTrack, type NodeState } from './PipelineTrack'
import { CloudConfirmDialogs } from './cloud/CloudConfirmDialogs'
import { useCloudPreflight } from './cloud/useCloudPreflight'
import './cloud-build.css'

type Props = Omit<CloudProject, 'target'> & { children: ReactNode; busy: boolean; setBusy: (busy: boolean) => void }

export function CloudBuild(props: Props) {
  const [target, setTarget] = useState<CloudTarget>('all')
  const owner = cleanRepoPart(props.owner)
  const repo = cleanRepoPart(props.repo)
  return <BuildCard key={JSON.stringify([props.projectDir, owner, repo, props.version])}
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
  const lock = useRef(setBusy)
  const targetRef = useRef(target)
  targetRef.current = target
  useLayoutEffect(() => { lock.current = setBusy }, [setBusy])
  useLayoutEffect(() => {
    const current = createCloudSession({ projectDir, owner, repo, version, target: targetRef.current }, invoke, setState, value => lock.current(value))
    session.current = current
    const canCheck = [projectDir, owner, repo].every(value => value.trim())
    if (canCheck) void current.refreshRepo()
    return () => current.dispose()
  }, [projectDir, owner, repo, version])

  const project = { projectDir, owner, repo, version, target }
  const { phase, uploadRetry, run, result, polling, refreshing, repo: repoStatus, repoError, notice } = state
  const { uploadReady, ready, tree, operationError, issue, stages, uploadFirst, checking, missingWorkflow,
    describe, envProblem, envReady } = useCloudPreflight(project, state)
  const noticeText = notice === 'workflow_generated' ? c.workflowGeneratedHint
    : notice === 'repo_created' ? c.repoCreatedHint : notice === 'repo_ready' ? c.repoReadyHint : undefined
  const blocked = busy || !!phase || polling || refreshing
  const publishing = phase === 'checking' || phase === 'confirming' || phase === 'pushing' || Boolean(polling)
  const nodes = ['git sync', single ? 'dispatch' : 'git tag', 'macos', 'windows', 'release'].map((id, i) => {
    const stage = stages[i]
    const style: NodeState = stage === 'pending' ? 'waiting' : stage === 'cancelled' ? 'failed' : stage
    const caption = stage === 'pending' ? c.pending : stage === 'skipped' ? c.skipped
      : stage === 'cancelled' ? c.status.cancelled : i === 0 && stage === 'done' ? c.synced : undefined
    return { id, label: single && i === 1 ? c.dispatch : c.nodes[i], state: style, caption }
  })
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
          {checking && <Loader2 size={13} className="spin" />}
          {checking || envProblem || (envReady ? c.ready : uploadFirst ? c.pending : single ? c.singleHint : c.hint)}
        </p>
        <p className="field-hint">GitHub · {owner || '—'}/{repo || '—'} · {c.branch} {tree?.branch ?? repoStatus?.defaultBranch ?? '—'} · {c.targetVersion} {version ? 'v' + version.replace(/^v/, '') : '—'}</p>
        {missingWorkflow && <div className="form-actions env-action-row">
          <button type="button" className="btn btn-primary tone-focus" disabled={blocked}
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
      {state.retryVersion && <p className="field-hint" role="status">{c.retryVersionHint(state.retryVersion)}</p>}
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
        <button className="btn btn-primary tone-focus" type="submit" disabled={blocked}>{c.identityRetry}</button>
      </form>}
      {uploadRetry === 'sync' && <div>
        <p className="field-hint">{c.syncHint}</p>
        <button type="button" className="btn btn-primary tone-focus" disabled={blocked}
          onClick={() => session.current?.retryUpload()}>{c.syncRetry}</button>
      </div>}
      <div className="form-actions save-row">
        <button type="button" className={uploadFirst ? 'btn btn-primary btn-dry tone-focus' : 'btn btn-ghost tone-focus'} disabled={!uploadReady || blocked || repoStatus?.status === 'origin_mismatch'}
          onClick={() => session.current?.checkUpload()}><Upload size={14} strokeWidth={1.7} />{phase === 'uploadPreview' ? c.uploadChecking : phase === 'uploading' ? c.uploading : c.upload}</button>
        <div className="cb-split" role="group" aria-label={c.platform}>
          <button type="button" className={uploadFirst ? 'btn btn-ghost tone-focus' : 'btn btn-primary btn-dry tone-focus'} disabled={!ready || blocked}
            onClick={() => session.current?.check()}><Cloud size={14} strokeWidth={1.7} />{publishing ? c.publishing : start[target]}</button>
          <label className={uploadFirst ? 'btn btn-ghost cb-select' : 'btn btn-primary cb-select'} title={c.platform}>
            <ChevronDown size={15} aria-hidden="true" />
            <select aria-label={c.platform} value={target} disabled={blocked}
              onChange={event => {
                const next = event.target.value as CloudTarget
                session.current?.setTarget(next)
                setTarget(next)
              }}>
              {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        </div>
        {polling ? <button type="button" className="btn btn-ghost cb-refresh tone-focus" onClick={() => session.current?.stop()}><OctagonX size={14} />{c.stop}</button>
          : <button type="button" className="btn btn-ghost cb-refresh tone-focus" disabled={blocked || !projectDir || !owner || !repo}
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
    <CloudConfirmDialogs project={project} platformLabel={labels[target]} state={state} session={session} />
  </>
}
