import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../../i18n'
import { ErrorNotice, failure, graph, type Commit, type Graph, type Failure } from './history'

type DialogProps = {
  projectDir: string
  busy: boolean
  target: Commit
  source: Graph
  close: () => void
  run: (mode: 'safe' | 'hard', autoStash: boolean) => void
}

export function RollbackDialog({ projectDir, busy, target, source, close, run }: DialogProps) {
  const { t: { history: h } } = useI18n()
  const dialog = useRef<HTMLDialogElement>(null)
  const [dirty, setDirty] = useState<boolean>()
  const [error, setError] = useState<Failure>()
  const [backup, setBackup] = useState(false)
  const [hard, setHard] = useState(false)
  const [second, setSecond] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    let current = true
    graph(projectDir, 1).then(fresh => {
      if (!current) return
      if (!fresh.head) setError({ code: 'empty' })
      else if (!fresh.branch) setError({ code: 'detached' })
      else if (fresh.head !== source.head || fresh.branch !== source.branch) setError({ code: 'changed' })
      else setDirty(fresh.dirty)
    }, reason => { if (current) setError(failure(reason)) })
    return () => { current = false; node.close() }
  }, [projectDir, source])

  const blocked = busy || dirty === undefined || (dirty && !backup) || (second && !confirmed)
  return <dialog ref={dialog} className="gh-dialog" aria-labelledby="gh-title" onCancel={event => {
    event.preventDefault()
    if (!busy) close()
  }}>
    <h2 id="gh-title">{second ? h.confirm : h.rollback}</h2>
    <p><code>{source.branch} · {source.head?.slice(0, 8)} → {target.hash.slice(0, 8)}</code></p>
    <p>{target.message.split('\n')[0]}</p>
    {error ? <ErrorNotice error={error} /> : dirty === undefined ? <p role="status">{h.checking}</p> : <>
      {second ? <div className="gh-error">
        <p role="alert">{h.second}</p>
        <label><input type="checkbox" disabled={busy} checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
          <code>git reset --hard {target.hash.slice(0, 8)}</code>
        </label>
      </div> : <fieldset disabled={busy}>
        <label><input type="radio" name="mode" checked={!hard} onChange={() => setHard(false)} />{h.safe}</label>
        <p>{h.safeHint}</p>
        <label className="gh-risk"><input type="radio" name="mode" checked={hard} onChange={() => setHard(true)} />{h.hard}</label>
        <p>{h.hardHint}</p>
      </fieldset>}
      {dirty && <div className="gh-error"><p>{h.warning}</p>
        <label><input type="checkbox" checked={backup} disabled={busy || second} onChange={e => setBackup(e.target.checked)} />{h.backup}</label>
      </div>}
      <p>{h.local}</p>
    </>}
    <div className="gh-actions">
      <button className="btn btn-ghost tone-focus" disabled={busy} onClick={close}>{h.cancel}</button>
      {second && <button className="btn btn-ghost tone-focus" disabled={busy} onClick={() => { setSecond(false); setConfirmed(false) }}>{h.back}</button>}
      {!error && (hard && !second ? <button className="btn btn-danger tone-focus" disabled={blocked} onClick={() => setSecond(true)}>{h.next}</button> :
        <button key={second ? 'hard' : 'safe'} className={`btn ${hard ? 'btn-danger' : 'btn-primary'}`} disabled={blocked}
          onClick={() => run(hard ? 'hard' : 'safe', backup)}>{busy ? h.working : second ? h.confirm : h.rollback}</button>)}
    </div>
  </dialog>
}
