import { Check, Clock, Minus, Loader2, XCircle } from 'lucide-react'
import { useI18n } from '../i18n'

const icons = { waiting: Clock, running: Loader2, done: Check, failed: XCircle, skipped: Minus }
export type NodeState = keyof typeof icons

type Node = { id: string; label: string; state: NodeState; caption?: string }

export function PipelineTrack({ nodes }: { nodes: Node[] }) {
  const { t: { pipeline: p, cloudBuild } } = useI18n()
  const labels = { waiting: p.stateWaiting, running: p.stateRunning, done: p.stateDone, failed: p.stateFailed, skipped: cloudBuild.skipped }
  return <div className="pipeline-track" role="list" aria-label={p.stagesLabel}>
    {nodes.map(({ id, label, state, caption }, i) => {
      const Icon = icons[state]
      return <div key={id} role="listitem" className={`pipe-node pipe-${state}`}>
        <span className="pipe-icon" aria-hidden="true">
          <Icon size={15} strokeWidth={1.8} className={state === 'running' ? 'spin' : undefined} />
        </span>
        <span className="pipe-label">{label}</span>
        <span className="pipe-sub tone-mono tone-tabular">{id}</span>
        <span className={`pipe-state pipe-state-${state}`}>{caption ?? labels[state]}</span>
        {i < nodes.length - 1 && <span className="pipe-arrow" aria-hidden="true">→</span>}
      </div>
    })}
  </div>
}
