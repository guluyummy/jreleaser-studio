import { memo, useEffect } from 'react'
import { X } from 'lucide-react'
import { useI18n, type LocalePreference } from '../i18n'
import type { AppearancePreference } from '../hooks/useSystemTheme'

/**
 * 极简设置弹窗（Notion 风）：遮罩点击 / Esc / 关闭按钮三种关闭路径。
 * 控件：语言 select（三态）、外观 select（三态）；
 * 切换即时生效并写入应用配置文件，无需重启。
 */
export const SettingsModal = memo(function SettingsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t, localePreference, setLocalePreference, appearancePreference, setAppearancePreference } = useI18n()

  useEffect(() => {
    if (!open) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  return (
    <div
      className="settings-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="settings-modal" role="dialog" aria-modal="true" aria-label={t.settings.title}>
        <div className="settings-head">
          <h2 className="settings-title">{t.settings.title}</h2>
          <button type="button" className="settings-close tone-focus" aria-label={t.settings.close} onClick={onClose}>
            <X size={15} strokeWidth={1.8} />
          </button>
        </div>

        <div className="settings-row">
          <div className="settings-copy">
            <span className="settings-label" id="settings-language-label">
              {t.settings.languageLabel}
            </span>
            <span className="settings-desc">{t.settings.languageDescription}</span>
          </div>
          <select
            className="settings-select tone-focus"
            aria-labelledby="settings-language-label"
            value={localePreference}
            onChange={(e) => setLocalePreference(e.target.value as LocalePreference)}
          >
            <option value="system">{t.settings.languageSystem}</option>
            <option value="zh">{t.settings.languageZh}</option>
            <option value="en">{t.settings.languageEn}</option>
          </select>
        </div>

        <div className="settings-row">
          <div className="settings-copy">
            <span className="settings-label" id="settings-appearance-label">
              {t.settings.appearanceLabel}
            </span>
            <span className="settings-desc">{t.settings.appearanceDescription}</span>
          </div>
          <select
            className="settings-select tone-focus"
            aria-labelledby="settings-appearance-label"
            value={appearancePreference}
            onChange={(e) => setAppearancePreference(e.target.value as AppearancePreference)}
          >
            <option value="system">{t.settings.appearanceSystem}</option>
            <option value="light">{t.settings.appearanceLight}</option>
            <option value="dark">{t.settings.appearanceDark}</option>
          </select>
        </div>

        <p className="settings-foot">{t.settings.footerHint}</p>
      </div>
    </div>
  )
})
