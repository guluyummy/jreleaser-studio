import './project.css'
import { ChevronRight, CodeXml, SlidersHorizontal } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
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
  const { staging, draft, config, stagingFailed } = useShared()
  const artifacts = useRef<HTMLDetailsElement>(null)
  const fileCount = config.artifacts.length
  const [selectedView, setView] = useState<'form' | 'yaml'>(() => editorView('form', draft))
  const view = editorView(selectedView, draft)
  const [yamlError, setYamlError] = useState('')
  const [notice, setNotice] = useState('')
  const [metaNotice, setMetaNotice] = useState('')
  const interaction = useFormInteraction()
  const dragOver = useArtifactDrop(view, interaction.markTouched, setNotice)

  useLayoutEffect(() => {
    if (artifacts.current && (fileCount || dragOver || staging || stagingFailed)) {
      artifacts.current.open = true
    }
  }, [view, fileCount, dragOver, staging, stagingFailed])

  function switchToYaml() {
    setYamlError('')
    setView('yaml')
  }

  return (
    <>
      <header className="view-switch-bar project-header">
        <div>
          <h1 id="page-title">{t.nav.project}</h1>
          <p className="panel-desc tone-wrap-phrase">{t.nav.projectDescription}</p>
        </div>
        <div className="segmented" role="tablist" aria-label={tp.viewLabel}>
          <button type="button" role="tab" aria-selected={view === 'form'} className={view === 'form' ? 'seg-btn seg-active tone-focus' : 'seg-btn tone-focus'} disabled={draft !== null} onClick={() => setView('form')}>
            <SlidersHorizontal size={15} aria-hidden />{tp.formTab}
          </button>
          <button type="button" role="tab" aria-selected={view === 'yaml'} className={view === 'yaml' ? 'seg-btn seg-active tone-focus' : 'seg-btn tone-focus'} disabled={staging} onClick={switchToYaml}>
            <CodeXml size={16} aria-hidden />{tp.yamlTab}
          </button>
        </div>
      </header>

      {view === 'form' ? (
        <div className="project-form">
          <ProjectFields interaction={interaction} setNotice={setNotice} />
          <RepositoryFields interaction={interaction} />
          <details className="project-meta">
            <summary className="tone-focus"><ChevronRight size={16} aria-hidden />{tp.metaTitle}</summary>
            <MetadataFields interaction={interaction} metaNotice={metaNotice} setMetaNotice={setMetaNotice} />
          </details>
          <details ref={artifacts} className="project-meta project-artifacts">
            <summary className="tone-focus">
              <ChevronRight size={16} aria-hidden />{tp.artifactsLabel}
              {fileCount > 0 && <span className="artifact-count tone-tabular">{fileCount}</span>}
              {stagingFailed && <span className="field-hint-warn">{tp.stageBlocked}</span>}
            </summary>
            <ArtifactFields interaction={interaction} setNotice={setNotice} dragOver={dragOver} />
          </details>
          <SaveActions interaction={interaction} setNotice={setNotice} notice={notice} switchToYaml={switchToYaml} />
        </div>
      ) : (
        <YamlEditor setNotice={setNotice} yamlError={yamlError} setYamlError={setYamlError} setView={setView} />
      )}
    </>
  )
}
