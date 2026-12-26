import './pipeline.css'
import { useState } from 'react'
import { ExternalLink, OctagonX, Play, Rocket, Send, Settings2, Terminal } from 'lucide-react'
import { CloudBuild } from '../../components/CloudBuild'
import { useShared } from '../../context/ProjectContext'
import { useI18n } from '../../i18n'
import { cleanRepoPart } from '../../utils/cloudBuild'
import { ReleaseLogs } from './ReleaseLogs'
import { ReleaseProgress } from './ReleaseProgress'
import { RepositoryStatus } from './RepositoryStatus'
import { useRelease } from './useRelease'

export function PipelinePage() {
  const { t } = useI18n()
  const tpl = t.pipeline
  const [mode, setMode] = useState<'cloud' | 'local'>('cloud')
  const { config, isDirty, busy, setBusy, staging, stagingFailed, draft } = useShared()
  const owner = cleanRepoPart(config.owner)
  const repo = cleanRepoPart(config.repo)
  const {
    ensuring, blocked, status, logs, panel, outcome, running, cancelling, publishing, retryVersion,
    disabled, ownerRepoFilled, showGitHubButton, checking, version, error,
    start, onCancel, onCheck, onOpenGitHub,
  } = useRelease(mode, owner, repo)

  const header = <>
    <div className="release-heading">
      <h1 id="page-title">{t.nav.pipeline}</h1>
      <button type="button" className="btn btn-ghost btn-sm release-mode-switch tone-focus"
        disabled={busy || running || ensuring}
        onClick={() => setMode(mode === 'cloud' ? 'local' : 'cloud')}>
        {mode === 'cloud' ? <Settings2 size={14} aria-hidden /> : <Rocket size={14} aria-hidden />}
        {mode === 'cloud' ? tpl.advancedLocal : tpl.backToCloud}
      </button>
    </div>
    <p className="panel-desc tone-wrap-phrase">{mode === 'cloud' ? tpl.cloudHint : tpl.localHint}</p>
    <p className="field-hint release-path">{tpl.currentFolder}{config.projectDir ? <code className="inline-code">{config.projectDir}</code> : <span className="field-hint-warn">{tpl.noFolderWarn}</span>}</p>
  </>
  if (mode === 'cloud') return <CloudBuild
    projectDir={config.projectDir} owner={owner} repo={repo}
    version={config.version.trim()} busy={busy || staging || draft !== null} setBusy={setBusy}
  >{header}</CloudBuild>

  return (
    <>
      <div className="panel">
        {header}
        <RepositoryStatus owner={owner} repo={repo} ensuring={ensuring} blocked={blocked} {...status} />
        <ReleaseProgress logs={logs} running={running} outcome={outcome} />

        {staging && <p role="status">{t.project.staging}</p>}
        {stagingFailed && <p role="alert" className="error-text">{t.project.stageBlocked}</p>}
        {config.projectDir && isDirty && <p className="field-hint field-hint-warn">{draft !== null ? t.project.applyFirst : t.project.dirty}</p>}
        <div className="form-actions save-row">
          <button type="button" className="btn btn-primary btn-dry tone-focus" disabled={disabled} onClick={() => void start('dryRun')}>
            <Play size={14} strokeWidth={1.7} /> {running ? tpl.running : tpl.dryRun}
          </button>
          <button type="button" className="btn btn-danger tone-focus" disabled={disabled || publishing || blocked || !ownerRepoFilled || stagingFailed} onClick={() => void start('publish')}>
            <Send size={14} strokeWidth={1.7} /> {publishing ? tpl.publishing : tpl.release}
          </button>
          {running && (
            <button type="button" className="btn btn-danger tone-focus" disabled={cancelling} onClick={() => void onCancel()}>
              <OctagonX size={14} strokeWidth={1.7} /> {cancelling ? tpl.cancelling : tpl.cancel}
            </button>
          )}
          {showGitHubButton && (
            <button type="button" className="btn btn-ghost tone-focus" onClick={() => void onOpenGitHub()}>
              <ExternalLink size={14} strokeWidth={1.7} /> {tpl.viewOnGitHub}
            </button>
          )}
          <button type="button" className="btn btn-ghost tone-focus" disabled={checking} onClick={() => void onCheck()}>
            <Terminal size={14} strokeWidth={1.7} /> {checking ? tpl.checking : tpl.checkEngine}
          </button>
        </div>
        {!config.projectDir.trim() && <p className="field-hint field-hint-warn">{tpl.noFolderButtonsWarn}</p>}
        {checking && <p className="status-line" role="status">{tpl.checkingStatus}</p>}
        {version && (
          <div className="engine-result">
            <span className="result-label">{tpl.engineVersionLabel}</span>
            <pre className="version-box">{version}</pre>
          </div>
        )}
        {retryVersion && <p className="field-hint" role="status">{tpl.retryVersionHint(retryVersion)}</p>}
        {error && <p className="error-text" role="alert">{error}</p>}
      </div>
      <ReleaseLogs logs={logs} {...panel} />
    </>
  )
}
