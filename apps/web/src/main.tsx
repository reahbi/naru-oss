import React from 'react'
import ReactDOM from 'react-dom/client'

import App from '@/App'
import '@/index.css'
import 'katex/dist/katex.min.css'

// Initialize i18n
import { i18nReady } from '@/modules/i18n'

// React Scan is a render-diagnostics overlay, and an expensive one: measured on
// this app it roughly halves the dev frame rate, adds ~14 MB of heap and injects
// a few thousand DOM nodes of its own. It is worth all of that while hunting a
// render bug and worth none of it the rest of the time, so it is opt-in —
// `localStorage.setItem('react-scan', 'on')` and reload.
// naru (startup-speed S7): imported only then, so the ~390 KB it weighs (with
// its own dependencies) is no longer in every production first screen. It still
// starts before the first render, as it needs to.
const wantsReactScan = import.meta.env.DEV && localStorage.getItem('react-scan') === 'on'

// naru (startup-speed S7): parts of the app load when first opened. A screen
// left open across a deploy asks for its own build's file names; the build
// keeps the last few builds' files, and when one is gone anyway the page
// reloads once onto the new build instead of leaving a blank panel. Once per
// minute at most, so a part that is missing for another reason cannot loop.
window.addEventListener('vite:preloadError', (event) => {
  const key = 'naru-chunk-reload-at'
  let last = 0
  try { last = Number(sessionStorage.getItem(key) || 0) } catch { /* storage blocked */ }
  if (Date.now() - last < 60_000) return
  try { sessionStorage.setItem(key, String(Date.now())) } catch { /* storage blocked */ }
  event.preventDefault()
  window.location.reload()
})

// Register service worker for PWA + Web Push support
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(err => {
    console.warn('Service worker registration failed:', err);
  });
}

const rootElement = document.getElementById('root')
if (!rootElement) {
  throw new Error('Unable to mount the app: #root is missing from the document')
}

const start = () => {
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  )
}

const scanReady = wantsReactScan
  ? import('react-scan').then(({ scan }) => scan({ enabled: true })).catch(() => undefined)
  : Promise.resolve()

void Promise.all([i18nReady, scanReady]).finally(start)
