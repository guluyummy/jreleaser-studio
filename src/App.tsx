import './sidebar.css'
import { useCallback, useState, useSyncExternalStore } from 'react'
import { History, KeyRound, Rocket, Settings, Settings2 } from 'lucide-react'
import { version as appVersion } from '../package.json'
import { SettingsProvider, useI18n } from './i18n'
import { studio } from './utils/studioState'
import { SharedContext } from './context/ProjectContext'
import { useProjectSession } from './hooks/useProjectSession'
import { ProjectSwitcher } from './components/ProjectSwitcher'
import { SettingsModal } from './components/SettingsModal'
import { GitHistory } from './components/GitHistory'
import { KeysPage } from './pages/KeysPage'
import { PipelinePage } from './pages/pipeline/PipelinePage'
import { ProjectPage } from './pages/project/ProjectPage'

function AppShell() {
  const { t } = useI18n()
  const [activeId, setActiveId] = useState<string>('project')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const closeSettings = useCallback(() => setSettingsOpen(false), [])
  const { shared, session, loading, switcher, onRolledBack, refreshAfterRollback } = useProjectSession()
  const { config, busy, staging, setBusy } = shared
  const { switcherNotice } = switcher
  const pages = [
    { id: 'project', label: t.nav.project, icon: Settings2, description: t.nav.projectDescription },
    { id: 'history', label: t.nav.history, icon: History, description: t.nav.historyDescription },
    { id: 'keys', label: t.nav.keys, icon: KeyRound, description: t.nav.keysDescription },
    { id: 'pipeline', label: t.nav.pipeline, icon: Rocket, description: t.nav.pipelineDescription },
  ] as const
  const page = pages.find((item) => item.id === activeId) ?? pages[0]

  const stateError = useSyncExternalStore(studio.subscribe, studio.failed)

  return (
    <SharedContext.Provider value={shared}>
      <div className="app-shell">
        <aside className="sidebar flex flex-col">
          <div className="drag-region" data-tauri-drag-region />
          <ProjectSwitcher {...switcher} />
          <div className="nav-caption">{t.nav.caption}</div>
          <nav aria-label={t.nav.caption} className="flex flex-col gap-1">
            {pages.map(({ id, label, icon: Icon }) => (
              <button key={id} type="button" disabled={busy} onClick={() => {
                if (id === 'project' || id === 'pipeline') refreshAfterRollback()
                setActiveId(id)
              }} aria-current={id === activeId ? 'page' : undefined} className="nav-item tone-focus" data-active={id === activeId}>
                <Icon size={18} strokeWidth={1.7} aria-hidden /><span>{label}</span>
              </button>
            ))}
          </nav>
          <div className="sidebar-foot mt-auto">
            <button type="button" className="nav-item sidebar-settings tone-focus" onClick={() => setSettingsOpen(true)}>
              <Settings size={18} strokeWidth={1.7} aria-hidden /><span>{t.nav.settings}</span>
            </button>
            <div className="sidebar-footer version">v{appVersion} · macOS/Windows</div>
          </div>
        </aside>
        <main className="workspace flex min-w-0 flex-col">
          <div className="workspace-scroll tone-scrollbar">
            <section inert={loading} key={`${page.id}-${session}`} className={page.id === 'pipeline' ? 'page-content release-page' : 'page-content'} aria-labelledby="page-title">
              {page.id !== 'project' && page.id !== 'pipeline' && <div className="page-heading">
                <h1 id="page-title">{page.label}</h1><p>{page.description}</p>
              </div>}
              {switcherNotice && <p role="status" className="field-hint">{switcherNotice}</p>}
              {stateError && <p role="alert" className="error-text">{t.nav.stateError}</p>}
              {loading && <p role="status">{t.project.readingConfig}</p>}
              {page.id === 'project' && <div inert={busy} className="contents"><ProjectPage /></div>}
              {page.id === 'history' && (
                <GitHistory projectDir={config.projectDir} busy={busy || staging} setBusy={setBusy}
                  onRolledBack={onRolledBack} />
              )}
              {page.id === 'keys' && <KeysPage />}
              {page.id === 'pipeline' && <PipelinePage />}
            </section>
          </div>
        </main>
      </div>
      <SettingsModal open={settingsOpen} onClose={closeSettings} />
    </SharedContext.Provider>
  )
}

export default function App() {
  return (
    <SettingsProvider>
      <AppShell />
    </SettingsProvider>
  )
}
