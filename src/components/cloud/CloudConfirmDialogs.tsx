import { type RefObject, useLayoutEffect, useRef } from 'react'
import { useI18n } from '../../i18n'
import type { CloudProject, CloudState, createCloudSession } from '../../utils/cloudBuild'

function UploadPaths({ title, paths }: { title: string; paths: string[] }) {
  return <section className="cb-paths">
    <strong>{title} ({paths.length})</strong>
    {paths.length > 0 && <ul className="tone-scrollbar tone-focus" aria-label={title} tabIndex={0}>
      {paths.map(path => <li key={path}><code>{path}</code></li>)}
    </ul>}
  </section>
}

type Props = {
  project: Required<CloudProject>
  platformLabel: string
  state: CloudState
  session: RefObject<ReturnType<typeof createCloudSession> | null>
}

export function CloudConfirmDialogs({ project, platformLabel, state, session }: Props) {
  const { t: { cloudBuild: c } } = useI18n()
  const { owner, repo, version, target } = project
  const single = target !== 'all'
  const { preview, upload, uploadSetup, message: draftMessage, includeUntracked, notice, publicRepo } = state
  const dialog = useRef<HTMLDialogElement>(null)
  const uploadDialog = useRef<HTMLDialogElement>(null)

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

  return <>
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
          <select className="settings-select tone-focus" aria-label={c.visibility} value={publicRepo ? 'public' : 'private'}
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
        <button type="button" className="btn tone-focus" onClick={() => session.current?.cancel()}>{c.cancel}</button>
        <button type="button" className="btn btn-primary tone-focus" disabled={state.phase !== 'uploadConfirm'} onClick={() => session.current?.confirmUpload()}>{uploadSetup === 'create' ? c.createUpload : uploadSetup === 'link' ? c.linkUpload : c.uploadCommit}</button>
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
        <dt>{c.platform}</dt><dd>{platformLabel}</dd>
        {single ? <>
          <dt>{c.branch}</dt><dd>{preview.branch}</dd>
          <dt>{c.targetVersion}</dt><dd>{version}</dd>
        </> : <><dt>{c.tag}</dt><dd>{preview.tag}</dd></>}
        <dt>{c.commit}</dt><dd><code title={preview.headSha}>{preview.headSha.slice(0, 8)}</code></dd>
        <dt>{c.workflow}</dt><dd>{preview.workflow}</dd>
      </dl>
      <div className="cb-row">
        <button type="button" className="btn tone-focus" onClick={() => session.current?.cancel()}>{c.cancel}</button>
        <button type="button" className="btn btn-primary tone-focus" disabled={state.phase !== 'confirming'} onClick={() => session.current?.confirm()}>{single ? c.dispatchBuild : c.push}</button>
      </div>
    </dialog>}
  </>
}
