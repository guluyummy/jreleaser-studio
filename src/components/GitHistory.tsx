import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { GitBranch, RefreshCw, X } from 'lucide-react'
import { useI18n } from '../i18n'
import { layoutGraph } from '../utils/gitGraph'
import { CommitRow, CommitFiles } from './history/CommitRow'
import { RollbackDialog } from './history/RollbackDialog'
import { ErrorNotice, failure, graph, type Change, type Commit, type Failure, type Graph, type Result } from './history/history'
import './git-history.css'

type Props = {
  projectDir: string
  busy: boolean
  setBusy: (busy: boolean) => void
  onRolledBack: () => void
}

export function GitHistory(props: Props) {
  const { t } = useI18n()
  return props.projectDir ? <History key={props.projectDir} {...props} /> : <p>{t.history.choose}</p>
}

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
      <button className="btn btn-ghost tone-focus" disabled={busy || (!data && !error)} onClick={refresh}><RefreshCw size={14} />{h.refresh}</button>
    </div>
    {outcome && <div role="status" className="gh-result">
      {'head' in outcome ? <p className="gh-ok">{h.done} <code>{outcome.head.slice(0, 8)}</code></p> : <ErrorNotice error={outcome} />}
      {outcome.stash && <p>{h.saved} <code>{outcome.stash}</code></p>}
      <button className="btn btn-ghost tone-focus" disabled={busy} aria-label={h.close} onClick={() => setOutcome(undefined)}><X size={14} /></button>
    </div>}
    {error ? <ErrorNotice error={error} /> : !data ? <p role="status">{h.loading}</p> : !data.commits.length ? <p>{h.errors.empty}</p> : <>
      {!data.branch && <p>{h.errors.detached}</p>}
      <div className="gh-list tone-scrollbar">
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
      {selected && <CommitFiles key={selected.hash} projectDir={projectDir} commit={selected} cache={filesCacheRef.current} close={() => select(undefined)} />}
      {target && <RollbackDialog projectDir={projectDir} source={data} target={target} busy={busy} close={() => setTarget(undefined)} run={run} />}
    </>}
  </div>
}
