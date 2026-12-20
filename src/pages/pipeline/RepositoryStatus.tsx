import { Check, Clock, Loader2, XCircle } from 'lucide-react'
import { useShared } from '../../context/ProjectContext'
import { useI18n, type Dictionary } from '../../i18n'
import { repoReady } from '../../utils/release'
import { ensureStatusText, repoMissingItems } from './repoStatus'
import type { SetupStepId, SetupStepState, useRepository } from './useRepository'

function setupStepLabel(env: Dictionary['pipeline']['env'], step: SetupStepId): string {
  switch (step) {
    case 'repo':
      return env.stepRepo
    case 'git':
      return env.stepGit
    case 'origin':
      return env.stepOrigin
    case 'branch':
      return env.stepBranch
  }
}

function setupStateLabel(env: Dictionary['pipeline']['env'], state: SetupStepState): string {
  switch (state) {
    case 'running':
      return env.stepRunning
    case 'done':
      return env.stepDone
    case 'skipped':
      return env.stepSkipped
    case 'failed':
      return env.stepFailed
    default:
      return env.stepWaiting
  }
}

type Props = ReturnType<typeof useRepository>['status'] & {
  owner: string
  repo: string
  ensuring: boolean
  blocked: boolean
}

export function RepositoryStatus({
  owner, repo, ensuring, blocked, envState, envChecking, ensureError, setupSteps, recheck,
}: Props) {
  const { config, busy, isPublic, setPublic } = useShared()
  const { t } = useI18n()
  const env = t.pipeline.env
  const ownerRepoFilled = Boolean(owner && repo)
  const missingItems = repoMissingItems(envState, env)
  const envReady = envState && repoReady(envState)
  const envUnknown = envState && envState.status !== 'ok'
  const destination = owner + '/' + repo
  const showSetupSteps = ensuring || Object.values(setupSteps).some((s) => s !== 'waiting')

  return (
    <div className="env-status" aria-live="polite">
      <div className="env-status-head">
        <span className={envReady ? 'status-dot status-dot-ok' : envUnknown || missingItems.length ? 'status-dot status-dot-fail' : 'status-dot'} />
        <strong className="env-status-title">{env.title}</strong>
      </div>
      {!config.projectDir.trim() ? (
        <p className="field-hint">{env.noFolder}</p>
      ) : envChecking ? (
        <p className="status-line env-status-line" role="status"><Loader2 size={13} className="spin" />{env.checking}</p>
      ) : envReady ? (
        <p className="status-line env-status-line" role="status"><span className="status-dot status-dot-ok" />{env.ready}</p>
      ) : (
        <>
          {missingItems.length > 0 && (
            <p className="env-missing">
              <span className="env-missing-label">{env.missingLabel}</span>
              {missingItems.join(', ')}
            </p>
          )}
          {envUnknown && <p className="error-text" role="alert">{ensureStatusText(envState, env)}</p>}
          {ownerRepoFilled && envState?.status === 'ok' && envState.repoExists !== false && envState.empty == null && <p className="field-hint">{env.unknownStatus}</p>}
          {!ownerRepoFilled && <p className="field-hint">{env.needOwnerRepo}</p>}
        </>
      )}
      {ownerRepoFilled && <p className="field-hint">GitHub · {destination}{envState?.defaultBranch && ' · ' + env.defaultBranch + ' ' + envState.defaultBranch}</p>}
      {config.projectDir.trim() && envState?.repoExists === false && (
        <div className="form-actions env-action-row">
            <label>{env.visibility} <select className="settings-select" disabled={busy} value={isPublic ? 'public' : 'private'} onChange={event => setPublic(event.target.value === 'public')}>
              <option value="public">{env.public}</option>
              <option value="private">{env.private}</option>
            </select></label>
        </div>
      )}
      {blocked && <button type="button" className="btn btn-ghost btn-sm" disabled={busy || envChecking} onClick={recheck}>{env.recheck}</button>}
      {showSetupSteps && (
        <div className="setup-steps" role="list" aria-label={env.stepsLabel}>
          {(Object.keys(setupSteps) as SetupStepId[]).map((step) => {
            const state = setupSteps[step]
            const Icon = state === 'running' ? Loader2 : state === 'done' || state === 'skipped' ? Check : state === 'failed' ? XCircle : Clock
            return (
              <div key={step} role="listitem" className={`setup-step setup-step-${state}`}>
                <span className="setup-step-icon" aria-hidden="true">
                  <Icon size={13} strokeWidth={1.8} className={state === 'running' ? 'spin' : undefined} />
                </span>
                <span className="setup-step-label">{setupStepLabel(env, step)}</span>
                <span className="setup-step-state">{setupStateLabel(env, state)}</span>
              </div>
            )
          })}
        </div>
      )}
      {ensureError && <p className="error-text" role="alert">{ensureError}</p>}
    </div>
  )
}
