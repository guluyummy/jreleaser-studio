import { memo, useEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { GitBranch, Tag, X } from 'lucide-react'
import { useI18n } from '../../i18n'
import { ErrorNotice, failure, type Commit, type Change, type Failure } from './history'

function relativeTime(timestamp: number, format: Intl.RelativeTimeFormat) {
  const seconds = timestamp - Date.now() / 1000
  for (const [unit, size] of [['year', 31536000], ['month', 2592000], ['day', 86400], ['hour', 3600], ['minute', 60]] as const) {
    if (Math.abs(seconds) >= size) return format.format(Math.trunc(seconds / size), unit)
  }
  return format.format(Math.trunc(seconds), 'second')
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

export const CommitRow = memo(function CommitRow({
  commit, x, paths, width, head, expanded, busy, canRollback, locale, format, rollbackLabel, onToggle, onRollback,
}: CommitRowProps) {
  const title = useMemo(() => commit.message.split('\n')[0], [commit.message])
  const fullDate = useMemo(() => new Date(commit.date * 1000).toLocaleString(locale), [commit.date, locale])
  const relDate = useMemo(() => relativeTime(commit.date, format), [commit.date, format])
  return <div className="gh-row" data-head={head} data-selected={expanded}>
    <button className="gh-node tone-focus" disabled={busy} aria-expanded={expanded} onClick={() => onToggle(commit)}>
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
    <button className="btn btn-ghost tone-focus" disabled={!canRollback} onClick={() => onRollback(commit)}>{rollbackLabel}</button>
  </div>
})

type FileProps = {
  projectDir: string
  commit: Commit
  cache: Map<string, Change[]>
  close: () => void
}

export function CommitFiles({ projectDir, commit, cache, close }: FileProps) {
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
      <button className="btn btn-ghost tone-focus" onClick={close} aria-label={h.close}><X size={15} /></button>
    </div>
    <p>{commit.message}</p>
    {error ? <ErrorNotice error={error} /> : !files ? h.loading : !files.length ? h.noFiles :
      <ul>{files.map((file, index) => <li key={index}><code>{file.status}</code><span>{file.oldPath && `${file.oldPath} → `}{file.path}</span></li>)}</ul>}
  </section>
}
