import { useMemo } from 'react'
import { errMsg } from '../../utils/appHelpers'
import { dumpYaml, parseDraft } from '../../utils/projectEditor'
import { useShared } from '../../context/ProjectContext'
import { useI18n } from '../../i18n'

type Props = {
  setNotice: (notice: string) => void
  yamlError: string
  setYamlError: (error: string) => void
  setView: (view: 'form' | 'yaml') => void
}

export function YamlEditor({ setNotice, yamlError, setYamlError, setView }: Props) {
  const { t } = useI18n()
  const tp = t.project
  const { config, setConfigField, draft, setDraft } = useShared()
  const generatedYaml = useMemo(() => {
    try {
      return dumpYaml(config)
    } catch {
      return ''
    }
  }, [config])
  const yamlDraft = draft ?? generatedYaml

  function applyYaml() {
    try {
      const patch = parseDraft(yamlDraft, config.projectDir)
      if (!patch) {
        setYamlError(tp.yamlNotConfigError)
        return
      }
      setConfigField(patch)
      setYamlError('')
      setDraft(null)
      setNotice(tp.yamlAppliedNotice)
      setView('form')
    } catch (e) {
      setYamlError(tp.yamlParseFailedError(errMsg(e)))
    }
  }

  return (
    <div className="panel">
      <h3>{tp.yamlTitle}</h3>
      <p className="panel-desc">{tp.yamlDescription}</p>
      <textarea
        className="yaml-editor tone-focus"
        value={yamlDraft}
        onChange={(e) => setDraft(e.target.value === generatedYaml ? null : e.target.value)}
        aria-label={tp.yamlAriaLabel}
        spellCheck={false}
      />
      {draft !== null && <p className="field-hint field-hint-warn">{tp.resolveDraft}</p>}
      {yamlError && <p className="error-text" role="alert">{yamlError}</p>}
      <div className="form-actions save-row">
        <button type="button" className="btn btn-primary tone-focus" onClick={applyYaml}>{tp.yamlApply}</button>
        <button type="button" className="btn btn-ghost tone-focus" onClick={() => { setDraft(null); setYamlError('') }}>{draft === null ? tp.yamlRegenerate : tp.discardDraft}</button>
        <button type="button" className="btn btn-ghost tone-focus" disabled={draft !== null} onClick={() => setView('form')}>{tp.yamlBack}</button>
      </div>
      <p className="hint">{tp.yamlLiveHint}</p>
      <pre className="version-box yaml-preview" aria-label={tp.yamlLiveHint}>{generatedYaml || tp.yamlEmptyPreview}</pre>
    </div>
  )
}
