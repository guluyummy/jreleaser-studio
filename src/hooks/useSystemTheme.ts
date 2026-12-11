import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

/**
 * 系统深色模式接口（前端侧）。
 *
 * 信号优先级（冲突时高优先级覆盖低优先级）：
 *   1. 后端命令 invoke('get_system_theme') 的返回值 —— 启动真值，
 *      来自 Tauri 原生 Window::theme()，与系统外观同源。
 *   2. 后端事件 listen('system-theme-changed') —— 系统外观变化
 *      时 Rust 侧 WindowEvent::ThemeChanged 转发，前端实时更新。
 *   3. window.matchMedia('(prefers-color-scheme: dark)') —— 桌面
 *      WebView 内的兜底信号，仅当 Tauri 命令/事件不可用（非桌面
 *      预览、事件漏报）时生效；一旦 1/2 给出值即不再靠它纠正。
 *
 * 返回值 'light' | 'dark'；App 层据此在 <html> 上设置
 * data-theme 并同步 style.colorScheme，CSS 变量随之切换。
 */
export type SystemTheme = 'light' | 'dark'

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

export function useSystemTheme(): SystemTheme {
  // 初始值：先用媒体查询兜底，避免桌面端首帧等 invoke 时界面先闪错主题。
  const [theme, setTheme] = useState<SystemTheme>(() => mediaTheme())
  // Tauri 信号（命令/事件）是否已给出过值；给过之后媒体查询兜底不再覆盖。
  const [tauriReady, setTauriReady] = useState(false)

  // 第一优先级：启动时 invoke 读取系统主题真值。
  useEffect(() => {
    let cancelled = false
    invoke<string>('get_system_theme')
      .then((value) => {
        const next = normalize(value)
        if (!cancelled && next) {
          setTheme(next)
          setTauriReady(true)
        }
      })
      .catch(() => {
        // 非桌面预览环境（纯浏览器 vite dev）无此命令，保持媒体查询兜底值。
      })
    return () => {
      cancelled = true
    }
  }, [])

  // 第二优先级：订阅后端转发事件，系统外观变化时实时更新。
  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | undefined
    listen<SystemTheme>(SYSTEM_THEME_CHANGED_EVENT, (event) => {
      const next = normalize(event.payload)
      if (next) {
        setTheme(next)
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

  // 第三优先级（兜底）：媒体查询变化。Tauri 信号已接管时不再覆盖——
  // 避免 WebView 媒体信号与原生窗口信号不一致时反复抖动；
  // 仅在还没拿到 Tauri 值时用它跟随系统（覆盖桌面预览场景）。
  useEffect(() => {
    if (tauriReady) return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (e: MediaQueryListEvent) => {
      setTheme(e.matches ? 'dark' : 'light')
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [tauriReady])

  // 每次主题变化同步到 <html>: data-theme + colorScheme。
  useEffect(() => {
    applySystemTheme(theme)
  }, [theme])

  return theme
}
