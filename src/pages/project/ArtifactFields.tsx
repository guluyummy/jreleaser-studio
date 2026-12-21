import { useMemo } from 'react'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { AlertTriangle, File, Trash2 } from 'lucide-react'
import { baseName, errMsg } from '../../utils/appHelpers'
import { relativeOrNull } from '../../utils/projectEditor'
import type { ArtifactRecord } from '../../utils/release'
import { useShared } from '../../context/ProjectContext'
import { useI18n } from '../../i18n'
import type { FormInteraction } from './useFormInteraction'

type Props = {
  interaction: FormInteraction
  setNotice: (notice: string) => void
  dragOver: boolean
}

export function ArtifactFields({ interaction, setNotice, dragOver }: Props) {
  const { t } = useI18n()
  const tp = t.project
  const { config, setConfigField, records, addArtifacts, staging } = useShared()
  const { markTouched, noteInteraction } = interaction

  const recordByPath = useMemo(() => {
    const map = new Map<string, ArtifactRecord>()
    for (const item of records) map.set(item.path, item)
    return map
  }, [records])

  const outsideArtifacts = useMemo(
    () => config.artifacts.filter((abs) => !relativeOrNull(config.projectDir, abs)),
    [config.artifacts, config.projectDir],
  )

  async function onPickArtifacts() {
    if (!config.projectDir) {
      setNotice(tp.artifactsNeedFolderNotice)
      return
    }
    markTouched('artifacts')
    try {
      const selected = await openDialog({
        multiple: true,
        directory: false,
        title: tp.chooseArtifactsDialogTitle,
        defaultPath: config.projectDir,
      })
      if (!selected) return
      const files = (Array.isArray(selected) ? selected : [selected]).filter((p): p is string => typeof p === 'string' && Boolean(p))
      if (!files.length) return
      setNotice('')
      await addArtifacts(files)
    } catch (e) {
      setNotice(tp.artifactsAddFailedNotice(errMsg(e)))
    }
  }

  function removeArtifact(abs: string) {
    noteInteraction()
    setConfigField({ artifacts: config.artifacts.filter((a) => a !== abs) })
  }

  return (
    <div className={`field artifact-block${dragOver ? ' drag-over' : ''}`}>
      <div className="row-actions">
        <button type="button" className="btn tone-focus" onClick={() => void onPickArtifacts()} disabled={!config.projectDir}>
          <File size={14} strokeWidth={1.7} /> {tp.addArtifacts}
        </button>
        {!config.projectDir && <span className="field-hint">{tp.artifactsNeedFolder}</span>}
        {config.projectDir && <span className="field-hint">{tp.dragHint}</span>}
      </div>
      {staging && <p role="status">{tp.staging}</p>}
      {config.artifacts.length === 0 ? (
        <p className="field-hint">{tp.artifactsEmptyHint}</p>
      ) : (
        <ul className="artifact-list">
          {config.artifacts.map((abs) => {
            const rel = relativeOrNull(config.projectDir, abs)
            const record = recordByPath.get(abs)
            const failed = record?.error || baseName(abs).includes(' ')
            return (
              <li key={abs} className="artifact-row">
                <File size={14} strokeWidth={1.7} />
                <div className="artifact-meta">
                  <span className="artifact-name">{baseName(abs)}</span>
                  <span className="artifact-path">{rel ? tp.artifactInFolder(rel) : tp.artifactOutside(abs)}</span>
                  {!rel && <span className="artifact-warn"><AlertTriangle size={12} /> {tp.artifactOutsideWarn}</span>}
                  {record && record.source !== abs && <span className="artifact-staged-note break-all">{tp.artifactStagedNote} · {record.source} → {abs}</span>}
                  {failed && <span role="alert" className="artifact-warn">{record?.error ? tp.stageErrors[record.error] : tp.needsStaging}</span>}
                </div>
                {failed && <button type="button" className="btn btn-ghost btn-sm tone-focus" disabled={staging} onClick={() => void addArtifacts([abs])}>{tp.retry}</button>}
                <button type="button" className="btn btn-ghost btn-sm tone-focus" disabled={staging} onClick={() => removeArtifact(abs)} aria-label={tp.removeArtifactLabel(baseName(abs))}>
                  <Trash2 size={13} strokeWidth={1.7} /> {tp.removeArtifact}
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {outsideArtifacts.length > 0 && (
        <p className="field-hint field-hint-warn">{tp.artifactsOutsideWarn(outsideArtifacts.length)}</p>
      )}
    </div>
  )
}
