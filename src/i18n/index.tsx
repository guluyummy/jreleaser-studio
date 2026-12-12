import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { zh, type Dictionary } from './zh'
import { en } from './en'
import { useAppearance, type AppearancePreference } from '../hooks/useSystemTheme'

export type { Dictionary } from './zh'
export type Locale = 'zh' | 'en'
/** 语言偏好三态：跟随系统 / 简体中文 / English，持久化的是该选择本身。 */
export type LocalePreference = 'system' | Locale

import { studio } from '../utils/studioState'

const DICTS: Record<Locale, Dictionary> = { zh, en }

export function systemLocale(): Locale {
  return typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

export type SettingsContextValue = {
  /** 当前生效语言（已解析 system）。 */
  locale: Locale
  /** 用户保存的三态选择（含 system）。 */
  localePreference: LocalePreference
  setLocalePreference: (value: LocalePreference) => void
  t: Dictionary
  /** 外观偏好三态（system / light / dark），手动值优先于系统信号。 */
  appearancePreference: AppearancePreference
  setAppearancePreference: (value: AppearancePreference) => void
}

const SettingsContext = createContext<SettingsContextValue | null>(null)

export function useI18n(): SettingsContextValue {
  const ctx = useContext(SettingsContext)
  if (!ctx) throw new Error('i18n 上下文缺失：请在 SettingsProvider 内使用 useI18n')
  return ctx
}

/**
 * 语言 + 外观统一设置层。语言偏好与外观偏好均以三态持久化到 studio-state.json，
 * 切换即时生效；外观解析（手动覆盖 > 系统信号）由 useAppearance 负责，
 * 本组件仅持有偏好状态并下发 data-theme。
 */
export function SettingsProvider({ children }: { children: ReactNode }) {
  const [localePreference, setLocalePreferenceState] = useState<LocalePreference>(() => studio.snapshot().language)
  const [appearancePreference, setAppearancePreferenceState] = useState<AppearancePreference>(() =>
    studio.snapshot().theme,
  )

  const locale: Locale = localePreference === 'system' ? systemLocale() : localePreference
  const { resolvedTheme } = useAppearance(appearancePreference)

  const setLocalePreference = useCallback((value: LocalePreference) => {
    setLocalePreferenceState(value)
    studio.update({ language: value })
  }, [])

  const setAppearancePreference = useCallback((value: AppearancePreference) => {
    setAppearancePreferenceState(value)
    studio.update({ theme: value })
  }, [])

  // html lang 同步生效语言，便于系统/阅览器正确处理；不改变 data-theme。
  useEffect(() => {
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en'
  }, [locale])

  const value = useMemo<SettingsContextValue>(
    () => ({
      locale,
      localePreference,
      setLocalePreference,
      t: DICTS[locale],
      appearancePreference,
      setAppearancePreference,
    }),
    [locale, localePreference, setLocalePreference, appearancePreference, setAppearancePreference],
  )

  // resolvedTheme 仅用于确保外观 effect 已运行；data-theme 写入在 useAppearance 内完成。
  void resolvedTheme

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>
}
