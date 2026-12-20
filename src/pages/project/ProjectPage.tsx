import { useState } from 'react'
import { useShared } from '../../context/ProjectContext'
import { useI18n } from '../../i18n'
import { editorView } from '../../utils/projectEditor'
import { ArtifactFields } from './ArtifactFields'
import { MetadataFields } from './MetadataFields'
import { ProjectFields, RepositoryFields } from './ProjectFields'
import { SaveActions } from './SaveActions'
import { useArtifactDrop } from './useArtifactDrop'
import { useFormInteraction } from './useFormInteraction'
import { YamlEditor } from './YamlEditor'

export function ProjectPage() {
  const { t } = useI18n()
  const tp = t.project
  const { staging, draft } = useShared()
  const [selectedView, setView] = useState<'form' | 'yaml'>(() => editorView('form', draft))
  const view = editorView(selectedView, draft)
  const [yamlError, setYamlError] = useState('')
  const [notice, setNotice] = useState('')
  const [metaNotice, setMetaNotice] = useState('')
  const interaction = useFormInteraction()
  const dragOver = useArtifactDrop(view, interaction.markTouched, setNotice)

  function switchToYaml() {
    setYamlError('')
    setView('yaml')
  }

  return (
    <>
      <div className="panel view-switch-bar">
        <div>
          <h3>{tp.title}</h3>
          <p className="panel-desc">{tp.description}</p>
        </div>
        <div className="segmented" role="tablist" aria-label={tp.viewLabel}>
          <button type="button" role="tab" aria-selected={view === 'form'} className={view === 'form' ? 'seg-btn seg-active' : 'seg-btn'} disabled={draft !== null} onClick={() => setView('form')}>
            {tp.formTab}
          </button>
          <button type="button" role="tab" aria-selected={view === 'yaml'} className={view === 'yaml' ? 'seg-btn seg-active' : 'seg-btn'} disabled={staging} onClick={switchToYaml}>
            {tp.yamlTab}
          </button>
        </div>
      </div>

      {view === 'form' ? (
        <div className="panel">
          <ProjectFields interaction={interaction} setNotice={setNotice} />
          <MetadataFields interaction={interaction} metaNotice={metaNotice} setMetaNotice={setMetaNotice} />
          <RepositoryFields interaction={interaction} />
          <ArtifactFields interaction={interaction} setNotice={setNotice} dragOver={dragOver} />
          <SaveActions interaction={interaction} setNotice={setNotice} notice={notice} switchToYaml={switchToYaml} />
        </div>
      ) : (
        <YamlEditor setNotice={setNotice} yamlError={yamlError} setYamlError={setYamlError} setView={setView} />
      )}
    </>
  )
}
