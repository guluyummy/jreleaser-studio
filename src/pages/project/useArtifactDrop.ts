import { useEffect, useRef, useState } from 'react'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { useShared } from '../../context/ProjectContext'
import { useI18n } from '../../i18n'
import { toPosix } from '../../utils/project'
import type { FormInteraction } from './useFormInteraction'

const ARTIFACT_SUFFIXES = ['.tar.gz', '.dmg', '.exe', '.zip', '.msi', '.pkg', '.tgz'] as const

/** 拖拽入选判断：产物扩展名（.tar.gz 双后缀特判，大小写不敏感）。 */
function isArtifactPath(path: string): boolean {
  const lower = toPosix(path).toLowerCase()
  return ARTIFACT_SUFFIXES.some((suffix) => lower.endsWith(suffix))
}

export function useArtifactDrop(view: 'form' | 'yaml', markTouched: FormInteraction['markTouched'], setNotice: (notice: string) => void) {
  const { t } = useI18n()
  const tp = t.project
  const { config, addArtifacts, busy: saving } = useShared()
  const [dragOver, setDragOver] = useState(false)
  const dragContextRef = useRef({ config, tp, addArtifacts, saving, view })
  dragContextRef.current = { config, tp, addArtifacts, saving, view }

  // Tauri 整窗拖放（getCurrentWebview().onDragDropEvent）：effect 只注册一次，
  // 卸载时 unlisten；处理函数从 ref 读最新目录/产物/词典，防 stale closure 与重复注册。
  // 局限：drop 落点是否精确落在产物区内无法凭整窗事件判定，以 enter 命中为准——
  // 拖到窗口任意位置松手也会加入产物，产物区高亮仅为反馈。
  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | undefined
    getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload
        const { config: { projectDir }, tp: texts, addArtifacts, saving, view } = dragContextRef.current
        if (cancelled || saving || view !== 'form') return
        if (payload.type === 'enter') {
          if (payload.paths.some(isArtifactPath)) setDragOver(true)
          return
        }
        if (payload.type === 'over') return
        if (payload.type === 'leave') {
          setDragOver(false)
          return
        }
        // drop（异步清洗含空格文件名后才合并进列表；用 ref 取最新值防连拖竞态）
        setDragOver(false)
        const accepted = payload.paths.filter(isArtifactPath)
        const ignored = payload.paths.length - accepted.length
        if (!projectDir) {
          setNotice(texts.dragNeedFolder)
          return
        }
        setNotice(ignored ? texts.dragIgnoredFiles(ignored) : '')
        if (!accepted.length) return
        markTouched('artifacts')
        void addArtifacts(accepted)
      })
      .then((u) => {
        if (cancelled) u()
        else unlisten = u
      })
      .catch(() => { /* 非桌面预览环境忽略拖拽监听 */ })
    return () => { cancelled = true; unlisten?.() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return dragOver
}
