import type { Dictionary } from '../i18n'
import { toPosix, type ProjectConfigState } from './project'

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export function baseName(path: string): string {
  const parts = toPosix(path).split('/').filter(Boolean)
  return parts.length ? parts[parts.length - 1] : path
}

export function validateConfig(config: ProjectConfigState, tp: Dictionary['project']) {
  const validation: string[] = []
  if (!config.projectDir.trim()) validation.push(tp.validation.projectDir)
  if (!config.name.trim()) validation.push(tp.validation.name)
  if (!config.version.trim()) validation.push(tp.validation.version)
  if (!config.owner.trim()) validation.push(tp.validation.owner)
  if (!config.repo.trim()) validation.push(tp.validation.repo)
  return validation
}
