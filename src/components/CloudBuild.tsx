import { useLayoutEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { Cloud, ExternalLink, RefreshCw } from 'lucide-react'
import { useI18n } from '../i18n'
import { createCloudSession, githubLink, type CloudProject, type CloudState } from '../utils/cloudBuild'
import './cloud-build.css'

type Props = CloudProject & { busy: boolean; setBusy: (busy: boolean) => void }

export function CloudBuild(props: Props) {
  const { projectDir, owner, repo, version } = props
  return <BuildCard key={JSON.stringify([projectDir, owner, repo, version])} {...props} />
}

function BuildCard({ projectDir, owner, repo, version, busy, setBusy }: Props) {
  const { t: { cloudBuild: c } } = useI18n()
  const [state, setState] = useState<CloudState>({})
  const [openFailed, setOpenFailed] = useState(false)
  const session = useRef<ReturnType<typeof createCloudSession> | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const uploadDialog = useRef<HTMLDialogElement>(null)
  const lock = useRef(setBusy)
  useLayoutEffect(() => { lock.current = setBusy }, [setBusy])
  useLayoutEffect(() => {
    const current = createCloudSession({ projectDir, owner, repo, version }, invoke, setState, value => lock.current(value))
    session.current = current
    return () => current.dispose()
  }, [projectDir, owner, repo, version])

  const { phase, preview, upload, message: draftMessage, includeUntracked, run, result, polling, refreshing, error } = state
  useLayoutEffect(() => {
    if (!preview) return
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [preview])
  useLayoutEffect(() => {
    if (!upload) return
    const node = uploadDialog.current!
    node.showModal()
    return () => node.close()
  }, [upload])

  const ready = [projectDir, owner, repo, version].every(value => value.trim())
  const message = error && Object.hasOwn(c.errors, error) ? c.errors[error as keyof typeof c.errors] : c.errors.unknown
  function open(section: 'actions' | 'releases') {
    setOpenFailed(false)
    const url = githubLink({ owner, repo }, section, section === 'actions' ? result?.actionsUrl : result?.releasesUrl)
    void openUrl(url).catch(() => setOpenFailed(true))
  }

  return <section className="cloud-build" aria-label={c.title}>
    <div className="cb-row">
      <div className="cb-grow">
        <strong><Cloud size={16} aria-hidden />{c.title}</strong>
        <p>{ready ? c.hint : c.missing}</p>
      </div>
      <button type="button" className="btn" disabled={!ready || busy || !!phase || polling || refreshing}
        onClick={() => session.current?.checkUpload()}>
        {phase === 'uploadPreview' ? c.uploadChecking : phase === 'uploading' ? c.uploading : c.upload}
      </button>
      <button type="button" className="btn btn-primary" disabled={!ready || busy || !!phase || polling || refreshing}
        onClick={() => session.current?.check()}>
        {phase === 'checking' ? c.checking : phase === 'pushing' ? c.pushing : c.start}
      </button>
    </div>
    {upload && <dialog className="cb-confirm" ref={uploadDialog} aria-labelledby="cb-upload-title" onCancel={event => {
      event.preventDefault()
      session.current?.cancel()
    }}>
      <h2 id="cb-upload-title">{c.uploadConfirm}</h2>
      <p>{c.uploadWarning}</p>
      <dl>
        <dt>{c.branch}</dt><dd>{upload.branch}</dd>
        <dt>{c.worktree}</dt><dd>{upload.status === 'clean' ? c.worktreeClean : c.worktreeDirty}</dd>
        <dt>{c.commit}</dt><dd><code title={upload.commit ?? ''}>{upload.commit ? upload.commit.slice(0, 8) : '—'}</code></dd>
      </dl>
      <label className="cb-field">{c.uploadMessage}
        <input value={draftMessage ?? ''} onChange={event => session.current?.setUploadOptions(event.target.value, includeUntracked ?? true)} />
      </label>
      <label className="cb-check"><input type="checkbox" checked={includeUntracked ?? true}
        onChange={event => session.current?.setUploadOptions(draftMessage ?? '', event.target.checked)} />{c.uploadUntracked}</label>
      <div className="cb-row">
        <button type="button" className="btn" onClick={() => session.current?.cancel()}>{c.cancel}</button>
        <button type="button" className="btn btn-primary" onClick={() => session.current?.confirmUpload()}>{c.uploadCommit}</button>
      </div>
    </dialog>}
    {preview && <dialog className="cb-confirm" ref={dialog} aria-labelledby="cb-title" onCancel={event => {
      event.preventDefault()
      session.current?.cancel()
    }}>
      <h2 id="cb-title">{c.confirm}</h2>
      <p>{c.warning}</p>
      <dl>
        <dt>{c.repository}</dt><dd>{owner}/{repo}</dd>
        <dt>{c.tag}</dt><dd>{preview.tag}</dd>
        <dt>{c.commit}</dt><dd><code title={preview.headSha}>{preview.headSha.slice(0, 8)}</code></dd>
        <dt>{c.workflow}</dt><dd>{preview.workflow}</dd>
      </dl>
      <div className="cb-row">
        <button type="button" className="btn" onClick={() => session.current?.cancel()}>{c.cancel}</button>
        <button type="button" className="btn btn-primary" onClick={() => session.current?.confirm()}>{c.push}</button>
      </div>
    </dialog>}
    {run && <div className="cb-status">
      <div className="cb-row" role="status">
        <code className="cb-grow" title={run.headSha}>{run.owner}/{run.repo} · {run.tag} · {run.headSha.slice(0, 8)}</code>
        <strong data-result={result?.conclusion}>{c.status[result?.conclusion ?? result?.status ?? 'waiting']}</strong>
      </div>
      {result?.jobs.map((job, index) => <div className="cb-row" key={index}>
        <span className="cb-grow">{job.name}</span>
        <span data-result={job.conclusion}>{c.status[job.conclusion ?? job.status]}</span>
      </div>)}
      <div className="cb-row">
        <span className="cb-grow">{polling ? c.polling : result?.status !== 'completed' && c.stopped}</span>
        {polling && <button type="button" className="btn btn-sm" onClick={() => session.current?.stop()}>{c.stop}</button>}
        <button type="button" className="btn btn-sm" disabled={refreshing || !!phase} onClick={() => session.current?.refresh()}>
          <RefreshCw size={12} className={refreshing ? 'spin' : undefined} />{refreshing ? c.refreshing : c.refresh}
        </button>
      </div>
    </div>}
    {error && <p className="cb-error" role="alert">{message}</p>}
    {(run || error === 'push_unknown' || error === 'tag_exists') && <div className="cb-row">
      {result?.conclusion === 'success' && <button type="button" className="btn btn-primary btn-sm"
        onClick={() => open('releases')}>{c.releases}<ExternalLink size={12} /></button>}
      <button type="button" className={result?.conclusion === 'failure' ? 'btn btn-primary btn-sm' : 'cb-link'}
        onClick={() => open('actions')}>{c.actions}<ExternalLink size={12} /></button>
    </div>}
    {openFailed && <p className="cb-error" role="alert">{c.openFailed}</p>}
  </section>
}
