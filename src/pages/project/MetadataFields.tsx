import type { ProjectConfigState } from '../../utils/project'
import { useShared } from '../../context/ProjectContext'
import { useI18n } from '../../i18n'
import type { FormInteraction } from './useFormInteraction'

/** 引擎校验必填、但表单里可选填的项目元数据键（留空时预演会被引擎拦，保存不拦）。 */
const ENGINE_REQUIRED_META: { key: keyof ProjectConfigState; label: string }[] = [
  { key: 'javaGroupId', label: 'Java groupId' },
  { key: 'copyright', label: 'copyright' },
  { key: 'authors', label: 'authors' },
  { key: 'license', label: 'license' },
  { key: 'homepage', label: 'links.homepage' },
  { key: 'documentation', label: 'links.documentation' },
]

type Props = {
  interaction: FormInteraction
  metaNotice: string
  setMetaNotice: (notice: string) => void
}

export function MetadataFields({ interaction, metaNotice, setMetaNotice }: Props) {
  const { t } = useI18n()
  const tp = t.project
  const { config, setConfigField } = useShared()
  const { markTouched, noteInteraction, hasInteracted } = interaction

  const META_FIELD_LABELS: Partial<Record<keyof ProjectConfigState, string>> = {
    javaGroupId: tp.metaLabels.javaGroupId,
    copyright: tp.metaLabels.copyright,
    authors: tp.metaLabels.authors,
    license: tp.metaLabels.license,
    homepage: tp.metaLabels.homepage,
    documentation: tp.metaLabels.documentation,
  }
  const missingMeta = ENGINE_REQUIRED_META.filter(({ key }) => !String(config[key]).trim()).map((m) => META_FIELD_LABELS[m.key] ?? m.label)

  function fillDefaultMeta() {
    const year = new Date().getFullYear()
    const displayName = config.name.trim() || tp.defaultName
    const patch: Partial<ProjectConfigState> = {}
    if (!config.license.trim()) patch.license = 'MIT'
    if (!config.copyright.trim()) patch.copyright = `Copyright ${year} ${displayName}`
    if (!config.authors.trim()) patch.authors = tp.defaultName
    const filledKeys = Object.keys(patch) as (keyof ProjectConfigState)[]
    if (filledKeys.length) {
      setConfigField(patch)
      for (const key of filledKeys) markTouched(key)
      setMetaNotice(tp.metaFilledNotice)
    } else {
      noteInteraction()
      setMetaNotice(tp.metaAlreadyFilledNotice)
    }
  }

  return (
    <div className="field meta-block">
      <div className="meta-head-row">
        <p className="field-hint">{tp.metaHint}</p>
        <button type="button" className="btn btn-ghost btn-sm meta-fill-btn tone-focus" onClick={fillDefaultMeta} title={tp.metaFillTitle}>
          {tp.metaFill}
        </button>
      </div>
      <div className="form-grid meta-grid">
        <div className="field">
          <label htmlFor="meta-group">{tp.metaLabels.javaGroupId}</label>
          <input id="meta-group" className="token-input tone-focus" placeholder={tp.metaPlaceholders.javaGroupId} value={config.javaGroupId} onBlur={() => markTouched('javaGroupId')} onChange={(e) => { noteInteraction(); setConfigField({ javaGroupId: e.target.value }) }} />
        </div>
        <div className="field">
          <label htmlFor="meta-copyright">{tp.metaLabels.copyright}</label>
          <input id="meta-copyright" className="token-input tone-focus" placeholder={tp.metaPlaceholders.copyright} value={config.copyright} onBlur={() => markTouched('copyright')} onChange={(e) => { noteInteraction(); setMetaNotice(''); setConfigField({ copyright: e.target.value }) }} />
        </div>
        <div className="field">
          <label htmlFor="meta-authors">{tp.metaAuthorsLabel}</label>
          <input id="meta-authors" className="token-input tone-focus" placeholder={tp.metaPlaceholders.authors} value={config.authors} onBlur={() => markTouched('authors')} onChange={(e) => { noteInteraction(); setMetaNotice(''); setConfigField({ authors: e.target.value }) }} />
        </div>
        <div className="field">
          <label htmlFor="meta-license">{tp.metaLabels.license}</label>
          <input id="meta-license" className="token-input tone-focus" placeholder={tp.metaPlaceholders.license} value={config.license} onBlur={() => markTouched('license')} onChange={(e) => { noteInteraction(); setMetaNotice(''); setConfigField({ license: e.target.value }) }} />
        </div>
        <div className="field">
          <label htmlFor="meta-homepage">{tp.metaLabels.homepage}</label>
          <input id="meta-homepage" className="token-input tone-focus" placeholder={tp.metaPlaceholders.homepage} value={config.homepage} onBlur={() => markTouched('homepage')} onChange={(e) => { noteInteraction(); setConfigField({ homepage: e.target.value }) }} />
        </div>
        <div className="field">
          <label htmlFor="meta-docs">{tp.metaLabels.documentation}</label>
          <input id="meta-docs" className="token-input tone-focus" placeholder={tp.metaPlaceholders.documentation} value={config.documentation} onBlur={() => markTouched('documentation')} onChange={(e) => { noteInteraction(); setConfigField({ documentation: e.target.value }) }} />
        </div>
      </div>
      {metaNotice && <p className="field-hint">{metaNotice}</p>}
      {missingMeta.length > 0 ? (
        hasInteracted ? (
          <p className="field-hint field-hint-warn">{tp.metaMissingWarn(missingMeta.join(tp.metaMissingJoin))}</p>
        ) : null
      ) : (
        <p className="field-hint">{tp.metaComplete}</p>
      )}
    </div>
  )
}
