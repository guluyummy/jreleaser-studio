import { useMemo } from 'react'
import { AlertTriangle, ChevronDown, ChevronRight, X } from 'lucide-react'
import { useI18n } from '../../i18n'
import { translateErrors, type ErrorDiagnostic } from '../../utils/errorTranslator'
import type { LogEvent, useReleaseLogs } from './useReleaseLogs'

type Props = ReturnType<typeof useReleaseLogs>['panel'] & { logs: LogEvent[] }

export function ReleaseLogs({ logs, logOpen, setLogOpen, logBoxRef, dismissedDiagIds, setDismissedDiagIds }: Props) {
  const { t, locale } = useI18n()
  const tpl = t.pipeline
  const diagnostics: ErrorDiagnostic[] = useMemo(() => {
    const all = translateErrors(logs.map((l) => l.line), 10, locale)
    return all.filter((d) => !dismissedDiagIds.has(d.id)).slice(-3)
  }, [logs, dismissedDiagIds, locale])

  return (
    <>
      {diagnostics.length > 0 && (
        <div className="diag-list" aria-label={tpl.diagnosticsLabel}>
          {diagnostics.map((d) => (
            <div key={d.id} className="diag-card" role="alert">
              <div className="diag-head">
                <AlertTriangle size={15} strokeWidth={1.8} />
                <strong>{d.title}</strong>
                <button
                  type="button"
                  className="diag-close tone-focus"
                  aria-label={tpl.diagnosticCloseLabel(d.title)}
                  onClick={() => setDismissedDiagIds((prev) => new Set(prev).add(d.id))}
                >
                  <X size={13} />
                </button>
              </div>
              <p className="diag-detail">{d.detail}</p>
              <p className="diag-action">{tpl.diagnosticActionPrefix}{d.action}</p>
            </div>
          ))}
        </div>
      )}

      <div className="panel">
        <div className="log-head">
          <div>
            <h3>{tpl.logsTitle}</h3>
            <p className="panel-desc">{tpl.logsDescription}</p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm tone-focus" onClick={() => setLogOpen((v) => !v)} aria-expanded={logOpen}>
            {logOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />} {logOpen ? tpl.logsCollapse : tpl.logsExpand}
          </button>
        </div>
        {logOpen && (
          <div className="log-box tone-scrollbar" ref={logBoxRef} aria-label={tpl.logsAriaLabel}>
            {logs.length === 0 ? (
              <p className="log-empty">{tpl.logsEmpty}</p>
            ) : (
              logs.map((entry, i) => (
                <div className="log-line" data-stream={entry.stream} key={`${entry.timestamp}-${i}`}>
                  {entry.stage && <span className="stage-chip">{entry.stage}</span>}
                  <span className="log-stream">[{entry.stream}]</span> {entry.line}
                </div>
              ))
            )}
          </div>
        )}
        {!logOpen && <p className="hint">{tpl.logsCollapsedHint(logs.length)}</p>}
      </div>
    </>
  )
}
