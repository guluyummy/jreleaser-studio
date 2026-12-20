import type { Dictionary } from '../../i18n'
import type { CheckRepoResult } from '../../utils/release'

/** ensure 结果 status → 本地化文案（与 check 同风格的枚举映射）。 */
export function ensureStatusText(result: { status: string; httpCode?: number | null }, env: Dictionary['pipeline']['env']): string {
  switch (result.status) {
    case 'ok':
      return env.statusOk
    case 'no_token':
      return env.statusNoToken
    case 'invalid':
      return env.statusInvalid
    case 'forbidden':
      return env.statusForbidden
    case 'rate_limited':
      return env.statusRateLimited
    case 'network':
      return env.statusNetwork
    case 'http':
      return env.statusHttp(String(result.httpCode ?? ''))
    case 'origin_mismatch':
      return env.originMismatch
    case 'branch_missing':
      return env.branchMissing
    case 'git_failed':
      return env.statusGitFailed
    default:
      return env.statusGeneric
  }
}

/** 环境缺失项标签（按固定顺序）；远端未知时也据此决定「一键准备」是否可点。 */
export function repoMissingItems(state: CheckRepoResult | null, env: Dictionary['pipeline']['env']): string[] {
  if (!state) return []
  const missing: string[] = []
  if (!state.hasGit) missing.push(env.missingGit)
  if (!state.hasOrigin) missing.push(env.missingOrigin)
  if (state.repoExists === false) missing.push(env.missingRepo)
  if (state.empty === true) missing.push(env.emptyRepo)
  return missing
}
