// Settings of this device: theme, text size, Enter, activity, labels under replies.
// They live in localStorage: the phone and the Mac can have different ones. public/theme.js sets the first theme.
import { useSyncExternalStore } from 'react'

export type Theme = 'system' | 'light' | 'dark'

export type DevicePrefs = {
  theme: Theme
  /** Index into TEXT_SIZES. */
  textSize: number
  /** Enter sends (on a computer). Turned off — ⌘/Ctrl+Enter sends. */
  enterSends: boolean
  /** Hermes activity stays expanded after completion too. */
  expandActivity: boolean
  /** Model and tokens under replies. */
  showMeta: boolean
  /** Interface language: auto = the browser's language. */
  lang: 'auto' | 'uk' | 'en'
}

export const TEXT_SIZES = [
  { scale: 0.9375, label: 'Smaller' },
  { scale: 1, label: 'Default' },
  { scale: 1.0625, label: 'Larger' },
  { scale: 1.125, label: 'Big' },
  { scale: 1.1875, label: 'Largest' },
]

const KEY = 'chat:prefs'
const DEFAULTS: DevicePrefs = { theme: 'system', textSize: 1, enterSends: true, expandActivity: false, showMeta: true, lang: 'auto' }

function load(): DevicePrefs {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<DevicePrefs>) }
  } catch {
    return DEFAULTS
  }
}

let current = load()
const listeners = new Set<() => void>()
// Guarded so the module stays importable outside a browser (tests, SSR); in the browser this is always set.
const mq = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null

export const getPrefs = () => current

export function isDark(p: DevicePrefs = current) {
  return p.theme === 'dark' || (p.theme === 'system' && !!mq?.matches)
}

/** Apply the theme and text size to the page. */
function apply() {
  const dark = isDark()
  const root = document.documentElement
  root.dataset.scheme = dark ? 'dark' : 'light'
  root.style.setProperty('--text-scale', String(TEXT_SIZES[current.textSize]?.scale ?? 1))
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#212121' : '#ffffff')
  window.dispatchEvent(new Event('chat:scheme'))
}

export function setPrefs(patch: Partial<DevicePrefs>) {
  current = { ...current, ...patch }
  try {
    localStorage.setItem(KEY, JSON.stringify(current))
  } catch {
    /* private mode: lasts until a reload */
  }
  apply()
  for (const l of listeners) l()
}

mq?.addEventListener('change', () => {
  if (current.theme !== 'system') return
  apply()
  for (const l of listeners) l()
})

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** Subscription to settings changes (used by i18n to react to a language change). */
export const subscribePrefs = subscribe

export const usePrefs = () => useSyncExternalStore(subscribe, getPrefs)
