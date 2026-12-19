import type { CloudState, CloudTarget, UploadPreview } from './cloudBuild'

export type CloudStage = 'waiting' | 'running' | 'done' | 'failed' | 'pending' | 'skipped' | 'cancelled'

type Job = NonNullable<CloudState['result']>['jobs'][number]

function syncStage(state: CloudState, worktree?: UploadPreview): CloudStage {
  const { phase, error } = state
  if (phase === 'uploading' || phase === 'uploadPreview') return 'running'
  if (error === 'dirty' || error === 'unpushed') return 'pending'
  if (error && ['repo_changed', 'behind', 'diverged', 'empty', 'identity', 'identity_required', 'sync_conflict', 'sync_failed', 'sync_recovery', 'commit_failed', 'fetch_failed', 'push_rejected'].includes(error)) return 'failed'
  const preview = state.upload ?? worktree
  if (preview?.status === 'dirty') return 'pending'
  if (preview?.status === 'clean' || state.run || phase === 'confirming' || phase === 'pushing') return 'done'
  return 'waiting'
}

function triggerStage({ phase, run, error }: CloudState): CloudStage {
  if (phase === 'checking' || phase === 'pushing') return 'running'
  if (phase === 'confirming') return 'waiting'
  if (run) return 'done'
  if (error === 'dispatch_failed' || error === 'dispatch_unsupported' || error === 'auth') return 'failed'
  if (error === 'tag_exists' || error === 'push_failed' || error === 'head_changed') return 'failed'
  return 'waiting'
}

function jobStage(job: Job): CloudStage {
  if (job.status === 'in_progress') return 'running'
  if (job.status !== 'completed') return 'waiting'
  if (job.conclusion === 'success') return 'done'
  if (job.conclusion === 'failure') return 'failed'
  if (job.conclusion === 'cancelled') return 'cancelled'
  // 后端将 skipped 和 neutral 都归一化为 completed + null。
  return 'skipped'
}

function aggregate(jobs: Job[]): CloudStage {
  if (!jobs.length) return 'waiting'
  const stages = jobs.map(jobStage)
  for (const stage of ['failed', 'cancelled', 'running', 'waiting', 'skipped'] as const) {
    if (stages.includes(stage)) return stage
  }
  return 'done'
}

export function cloudStages(state: CloudState, worktree?: UploadPreview,
  target: CloudTarget = state.run?.target ?? state.preview?.target ?? 'all'): CloudStage[] {
  const jobs = state.result?.jobs ?? []
  return [
    syncStage(state, worktree),
    triggerStage(state),
    target === 'windows' ? 'skipped' : aggregate(jobs.filter(job => /^(?:macos|Build \(macos-latest\))$/i.test(job.name))),
    target === 'macos' ? 'skipped' : aggregate(jobs.filter(job => /^(?:windows|Build \(windows-latest\))$/i.test(job.name))),
    aggregate(jobs.filter(job => /^(Draft )?release$/i.test(job.name))),
  ]
}
