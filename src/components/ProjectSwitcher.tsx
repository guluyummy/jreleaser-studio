import { useEffect, useRef, useState } from 'react'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { Box, Check, ChevronsUpDown, Plus, X } from 'lucide-react'
import { useShared } from '../context/ProjectContext'
import { useI18n } from '../i18n'
import { baseName, errMsg } from '../utils/appHelpers'
import type { RecentProject } from '../utils/studioState'

type Props = {
  recentProjects: RecentProject[]
  switcherNotice: string
  setSwitcherNotice: (notice: string) => void
  onRemoveRecentProject: (dir: string) => void
}

export function ProjectSwitcher({ recentProjects, switcherNotice, setSwitcherNotice, onRemoveRecentProject }: Props) {
  const { t } = useI18n()
  const { config, busy, staging, switchToProject } = useShared()
  const switcherRef = useRef<HTMLDivElement>(null)
  const [switcherOpen, setSwitcherOpen] = useState(false)

  // 切换器菜单：点击外部关闭、Esc 关闭（菜单本身也要能键盘回归触发按钮）。
  useEffect(() => {
    if (!switcherOpen) return
    function onPointerDown(event: PointerEvent) {
      const root = switcherRef.current
      if (root && event.target instanceof Node && !root.contains(event.target)) {
        setSwitcherOpen(false)
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setSwitcherOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [switcherOpen])

  /** 切换器：添加本地项目（选目录后扫描回填）。扫描失败不阻断选目录流程。 */
  async function onAddProjectFromSwitcher() {
    try {
      const selected = await openDialog({ directory: true, multiple: false, title: t.project.folderLabel })
      if (typeof selected !== 'string' || !selected) return
      void switchToProject(selected)
    } catch (e) {
      setSwitcherNotice(t.project.chooseFolderFailedNotice(errMsg(e)))
    }
  }

  return (
    <div className="brand-wrap" ref={switcherRef}>
      <button
        type="button"
        className="brand brand-switcher tone-focus"
        disabled={busy || staging}
        aria-haspopup="menu"
        aria-expanded={switcherOpen}
        aria-label={t.nav.switchProject}
        title={t.nav.switchProject}
        onClick={() => setSwitcherOpen((v) => !v)}
      >
        <span className="brand-icon"><Box size={21} strokeWidth={1.6} /></span>
        <span className="brand-text">
          <span className="brand-name">{config.projectDir ? (recentProjects.find((item) => item.projectDir === config.projectDir)?.name || baseName(config.projectDir)) : 'JReleaser'}</span>
          <span className="brand-subtitle">{config.projectDir ? t.nav.currentProject : 'Studio'}</span>
        </span>
        <ChevronsUpDown size={14} strokeWidth={1.7} className="brand-chevron" />
      </button>
      {switcherOpen && (
        <div className="switcher-menu" role="menu" aria-label={t.nav.switchProject}>
          {recentProjects.length === 0 ? (
            <p className="switcher-empty">{t.nav.noRecentProjects}</p>
          ) : (
            <ul className="switcher-list">
              {recentProjects.map((item) => {
                const isCurrent = item.projectDir === config.projectDir
                return (
                  <li key={item.projectDir} className={isCurrent ? 'switcher-item switcher-item-active' : 'switcher-item'}>
                    <button
                      type="button"
                      className="switcher-item-main tone-focus"
                      role="menuitem"
                      aria-current={isCurrent ? 'true' : undefined}
                      onClick={() => { setSwitcherOpen(false); switchToProject(item.projectDir) }}
                    >
                      <span className="switcher-item-check">{isCurrent ? <Check size={14} strokeWidth={1.8} /> : null}</span>
                      <span className="switcher-item-meta">
                        <span className="switcher-item-name">{item.name || baseName(item.projectDir)}</span>
                        <span className="switcher-item-dir">{item.projectDir}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="switcher-remove tone-focus"
                      aria-label={t.nav.removeProject(item.name || baseName(item.projectDir))}
                      title={t.nav.removeProject(item.name || baseName(item.projectDir))}
                      onClick={() => onRemoveRecentProject(item.projectDir)}
                    >
                      <X size={13} strokeWidth={1.8} />
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          <button
            type="button"
            className="switcher-add tone-focus"
            role="menuitem"
            onClick={() => { setSwitcherOpen(false); void onAddProjectFromSwitcher() }}
          >
            <Plus size={14} strokeWidth={1.7} /> {t.nav.addProject}
          </button>
          {switcherNotice && <p className="switcher-notice" role="status" aria-live="polite">{switcherNotice}</p>}
        </div>
      )}
    </div>
  )
}
