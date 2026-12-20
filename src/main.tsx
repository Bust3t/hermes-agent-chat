import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import { setPublicFiles } from './api.ts'
import './prefs.ts'
import { ShareView } from './components/ShareView.tsx'
import { ErrorBoundary } from './components/ui/ErrorBoundary.tsx'
import { registerSW } from './push.ts'
import './styles.css'

// iPhone: the keyboard shrinks only visualViewport, and Safari scrolls the page to show the input field,
// so the top bar slides off the screen. We keep the app exactly inside the visible area.
const vv = window.visualViewport
const root = document.documentElement
function syncViewport() {
  root.style.setProperty('--app-h', `${vv ? vv.height : window.innerHeight}px`)
  root.style.setProperty('--app-top', `${vv ? Math.max(0, vv.offsetTop) : 0}px`)
  // On iPhone the keyboard shrinks only visualViewport: that is how we recognise that it is open.
  const kbOpen = Boolean(vv && window.innerHeight - vv.height > 120)
  root.classList.toggle('kb-open', kbOpen)
  // The app is pinned (position: fixed) and does not scroll itself. But after a system window (photo picker)
  // Safari leaves the page slightly scrolled: it draws everything in place but counts touches with an offset
  // of that scroll, and a tap lands lower than the finger touched. Without the keyboard there can be no scroll — we reset it.
  if (!kbOpen && (window.scrollY !== 0 || window.scrollX !== 0)) window.scrollTo(0, 0)
}
vv?.addEventListener('resize', syncViewport)
vv?.addEventListener('scroll', syncViewport)
window.addEventListener('resize', syncViewport)
window.addEventListener('scroll', syncViewport, { passive: true })
syncViewport()
// While a system window is open (photo picker, camera), iPhone hides the keyboard, but resize does not always arrive,
// and the app would stay at the "with keyboard" height. We check when the page is returned to, and also with a delay:
// visualViewport updates after the keyboard animation.
function resyncSoon() {
  syncViewport()
  setTimeout(syncViewport, 300)
  setTimeout(syncViewport, 800)
}
window.addEventListener('focus', resyncSoon)
window.addEventListener('pageshow', resyncSoon)
document.addEventListener('visibilitychange', resyncSoon)
document.addEventListener('focusout', resyncSoon)
document.addEventListener('change', (e) => (e.target as HTMLInputElement | null)?.type === 'file' && resyncSoon(), true)

// /s/<token> — a shared chat, read-only: no sign-in, no pushes and no service worker.
const shareToken = /^\/s\/([\w-]{20,})\/?$/.exec(location.pathname)?.[1]
if (shareToken) setPublicFiles(shareToken)
else void registerSW()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>{shareToken ? <ShareView token={shareToken} /> : <App />}</ErrorBoundary>
  </StrictMode>,
)
