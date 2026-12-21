import { useMemo } from 'react'
import { PipelineTrack, type NodeState } from '../../components/PipelineTrack'
import { useI18n } from '../../i18n'
import type { LogEvent } from './useReleaseLogs'
import type { RunReleaseResult } from './useRelease'

const STAGE_IDS = ['checksum', 'sign', 'release', 'package', 'announce'] as const

type Props = { logs: LogEvent[]; running: boolean; outcome: RunReleaseResult | null }

export function ReleaseProgress({ logs, running, outcome }: Props) {
  const { t } = useI18n()
  const tpl = t.pipeline
  const nodeStates: NodeState[] = useMemo(() => {
    let lastIdx = -1
    const hitIdx = new Set<number>()
    for (const entry of logs) {
      if (!entry.stage) continue
      const idx = STAGE_IDS.findIndex((n) => n === entry.stage)
      if (idx >= 0) {
        hitIdx.add(idx)
        if (idx > lastIdx) lastIdx = idx
      }
    }
    if (lastIdx < 0) return STAGE_IDS.map(() => 'waiting' as NodeState)
    if (outcome?.success) {
      return STAGE_IDS.map((_, i) => (i <= lastIdx ? 'done' : 'waiting'))
    }
    if (outcome && !outcome.success) {
      return STAGE_IDS.map((_, i) => {
        if (i < lastIdx) return 'done' as NodeState
        if (i === lastIdx) return 'failed' as NodeState
        return 'waiting' as NodeState
      })
    }
    return STAGE_IDS.map((_, i) => {
      if (i === lastIdx) return 'running' as NodeState
      if (i < lastIdx && hitIdx.has(i)) return 'done' as NodeState
      return 'waiting' as NodeState
    })
  }, [logs, outcome])

  const overallText = running
    ? tpl.running
    : outcome
      ? outcome.cancelled
        ? tpl.overallCancelled
        : outcome.success
          ? tpl.overallSuccess
          : tpl.overallFailed(String(outcome.code ?? t.common.unknown))
      : logs.length
        ? tpl.overallWaitingLogs
        : tpl.overallIdle

  return (
    <>
      <PipelineTrack nodes={STAGE_IDS.map((id, i) => ({ id, label: tpl.nodes[i].label, state: nodeStates[i] }))} />
      <p className="status-line tone-tabular" role="status" aria-live="polite">
        <span className={outcome?.success ? 'status-dot status-dot-ok' : outcome && !outcome.success ? 'status-dot status-dot-fail' : 'status-dot'} />
        {tpl.overallStatus}{overallText}{running ? tpl.runningButtonsNote : ''}
      </p>
    </>
  )
}
