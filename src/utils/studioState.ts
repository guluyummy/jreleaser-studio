export type RecentProject = {
  projectDir: string
  name: string
  owner: string
  repo: string
  lastOpenedAt: number
}
export type StudioState = {
  recentProjects: RecentProject[]
  activeProjectDir: string
  language: 'system' | 'zh' | 'en'
  theme: 'system' | 'light' | 'dark'
}

type StorageReader = Pick<Storage, 'getItem'>
type Backend = {
  read: () => Promise<StudioState | null>
  write: (state: StudioState, initialize: boolean) => Promise<StudioState>
}
const defaults = (): StudioState => ({ recentProjects: [], activeProjectDir: '', language: 'system', theme: 'system' })
const prefix = 'jreleaser-studio.'

export function legacyState(storage: StorageReader): StudioState {
  const get = (field: string) => storage.getItem(prefix + field)
  const language = get('locale')
  const theme = get('appearance')
  const value: unknown = JSON.parse(get('recentProjects') ?? '[]')
  if (!Array.isArray(value)) throw new Error('invalid recent projects')
  const recentProjects = value.flatMap(item => {
    if (!item || typeof item.projectDir !== 'string' || !item.projectDir) return []
    const string = (value: unknown) => typeof value === 'string' ? value : ''
    return [{ projectDir: item.projectDir, name: string(item.name), owner: string(item.owner),
      repo: string(item.repo), lastOpenedAt: Number.isSafeInteger(item.lastOpenedAt) && item.lastOpenedAt >= 0 ? item.lastOpenedAt : 0 }]
  })
  return { recentProjects, activeProjectDir: get('currentProjectDir') ?? '',
    language: language === 'zh' || language === 'en' ? language : 'system',
    theme: theme === 'light' || theme === 'dark' ? theme : 'system' }
}

export function createStudioStore() {
  let state = defaults()
  let backend: Backend | undefined
  let pending = Promise.resolve()
  let failed = false
  const listeners = new Set<() => void>()
  const report = (value: boolean) => {
    failed = value
    listeners.forEach(fn => fn())
  }
  return {
    snapshot: () => state,
    failed: () => failed,
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    async start(io: Backend, legacy: () => StudioState) {
      try {
        const existing = await io.read()
        if (existing === null) {
          state = legacy()
          // A second instance may already have initialized the file.
          state = await io.write(state, true)
        } else state = existing
        backend = io
      } catch {
        // Never replace an unreadable file with defaults or a stale browser snapshot.
        report(true)
      }
    },
    update(patch: Partial<StudioState>) {
      state = { ...state, ...patch }
      const io = backend
      if (!io) return
      const next = state
      pending = pending.then(async () => {
        try {
          await io.write(next, false)
          report(false)
        } catch { report(true) }
      })
    },
    async flush() {
      let last
      do { last = pending; await last } while (last !== pending)
    },
  }
}

export const studio = createStudioStore()
