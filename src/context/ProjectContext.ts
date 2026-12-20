import { createContext, useContext } from 'react'
import { useI18n } from '../i18n'
import type { ProjectConfigState } from '../utils/project'
import type { ArtifactRecord } from '../utils/release'

export type SharedState = {
  config: ProjectConfigState
  setConfigField: (patch: Partial<ProjectConfigState>) => void
  configExists: boolean
  switchToProject: (dir: string) => void
  isDirty: boolean
  verifyDisk: () => Promise<void>
  saveConfig: (fromPipeline: boolean) => Promise<string | null>
  busy: boolean
  setBusy: (busy: boolean) => void
  records: ArtifactRecord[]
  addArtifacts: (files: string[]) => Promise<void>
  staging: boolean
  stagingFailed: boolean
  isPublic: boolean
  setPublic: (value: boolean) => void
  draft: string | null
  setDraft: (value: string | null) => void
}

export const SharedContext = createContext<SharedState | null>(null)

export function useShared(): SharedState {
  const ctx = useContext(SharedContext)
  const { t } = useI18n()
  if (!ctx) throw new Error(t.common.sharedStateMissing)
  return ctx
}
