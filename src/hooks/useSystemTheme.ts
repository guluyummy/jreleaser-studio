import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

/**
 * 系统深色模式接口（前端侧）+ 外观偏好解析。
 *
 * 系统信号优先级（跟随系统时 assumed）：
 *   1. 后端命令 invoke('get_system_theme') 的返回值 —— 启动真值，
 *      来自 Tauri 原生 Window::theme()，与系统外观同源。
 *   2. 后端事件 listen('system-theme-changed') —— 系统外观变化
 *      时 Rust 侧 WindowEvent::ThemeChanged 转发。
 *   3. window.matchMedia('(prefers-color-scheme: dark)') —— 桌面
 *      WebView 内的兜底信号；Tauri 信号已给出值后不再靠它纠正。
 *
 * 外观偏好（设置弹窗）：AppearancePreference = system | light | dark。
 * 解析优先级：手动 light/dark 覆盖 > 跟随系统（上面三路系统信号）。
 * 手动选择期间系统事件只更新内部真值缓存，切回 system 时立即按
 * 当前系统真值刷新 data-theme。后端 theme 接口契约不变。
 */
export type SystemTheme = 'light' | 'dark'
export type AppearancePreference = 'system' | SystemTheme

export const SYSTEM_THEME_CHANGED_EVENT = 'system-theme-changed'

function normalize(value: unknown): SystemTheme | null {
  if (value === 'dark') return 'dark'
  if (value === 'light') return 'light'
  return null
}

function mediaTheme(): SystemTheme {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/** 将主题真正写入文档：<html data-theme> + color-scheme 供原生控件跟随。 */
export function applySystemTheme(theme: SystemTheme): void {
  document.documentElement.dataset.theme = theme
  document.documentElement.style.colorScheme = theme
}

/**
 * 订阅系统主题信号并解析偏好优先级，写入 <html data-theme>。
 * 返回当前生效主题。original useSystemTheme 保持兼容封装（system 偏好）。
 */
export function useAppearance(preference: AppearancePreference): { resolvedTheme: SystemTheme; systemTheme: SystemTheme } {
  const [systemTheme, setSystemTheme] = useState<SystemTheme>(() => mediaTheme())
  const [tauriReady, setTauriReady] = useState(false)
  const systemRef = useRef<SystemTheme>(systemTheme)
  systemRef.current = systemTheme

  // 第一优先级系统信号：启动时 invoke 读取系统主题真值。
  useEffect(() => {
    let cancelled = false
    invoke<string>('get_system_theme')
      .then((value) => {
        const next = normalize(value)
        if (!cancelled && next) {
          setSystemTheme(next)
          setTauriReady(true)
        }
      })
      .catch(() => {
        // 非桌面预览环境无此命令，保持媒体查询兜底值。
      })
    return () => {
      cancelled = true
    }
  }, [])

  // 第二优先级系统信号：后端转发事件，系统外观变化时实时更新真值缓存。
  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | undefined
    listen<SystemTheme>(SYSTEM_THEME_CHANGED_EVENT, (event) => {
      const next = normalize(event.payload)
      if (next) {
        setSystemTheme(next)
        setTauriReady(true)
      }
    })
      .then((fn) => {
        if (cancelled) fn()
        else unlisten = fn
      })
      .catch(() => {
        // 非桌面预览环境忽略事件监听
      })
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [])

  // 第三优先级兜底：媒体查询变化（Tauri 已接管时不再覆盖系统真值）。
  useEffect(() => {
    if (tauriReady) return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (e: MediaQueryListEvent) => {
      setSystemTheme(e.matches ? 'dark' : 'light')
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [tauriReady])

  const resolvedTheme: SystemTheme = preference === 'system' ? systemTheme : preference

  // 偏好解析写入文档：手动覆盖时忽略系统事件（只更新缓存，不改 data-theme 直到切回 system）。
  useEffect(() => {
    applySystemTheme(resolvedTheme)
  }, [resolvedTheme])

  return { resolvedTheme, systemTheme }
}

/** 兼容旧接口：等价于 useAppearance('system')，仅返回系统主题。 */
export function useSystemTheme(): SystemTheme {
  return useAppearance('system').resolvedTheme
}
