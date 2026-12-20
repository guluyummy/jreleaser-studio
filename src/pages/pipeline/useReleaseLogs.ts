import { useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'

export type LogEvent = {
  stream: string
  line: string
  stage: string | null
  timestamp: number
}

export function useReleaseLogs() {
  const [logs, setLogs] = useState<LogEvent[]>([])
  const [logOpen, setLogOpen] = useState(false)
  const [dismissedDiagIds, setDismissedDiagIds] = useState<Set<string>>(new Set())
  const logBoxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | undefined
    let pending: LogEvent[] = []
    let rafId: number | null = null
    const flush = () => {
      rafId = null
      if (cancelled || !pending.length) return
      const batch = pending
      pending = []
      setLogs((prev) => {
        const combined = prev.length + batch.length <= 500
          ? [...prev, ...batch]
          : [...prev, ...batch].slice(-500)
        return combined
      })
    }
    listen<LogEvent>('jreleaser-log', (event) => {
      if (cancelled) return
      pending.push(event.payload)
      if (rafId === null) {
        rafId = window.requestAnimationFrame(flush)
      }
    }).then((u) => {
      if (cancelled) u()
      else unlisten = u
    }).catch(() => { /* 非桌面预览环境忽略事件监听 */ })
    return () => {
      cancelled = true
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    const el = logBoxRef.current
    if (el && logOpen) el.scrollTop = el.scrollHeight
  }, [logs, logOpen])

  function resetLogs() {
    setLogs([])
    setDismissedDiagIds(new Set())
    setLogOpen(true)
  }

  function appendSystemLog(line: string) {
    setLogs((prev) => [
      ...prev.slice(-499),
      { stream: 'system', line, stage: null, timestamp: Date.now() },
    ])
  }

  return {
    logs, resetLogs, appendSystemLog,
    panel: { logOpen, setLogOpen, logBoxRef, dismissedDiagIds, setDismissedDiagIds },
  }
}
