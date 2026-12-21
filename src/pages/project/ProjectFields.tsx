import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { FolderOpen } from 'lucide-react'
import { errMsg } from '../../utils/appHelpers'
import { bumpVersion } from '../../utils/projectEditor'
import { useShared } from '../../context/ProjectContext'
import { useI18n } from '../../i18n'
import type { FormInteraction } from './useFormInteraction'

type Props = {
  interaction: FormInteraction
  setNotice: (notice: string) => void
}

export function ProjectFields({ interaction, setNotice }: Props) {
  const { t } = useI18n()
  const tp = t.project
  const { config, setConfigField, configExists, switchToProject, busy: saving, staging } = useShared()
  const { markTouched, noteInteraction, showFieldWarn } = interaction

  async function onPickDir() {
    markTouched('projectDir')
    try {
      const selected = await openDialog({ directory: true, multiple: false, title: tp.folderLabel })
      if (typeof selected !== 'string' || !selected) return
      switchToProject(selected)
    } catch (e) {
      setNotice(tp.chooseFolderFailedNotice(errMsg(e)))
    }
  }

  return (
    <>
      <div className="field">
        <label htmlFor="project-folder">{tp.folderLabel}</label>
        <div className="row-actions">
          <button type="button" className={`btn tone-focus${config.projectDir ? '' : ' btn-primary'}`} onClick={() => void onPickDir()} disabled={saving || staging}>
            <FolderOpen size={14} strokeWidth={1.7} /> {tp.chooseFolder}
          </button>
          <input
            id="project-folder" className="token-input path-input tone-focus"
            readOnly
            placeholder={tp.folderPlaceholder}
            value={config.projectDir}
            aria-label={tp.folderAriaLabel}
          />
        </div>
        {!config.projectDir && showFieldWarn('projectDir') && <p className="field-hint field-hint-warn">{tp.folderMissingWarn}</p>}
        {configExists && config.projectDir && <p className="field-hint">{tp.folderExistsHint}</p>}
      </div>

      <div className="form-grid">
        <div className="field">
          <label htmlFor="proj-name">{tp.nameLabel}</label>
          <input id="proj-name" className="token-input tone-focus" placeholder={tp.namePlaceholder} value={config.name} onBlur={() => markTouched('name')} onChange={(e) => { noteInteraction(); setConfigField({ name: e.target.value }) }} />
          {!config.name.trim() && showFieldWarn('name') && <p className="field-hint field-hint-warn">{tp.nameWarn}</p>}
        </div>
        <div className="field">
          <label htmlFor="proj-version">{tp.versionLabel}</label>
          <div className="version-row">
            <input id="proj-version" className="token-input tone-focus" placeholder={tp.versionPlaceholder} value={config.version} onBlur={() => markTouched('version')} onChange={(e) => { noteInteraction(); setConfigField({ version: e.target.value }) }} />
            <button
              type="button"
              className="btn btn-ghost btn-sm version-bump-btn tone-focus"
              title={tp.versionBumpTitle}
              aria-label={tp.versionBumpTitle}
              onClick={() => { setConfigField({ version: bumpVersion(config.version) }); markTouched('version'); noteInteraction() }}
            >
              +0.0.1
            </button>
          </div>
          {!config.version.trim() && showFieldWarn('version') && <p className="field-hint field-hint-warn">{tp.versionWarn}</p>}
        </div>
      </div>

      <div className="field">
        <label htmlFor="proj-desc">{tp.descriptionLabel}</label>
        <input id="proj-desc" className="token-input tone-focus" placeholder={tp.descriptionPlaceholder} value={config.description} onBlur={() => markTouched('description')} onChange={(e) => { noteInteraction(); setConfigField({ description: e.target.value }) }} />
      </div>
    </>
  )
}

export function RepositoryFields({ interaction }: Pick<Props, 'interaction'>) {
  const { t } = useI18n()
  const tp = t.project
  const { config, setConfigField } = useShared()
  const { markTouched, noteInteraction, showFieldWarn } = interaction

  return (
    <div className="form-grid">
      <div className="field">
        <label htmlFor="gh-owner">{tp.ownerLabel}</label>
        <input id="gh-owner" className="token-input tone-focus" placeholder={tp.ownerPlaceholder} value={config.owner} onBlur={() => markTouched('owner')} onChange={(e) => { noteInteraction(); setConfigField({ owner: e.target.value }) }} />
        {!config.owner.trim() && showFieldWarn('owner') && <p className="field-hint field-hint-warn">{tp.ownerWarn}</p>}
      </div>
      <div className="field">
        <label htmlFor="gh-repo">{tp.repoLabel}</label>
        <input id="gh-repo" className="token-input tone-focus" placeholder={tp.repoPlaceholder} value={config.repo} onBlur={() => markTouched('repo')} onChange={(e) => { noteInteraction(); setConfigField({ repo: e.target.value }) }} />
        {!config.repo.trim() && showFieldWarn('repo') && <p className="field-hint field-hint-warn">{tp.repoWarn}</p>}
      </div>
    </div>
  )
}
