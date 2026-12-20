import { useState } from 'react'
import type { ProjectConfigState } from '../../utils/project'

export function useFormInteraction() {
  // 红字提示时机（仅呈现层，不改校验与保存逻辑）：未交互过的字段不显示红字，字段失焦后为空才显示该字段红字。
  const [touchedKeys, setTouchedKeys] = useState<Partial<Record<keyof ProjectConfigState, boolean>>>({})
  const [hasInteracted, setHasInteracted] = useState(false)
  const [saveAttempted, setSaveAttempted] = useState(false)

  function markTouched(key: keyof ProjectConfigState) {
    setTouchedKeys((prev) => (prev[key] ? prev : { ...prev, [key]: true }))
    setHasInteracted(true)
  }

  function noteInteraction() {
    setHasInteracted(true)
  }

  function showFieldWarn(key: keyof ProjectConfigState) {
    return Boolean(touchedKeys[key] || saveAttempted)
  }

  return { markTouched, noteInteraction, showFieldWarn, hasInteracted, saveAttempted, setSaveAttempted }
}

export type FormInteraction = ReturnType<typeof useFormInteraction>
