export type CheckRepoResult = {
  status: string
  hasGit: boolean
  hasOrigin: boolean
  repoExists: boolean | null
  defaultBranch: string | null
  empty: boolean | null
  ready: boolean
  httpCode?: number | null
}

export type StageResult = {
  originalPath: string
  stagedPath: string
  cleanedFileName: string
  wasRenamed: boolean
}

export type StageError = 'source_missing' | 'invalid_project' | 'staging_failed' | 'unsafe_path'
export type ArtifactRecord = { path: string; source: string; error?: StageError }

export async function stageArtifact(source: string, copy: () => Promise<StageResult>): Promise<ArtifactRecord> {
  if (!source.split(/[\\/]/).pop()?.includes(' ')) return { path: source, source }
  try {
    const result = await copy()
    if (result.wasRenamed && result.stagedPath) return { source, path: result.stagedPath }
  } catch (error) {
    const code = error instanceof Error ? error.message : error
    if (code === 'source_missing' || code === 'invalid_project' || code === 'unsafe_path') {
      return { source, path: source, error: code }
    }
  }
  return { source, path: source, error: 'staging_failed' }
}

export async function stageBatch(files: string[], copy: (source: string) => Promise<StageResult>,
  isCurrent: () => boolean, commit: (records: ArtifactRecord[]) => void) {
  const additions: ArtifactRecord[] = []
  for (const source of new Set(files)) {
    if (!isCurrent()) return
    additions.push(await stageArtifact(source, () => copy(source)))
  }
  if (isCurrent()) commit(additions)
}

export function mergeArtifacts(current: ArtifactRecord[], additions: ArtifactRecord[]) {
  const merged = [...current]
  const bySource = new Map<string, number>()
  const byPath = new Map<string, number>()
  for (let i = 0; i < merged.length; i++) {
    const item = merged[i]
    if (!bySource.has(item.source)) bySource.set(item.source, i)
    if (!byPath.has(item.path)) byPath.set(item.path, i)
  }
  for (const record of additions) {
    const sIdx = bySource.get(record.source)
    const pIdx = byPath.get(record.path)
    const index =
      sIdx !== undefined && pIdx !== undefined
        ? Math.min(sIdx, pIdx)
        : (sIdx ?? pIdx ?? -1)
    if (index < 0) {
      const nextIdx = merged.length
      merged.push(record)
      if (!bySource.has(record.source)) bySource.set(record.source, nextIdx)
      if (!byPath.has(record.path)) byPath.set(record.path, nextIdx)
    } else if (record.error || record.source !== record.path) {
      const prev = merged[index]
      merged[index] = record
      if (prev.source !== record.source && bySource.get(prev.source) === index) {
        bySource.delete(prev.source)
      }
      if (prev.path !== record.path && byPath.get(prev.path) === index) {
        byPath.delete(prev.path)
      }
      if (!bySource.has(record.source)) bySource.set(record.source, index)
      if (!byPath.has(record.path)) byPath.set(record.path, index)
    }
  }
  return merged
}

export type Action = 'prepare' | 'dryRun' | 'publish'

export function repoReady(result: CheckRepoResult) {
  return result.status === 'ok' && result.ready && result.empty === false
}

export function repoBlocked(status?: string) {
  return status === 'origin_mismatch' || status === 'branch_missing'
}

export async function runWorkflow(action: Action, steps: {
  stagingFailed: boolean
  isDirty: boolean
  configExists: boolean
  save: () => Promise<boolean>
  check: () => Promise<CheckRepoResult>
  confirmRepair: (state: CheckRepoResult) => Promise<boolean>
  ensure: () => Promise<boolean>
  checkTag?: () => Promise<void>
  confirmRelease: () => Promise<boolean>
  run: (dryRun: boolean) => Promise<void>
}) {
  if (action === 'publish' && steps.stagingFailed) return false
  if ((steps.isDirty || !steps.configExists) && !(await steps.save())) return false
  // Dry-Run never creates a repository or pushes a commit.
  if (action !== 'dryRun') {
    const state = await steps.check()
    if (!repoReady(state)) {
      if (state.status !== 'ok' || (state.repoExists !== false && state.empty == null)) return false
      if (!(await steps.confirmRepair(state)) || !(await steps.ensure())) return false
      if (!repoReady(await steps.check())) return false
    }
    if (action === 'prepare') return true
    if (steps.checkTag) await steps.checkTag()
    if (!(await steps.confirmRelease())) return false
  }
  await steps.run(action === 'dryRun')
  return true
}
