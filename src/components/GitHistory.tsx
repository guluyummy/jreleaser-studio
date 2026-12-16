import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { GitBranch, RefreshCw, Tag, X } from 'lucide-react'
import { useI18n, type Dictionary } from '../i18n'
import { layoutGraph } from '../utils/gitGraph'
import './git-history.css'

type Props = {
  projectDir: string
  busy: boolean
  setBusy: (busy: boolean) => void
  onRolledBack: () => void
}
type Commit = {
  hash: string
  parents: string[]
  branches: string[]
  tags: string[]
  author: string
  date: number
  message: string
}
type Graph = { head: string | null; branch: string | null; dirty: boolean; commits: Commit[] }
type Change = { status: string; path: string; oldPath?: string | null }
type Result = { head: string; stash: string | null }
type Failure = { code: keyof Dictionary['history']['errors']; stash?: string | null }

function failure(error: unknown): Failure {
  const e = error as Failure | null
  return e?.code ? e : { code: 'git_failed' }
}

function ErrorNotice({ error }: { error: Failure }) {
  const { t: { history: h } } = useI18n()
  return <p role="alert" className="gh-error">{Object.hasOwn(h.errors, error.code) ? h.errors[error.code] : h.errors.git_failed}</p>
}

function graph(projectDir: string, limit = 100) {
  return invoke<Graph>('get_git_graph', { projectDir, limit })
}

function relativeTime(timestamp: number, format: Intl.RelativeTimeFormat) {
  const seconds = timestamp - Date.now() / 1000
  for (const [unit, size] of [['year', 31536000], ['month', 2592000], ['day', 86400], ['hour', 3600], ['minute', 60]] as const) {
    if (Math.abs(seconds) >= size) return format.format(Math.trunc(seconds / size), unit)
  }
  return format.format(Math.trunc(seconds), 'second')
}

function Files({ projectDir, commit, cache, close }: Pick<Props, 'projectDir'> & { commit: Commit; cache: Map<string, Change[]>; close: () => void }) {
  const { t: { history: h } } = useI18n()
  const [files, setFiles] = useState<Change[] | undefined>(() => cache.get(commit.hash))
  const [error, setError] = useState<Failure>()
  useEffect(() => {
    const cached = cache.get(commit.hash)
    if (cached) {
      setFiles(cached)
      return
    }
    let current = true
    invoke<Change[]>('get_commit_files', { projectDir, hash: commit.hash }).then(
      data => {
        cache.set(commit.hash, data)
        if (current) setFiles(data)
      },
      reason => { if (current) setError(failure(reason)) },
    )
    return () => { current = false }
  }, [projectDir, commit.hash, cache])
  return <section className="gh-files" aria-live="polite">
    <div className="gh-bar"><strong>{h.files} · {commit.hash.slice(0, 8)} {files && `(${files.length})`}</strong>
      <button className="btn btn-ghost" onClick={close} aria-label={h.close}><X size={15} /></button>
    </div>
    <p>{commit.message}</p>
    {error ? <ErrorNotice error={error} /> : !files ? h.loading : !files.length ? h.noFiles :
      <ul>{files.map((file, index) => <li key={index}><code>{file.status}</code><span>{file.oldPath && `${file.oldPath} → `}{file.path}</span></li>)}</ul>}
  </section>
}

type DialogProps = Pick<Props, 'projectDir' | 'busy'> & {
  target: Commit
  source: Graph
  close: () => void
  run: (mode: 'safe' | 'hard', autoStash: boolean) => void
}

function RollbackDialog({ projectDir, busy, target, source, close, run }: DialogProps) {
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
      <button className="btn btn-ghost" disabled={busy} onClick={close}>{h.cancel}</button>
      {second && <button className="btn btn-ghost" disabled={busy} onClick={() => { setSecond(false); setConfirmed(false) }}>{h.back}</button>}
      {!error && (hard && !second ? <button className="btn btn-danger" disabled={blocked} onClick={() => setSecond(true)}>{h.next}</button> :
        <button key={second ? 'hard' : 'safe'} className={`btn ${hard ? 'btn-danger' : 'btn-primary'}`} disabled={blocked}
          onClick={() => run(hard ? 'hard' : 'safe', backup)}>{busy ? h.working : second ? h.confirm : h.rollback}</button>)}
    </div>
  </dialog>
}

export function GitHistory(props: Props) {
  const { t } = useI18n()
  return props.projectDir ? <History key={props.projectDir} {...props} /> : <p>{t.history.choose}</p>
}

type CommitRowProps = {
  commit: Commit
  x: number
  paths: string[]
  width: number
  head: boolean
  expanded: boolean
  busy: boolean
  canRollback: boolean
  locale: string
  format: Intl.RelativeTimeFormat
  rollbackLabel: string
  onToggle: (commit: Commit) => void
  onRollback: (commit: Commit) => void
}

const CommitRow = memo(function CommitRow({
  commit, x, paths, width, head, expanded, busy, canRollback, locale, format, rollbackLabel, onToggle, onRollback,
}: CommitRowProps) {
  const title = useMemo(() => commit.message.split('\n')[0], [commit.message])
  const fullDate = useMemo(() => new Date(commit.date * 1000).toLocaleString(locale), [commit.date, locale])
  const relDate = useMemo(() => relativeTime(commit.date, format), [commit.date, format])
  return <div className="gh-row" data-head={head} data-selected={expanded}>
    <button className="gh-node" disabled={busy} aria-expanded={expanded} onClick={() => onToggle(commit)}>
      <svg width={width} height={68} viewBox={`0 0 ${width} 68`} aria-hidden="true">
        {paths.map((path, i) => <path key={i} d={path} stroke="var(--text-3)" strokeWidth={1.5} fill="none" />)}
        <circle cx={x} cy={34} r={head ? 6 : 4} fill={head ? 'var(--success)' : 'var(--text)'} stroke="var(--panel)" strokeWidth={2} />
      </svg>
      <span className="gh-body">
        <span className="gh-title"><span title={commit.message}>{title}</span>
          {head && <b>HEAD</b>}
          {(commit.branches.length > 0 || commit.tags.length > 0) && <span className="gh-refs" title={[...commit.branches, ...commit.tags].join(' · ')}>
            {commit.branches.map(ref => <span key={ref}><GitBranch size={11} />{ref}</span>)}
            {commit.tags.map(ref => <span key={ref}><Tag size={11} />{ref}</span>)}
          </span>}
        </span>
        <span className="gh-meta"><code title={commit.hash}>{commit.hash.slice(0, 8)}</code><span>{commit.author}</span>
          <time title={fullDate}>{relDate}</time>
        </span>
      </span>
    </button>
    <button className="btn btn-ghost" disabled={!canRollback} onClick={() => onRollback(commit)}>{rollbackLabel}</button>
  </div>
})

function History({ projectDir, busy, setBusy, onRolledBack }: Props) {
  const { t: { history: h }, locale } = useI18n()
  const [revision, setRevision] = useState(0)
  const [data, setData] = useState<Graph>()
  const [error, setError] = useState<Failure>()
  const [selected, select] = useState<Commit>()
  const [target, setTarget] = useState<Commit>()
  const [outcome, setOutcome] = useState<Result | Failure>()
  const filesCacheRef = useRef(new Map<string, Change[]>())
  const running = useRef(false)
  const mounted = useRef(false)
  const format = useMemo(() => new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }), [locale])
  const layout = useMemo<{ width: number; rows: { x: number; paths: string[] }[] }>(
    () => layoutGraph(data?.commits ?? []), [data],
  )
  const onToggle = useCallback((commit: Commit) => {
    select(prev => (prev?.hash === commit.hash ? undefined : commit))
  }, [])
  useEffect(() => {
    mounted.current = true
    let current = true
    graph(projectDir).then(
      value => { if (current) setData(value) },
      reason => { if (current) setError(failure(reason)) },
    )
    return () => { current = false; mounted.current = false }
  }, [projectDir, revision])

  function refresh() {
    filesCacheRef.current.clear()
    select(undefined)
    setData(undefined)
    setError(undefined)
    setRevision(value => value + 1)
  }

  async function run(mode: 'safe' | 'hard', autoStash: boolean) {
    if (busy || running.current || !target || !data?.head || !data.branch) return
    running.current = true
    setBusy(true)
    let result: Result | Failure
    try {
      result = await invoke<Result>('rollback_to_commit', {
        projectDir, hash: target.hash, mode, autoStash, expectedHead: data.head, expectedBranch: data.branch,
      })
    } catch (reason) {
      result = failure(reason)
    } finally {
      running.current = false
      setBusy(false)
    }
    if (!mounted.current) return
    setTarget(undefined)
    setOutcome(result)
    refresh()
    if ('head' in result || result.stash) onRolledBack()
  }

  return <div className="gh">
    <div className="gh-bar">
      {data && <><GitBranch size={15} /><strong title={data.branch ?? h.detached}>{data.branch ?? h.detached}</strong>
        <span className={data.dirty ? 'gh-risk' : 'gh-ok'}>{data.dirty ? h.dirty : h.clean}</span></>}
      <button className="btn btn-ghost" disabled={busy || (!data && !error)} onClick={refresh}><RefreshCw size={14} />{h.refresh}</button>
    </div>
    {outcome && <div role="status" className="gh-result">
      {'head' in outcome ? <p className="gh-ok">{h.done} <code>{outcome.head.slice(0, 8)}</code></p> : <ErrorNotice error={outcome} />}
      {outcome.stash && <p>{h.saved} <code>{outcome.stash}</code></p>}
      <button className="btn btn-ghost" disabled={busy} aria-label={h.close} onClick={() => setOutcome(undefined)}><X size={14} /></button>
    </div>}
    {error ? <ErrorNotice error={error} /> : !data ? <p role="status">{h.loading}</p> : !data.commits.length ? <p>{h.errors.empty}</p> : <>
      {!data.branch && <p>{h.errors.detached}</p>}
      <div className="gh-list">
        {data.commits.map((commit, index) => {
          const { x, paths } = layout.rows[index]
          const head = commit.hash === data.head
          const expanded = selected?.hash === commit.hash
          return <CommitRow
            key={commit.hash}
            commit={commit}
            x={x}
            paths={paths}
            width={layout.width}
            head={head}
            expanded={expanded}
            busy={busy}
            canRollback={!busy && !head && Boolean(data.branch) && Boolean(data.head)}
            locale={locale}
            format={format}
            rollbackLabel={h.rollback}
            onToggle={onToggle}
            onRollback={setTarget}
          />
        })}
      </div>
      {selected && <Files key={selected.hash} projectDir={projectDir} commit={selected} cache={filesCacheRef.current} close={() => select(undefined)} />}
      {target && <RollbackDialog projectDir={projectDir} source={data} target={target} busy={busy} close={() => setTarget(undefined)} run={run} />}
    </>}
  </div>
}
