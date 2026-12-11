import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { ArrowUpRight, Box, ChevronRight, Folder, GitBranch, KeyRound, Rocket, Settings2, Terminal, Trash2 } from 'lucide-react'

const pages = [
  { id: 'project', label: '项目配置', icon: Settings2, description: '从产物目录开始，逐步组织你的发布配置。' },
  { id: 'keys', label: '密钥管理', icon: KeyRound, description: '集中管理发布所需的 GitHub 访问凭据。' },
  { id: 'pipeline', label: '发布流水线', icon: Rocket, description: '在一个地方查看验证、发布与执行日志。' },
] as const

type LogEvent = {
  stream: string
  line: string
  stage: string | null
  timestamp: number
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function KeysPage() {
  const [token, setToken] = useState('')
  const [savedMasked, setSavedMasked] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const value = await invoke<string | null>('get_secret')
        if (!cancelled) setSavedMasked(value)
      } catch (e) {
        if (!cancelled) setError(errMsg(e))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [])

  async function onSave() {
    const value = token.trim()
    if (!value) {
      setError('请输入 GitHub Token 后再保存')
      return
    }
    setBusy(true)
    setError('')
    try {
      const masked = await invoke<string>('save_secret', { token: value })
      setSavedMasked(masked)
      setToken('')
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  async function onDelete() {
    setBusy(true)
    setError('')
    try {
      await invoke('delete_secret')
      setSavedMasked(null)
      setToken('')
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  const statusText = loading
    ? '状态：正在读取系统钥匙串…'
    : savedMasked
      ? `状态：已保存（${savedMasked}）`
      : '状态：未保存'

  return (
    <div className="panel">
      <h3>GitHub Token</h3>
      <p className="panel-desc">Token 保存在操作系统钥匙串 / 凭据管理器中，发布时由后端读取并通过环境变量注入，页面只显示脱敏值。</p>
      <form
        className="token-form"
        onSubmit={(e) => { e.preventDefault(); void onSave() }}
      >
        <div className="field">
          <label htmlFor="github-token">GitHub 访问令牌</label>
          <input
            id="github-token"
            type="password"
            className="token-input"
            placeholder="粘贴 GitHub Token（ghp_…）"
            value={token}
            autoComplete="off"
            onChange={(e) => setToken(e.target.value)}
          />
        </div>
        <div className="form-actions">
          <button type="submit" className="btn btn-primary" disabled={busy || loading}>
            {busy ? '处理中…' : '保存到系统钥匙串'}
          </button>
          <button type="button" className="btn btn-ghost" disabled={busy || loading || !savedMasked} onClick={() => void onDelete()}>
            <Trash2 size={14} strokeWidth={1.7} /> 删除
          </button>
        </div>
      </form>
      <p className="status-line" role="status" aria-live="polite">
        <span className={savedMasked ? 'status-dot status-dot-ok' : 'status-dot'} />
        {statusText}
      </p>
      {error && <p className="error-text" role="alert">{error}</p>}
      <p className="hint">仅保存在本机系统钥匙串中，不写入项目文件、YAML 或浏览器存储。</p>
    </div>
  )
}

function PipelinePage() {
  const [checking, setChecking] = useState(false)
  const [version, setVersion] = useState('')
  const [error, setError] = useState('')
  const [logs, setLogs] = useState<LogEvent[]>([])
  const logBoxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | undefined
    listen<LogEvent>('jreleaser-log', (event) => {
      if (!cancelled) setLogs((prev) => [...prev.slice(-499), event.payload])
    }).then((u) => {
      if (cancelled) u()
      else unlisten = u
    }).catch(() => { /* 非桌面预览环境忽略事件监听 */ })
    return () => { cancelled = true; unlisten?.() }
  }, [])

  useEffect(() => {
    const el = logBoxRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [logs])

  async function onCheck() {
    setChecking(true)
    setError('')
    setVersion('')
    try {
      const value = await invoke<string>('check_engine')
      setVersion(value.trim())
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setChecking(false)
    }
  }

  return (
    <>
      <div className="panel">
        <h3>内置发布引擎</h3>
        <p className="panel-desc">检测应用内置的 JReleaser standalone 是否可用。正式发布操作将在后续步骤接入。</p>
        <div className="form-actions">
          <button type="button" className="btn btn-primary" disabled={checking} onClick={() => void onCheck()}>
            <Terminal size={14} strokeWidth={1.7} /> {checking ? '检测中…' : '检测内置引擎'}
          </button>
        </div>
        {checking && <p className="status-line" role="status">正在运行内置引擎并读取版本信息…</p>}
        {version && (
          <div className="engine-result">
            <span className="result-label">内置引擎版本</span>
            <pre className="version-box">{version}</pre>
          </div>
        )}
        {error && <p className="error-text" role="alert">{error}</p>}
      </div>
      <div className="panel">
        <h3>流水线日志</h3>
        <p className="panel-desc">发布执行时，子进程输出将在这里实时显示；当前为日志通道预留区域。</p>
        <div className="log-box" ref={logBoxRef} aria-label="流水线日志">
          {logs.length === 0 ? (
            <p className="log-empty">暂无日志。执行发布后将在这里实时显示输出。</p>
          ) : (
            logs.map((entry, i) => (
              <div className="log-line" key={`${entry.timestamp}-${i}`}>
                {entry.stage && <span className="stage-chip">{entry.stage}</span>}
                <span className="log-stream">[{entry.stream}]</span> {entry.line}
              </div>
            ))
          )}
        </div>
      </div>
    </>
  )
}

function ProjectPlaceholder() {
  return (
    <>
      <div className="empty-state flex flex-col items-center text-center" role="status">
        <div className="empty-icon"><Settings2 size={27} strokeWidth={1.35} /></div>
        <h3>项目配置待接入</h3>
        <p>后续可选择或拖入产物目录，通过表单生成标准 jreleaser.yml。</p>
        <span className="empty-note">当前版本仅提供界面预览</span>
      </div>
      <div className="feature-grid grid grid-cols-2 gap-4">
        <div className="feature-card">
          <div className="flex items-center justify-between"><Folder size={18} strokeWidth={1.5} /><span className="planned">规划中</span></div>
          <h3>产物目录</h3><p>选择或拖入本地构建产物</p>
        </div>
        <div className="feature-card">
          <div className="flex items-center justify-between"><GitBranch size={18} strokeWidth={1.5} /><span className="planned">规划中</span></div>
          <h3>发布配置</h3><p>生成标准 jreleaser.yml</p>
        </div>
      </div>
      <div className="architecture-note flex items-center gap-2"><ArrowUpRight size={14} /><span>后续由 Rust 子进程运行内置 JReleaser standalone</span></div>
    </>
  )
}

export default function App() {
  const [activeId, setActiveId] = useState<string>('project')
  const page = pages.find((item) => item.id === activeId) ?? pages[0]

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
          <div className="flex items-center gap-2"><span className="status-dot" />Tauri 桌面应用</div>
          <div className="version">v0.1.0 <span>macOS / Windows</span></div>
        </div>
      </aside>
      <main className="workspace flex min-w-0 flex-col">
        <header className="topbar flex items-center gap-2"><span>工作空间</span><ChevronRight size={13} /><span className="current-page">{page.label}</span></header>
        <section key={page.id} className="page-content" aria-labelledby="page-title">
          <div className="page-heading flex items-start justify-between gap-4">
            <div><h1 id="page-title">{page.label}</h1><p>{page.description}</p></div>
            {page.id === 'project' && <span className="shell-label">功能待接入</span>}
          </div>
          {page.id === 'project' && <ProjectPlaceholder />}
          {page.id === 'keys' && <KeysPage />}
          {page.id === 'pipeline' && <PipelinePage />}
        </section>
        <footer className="workspace-footer mt-auto flex justify-between gap-3"><span>JReleaser Studio</span><span>发布工作空间</span></footer>
      </main>
    </div>
  )
}
