// UI language. English is the source language; Ukrainian is an overlay dictionary.
// t() falls back to the source string when a translation is missing, so incomplete
// dictionaries degrade gracefully instead of breaking the interface.

import { useSyncExternalStore } from 'react'
import { getPrefs, subscribePrefs } from '../prefs.ts'
import { uk as dictA } from './dict-a.ts'
import { uk as dictB } from './dict-b.ts'
import { uk as dictC } from './dict-c.ts'
import { uk as dictD } from './dict-d.ts'
import { uk as dictE } from './dict-e.ts'

export type Lang = 'uk' | 'en'

const UK: Record<string, string> = { ...dictA, ...dictB, ...dictC, ...dictD, ...dictE }

function browserLang(): Lang {
  return (navigator.language || 'en').toLowerCase().startsWith('uk') ? 'uk' : 'en'
}

/** The language in effect: a manual override from Settings, otherwise the browser's. */
export function currentLang(): Lang {
  const p = getPrefs().lang
  return p === 'auto' ? browserLang() : p
}

/** Translate a UI string. params fill {name} placeholders in both languages. */
export function t(text: string, params?: Record<string, string | number>): string {
  let s = currentLang() === 'uk' ? (UK[text] ?? text) : text
  if (params) for (const [k, v] of Object.entries(params)) s = s.split(`{${k}}`).join(String(v))
  return s
}

// Date/time formatters cached per language, rebuilt automatically when the language changes.
const fmtCache = new Map<string, Intl.DateTimeFormat>()
export function dateTimeFmt(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = currentLang() + JSON.stringify(options)
  let f = fmtCache.get(key)
  if (!f) {
    f = new Intl.DateTimeFormat(currentLang(), options)
    fmtCache.set(key, f)
  }
  return f
}

/** Re-render the caller when the language changes (call once near the app root). */
export function useLang(): Lang {
  return useSyncExternalStore(subscribePrefs, currentLang)
}

// Keep <html lang> in sync (accessibility + browser heuristics).
const syncDocLang = () => {
  if (typeof document !== 'undefined') document.documentElement.lang = currentLang()
}
syncDocLang()
subscribePrefs(syncDocLang)