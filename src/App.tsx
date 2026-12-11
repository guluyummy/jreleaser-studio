import { useState } from 'react'
import { ArrowUpRight, Box, ChevronRight, Folder, GitBranch, KeyRound, Layers3, LockKeyhole, Rocket, Settings2, Terminal } from 'lucide-react'

const pages = [
  { id: 'project', label: '项目配置', icon: Settings2, title: '为下一次发布做好准备', description: '从产物目录开始，逐步组织你的发布配置。', emptyTitle: '项目配置待接入', emptyDescription: '后续可选择或拖入产物目录，通过表单生成标准 jreleaser.yml。', details: [{ icon: Folder, title: '产物目录', text: '选择或拖入本地构建产物' }, { icon: GitBranch, title: '发布配置', text: '生成标准 jreleaser.yml' }] },
  { id: 'keys', label: '密钥管理', icon: KeyRound, title: '让凭据留在系统钥匙串', description: '集中管理发布所需的 GitHub 访问凭据。', emptyTitle: '系统密钥管理待接入', emptyDescription: '后续通过系统钥匙串或凭据管理器保存 GitHub Token，并在发布时读取。', details: [{ icon: LockKeyhole, title: '系统凭据存储', text: '使用系统原生的安全存储' }, { icon: KeyRound, title: 'GitHub Token', text: '按发布任务读取授权凭据' }] },
  { id: 'pipeline', label: '发布流水线', icon: Rocket, title: '清晰掌握每一次发布', description: '在一个地方查看验证、发布与执行日志。', emptyTitle: '发布流水线待接入', emptyDescription: '后续支持 Dry-run 与正式发布，并实时展示 Rust 子进程执行 standalone 的日志。', details: [{ icon: Terminal, title: 'Dry-run 与正式发布', text: '验证配置并执行发布流程' }, { icon: Layers3, title: '可视化执行日志', text: '查看各阶段状态与执行输出' }] },
] as const

export default function App() {
  const [activeId, setActiveId] = useState<string>('project')
  const page = pages.find((item) => item.id === activeId) ?? pages[0]
  const PageIcon = page.icon

  return (
    <div className="app-shell">
      <aside className="sidebar flex flex-col">
        <div className="brand flex items-center gap-3">
          <span className="brand-icon"><Box size={21} strokeWidth={1.6} /></span>
          <div><div className="brand-name">JReleaser</div><div className="brand-subtitle">Studio</div></div>
        </div>
        <div className="nav-caption">工作空间</div>
        <nav aria-label="工作空间" className="flex flex-col gap-1">
          {pages.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" onClick={() => setActiveId(id)} aria-current={id === activeId ? 'page' : undefined} className="nav-item flex items-center gap-3" data-active={id === activeId}>
              <Icon size={17} strokeWidth={1.7} /><span>{label}</span>
              {id === activeId && <span className="active-dot" />}
            </button>
          ))}
        </nav>
        <div className="sidebar-footer mt-auto">
          <div className="flex items-center gap-2"><span className="status-dot" />桌面外壳预览</div>
          <div className="version">v0.1.0 <span>macOS / Windows</span></div>
        </div>
      </aside>
      <main className="workspace flex min-w-0 flex-col">
        <header className="topbar flex items-center gap-2"><span>工作空间</span><ChevronRight size={13} /><span className="current-page">{page.label}</span></header>
        <section key={page.id} className="page-content" aria-labelledby="page-title">
          <div className="page-heading flex items-start justify-between gap-4">
            <div><h1 id="page-title">{page.label}</h1><p>{page.description}</p></div>
            <span className="shell-label">功能待接入</span>
          </div>
          <div className="section-intro"><h2>{page.title}</h2></div>
          <div className="empty-state flex flex-col items-center text-center" role="status">
            <div className="empty-icon"><PageIcon size={27} strokeWidth={1.35} /></div>
            <h3>{page.emptyTitle}</h3>
            <p>{page.emptyDescription}</p>
            <span className="empty-note">当前版本仅提供界面预览</span>
          </div>
          <div className="feature-grid grid grid-cols-2 gap-4">
            {page.details.map(({ icon: Icon, title, text }) => (
              <div className="feature-card" key={title}>
                <div className="flex items-center justify-between"><Icon size={18} strokeWidth={1.5} /><span className="planned">规划中</span></div>
                <h3>{title}</h3><p>{text}</p>
              </div>
            ))}
          </div>
          <div className="architecture-note flex items-center gap-2"><ArrowUpRight size={14} /><span>后续由 Rust 子进程运行内置 JReleaser standalone</span></div>
        </section>
        <footer className="workspace-footer mt-auto flex justify-between gap-3"><span>JReleaser Studio</span><span>发布工作空间</span></footer>
      </main>
    </div>
  )
}
