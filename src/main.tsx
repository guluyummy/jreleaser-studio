import React from 'react'
import ReactDOM from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import { studio, legacyState } from './utils/studioState'
import App from './App'
import './styles.css'

async function bootstrap() {
  // Hydrate before mounting, including in React StrictMode.
  await studio.start({
    read: () => invoke('read_studio_state'),
    write: (state, initialize) => invoke('write_studio_state', { state, initialize }),
  }, () => legacyState(window.localStorage))
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  )
}

void bootstrap()
