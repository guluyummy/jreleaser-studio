import { invoke } from '@tauri-apps/api/core'
import { useI18n, type Dictionary } from '../../i18n'

export type Commit = {
  hash: string
  parents: string[]
  branches: string[]
  tags: string[]
  author: string
  date: number
  message: string
}
export type Graph = { head: string | null; branch: string | null; dirty: boolean; commits: Commit[] }
export type Change = { status: string; path: string; oldPath?: string | null }
export type Result = { head: string; stash: string | null }
export type Failure = { code: keyof Dictionary['history']['errors']; stash?: string | null }

export function failure(error: unknown): Failure {
  const e = error as Failure | null
  return e?.code ? e : { code: 'git_failed' }
}

export function ErrorNotice({ error }: { error: Failure }) {
  const { t: { history: h } } = useI18n()
  return <p role="alert" className="gh-error tone-wrap-phrase" style={{ color: 'var(--tone-danger-ink)' }}>{Object.hasOwn(h.errors, error.code) ? h.errors[error.code] : h.errors.git_failed}</p>
}

export function graph(projectDir: string, limit = 100) {
  return invoke<Graph>('get_git_graph', { projectDir, limit })
}
