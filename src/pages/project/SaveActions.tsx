import { Save } from 'lucide-react'
import { errMsg, validateConfig } from '../../utils/appHelpers'
import { toPosix } from '../../utils/project'
import { useShared } from '../../context/ProjectContext'
import { useI18n } from '../../i18n'
import type { FormInteraction } from './useFormInteraction'

type Props = {
  interaction: FormInteraction
  setNotice: (notice: string) => void
  notice: string
  switchToYaml: () => void
}

export function SaveActions({ interaction, setNotice, notice, switchToYaml }: Props) {
  const { t } = useI18n()
  const tp = t.project
  const { config, isDirty, saveConfig, busy: saving, setBusy, staging, draft } = useShared()
  const { hasInteracted, saveAttempted, setSaveAttempted } = interaction
  const validation = validateConfig(config, tp)
  const showValidationSummary = hasInteracted || saveAttempted
  const canSave = validation.length === 0 && !saving && !staging && isDirty && draft === null

  async function onSave() {
    if (validation.length) {
      setNotice(tp.cannotSave(validation.join(tp.joinValidation)))
      return
    }
    setBusy(true)
    setNotice('')
    try {
      setNotice((await saveConfig(false)) ?? tp.overwriteCancelledNotice)
    } catch (e) {
      setNotice(tp.saveFailedNotice(errMsg(e)))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {showValidationSummary && validation.length > 0 && (
        <p className="error-text" role="alert">{tp.validationSummary(validation.join(tp.joinValidation))}</p>
      )}

      <div className="form-actions save-row" onMouseDown={() => setSaveAttempted(true)}>
        <button type="button" className="btn btn-primary tone-focus" disabled={!canSave} onClick={() => void onSave()}>
          <Save size={15} aria-hidden />{saving ? tp.saving : tp.save}
        </button>
        <button type="button" className="btn btn-ghost tone-focus" disabled={staging} onClick={switchToYaml}>{tp.viewYaml}</button>
        <span className="field-hint">{tp.targetFile(config.projectDir ? `${toPosix(config.projectDir).replace(/\/+$/, '')}/jreleaser.yml` : null)}</span>
      </div>
      {draft !== null && <p className="field-hint field-hint-warn">{tp.applyFirst}</p>}
      {notice && <p className="status-line" role="status" aria-live="polite">{notice}</p>}
    </>
  )
}
