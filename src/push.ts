// Web push on the client: service worker, subscription, presence (so we do not push what the person is already looking at).
import { request } from './http.ts'
import type { PushSettings } from './shared.ts'
import { t } from './i18n/index.ts'

const json = <T>(path: string, body?: unknown) => request<T>(body === undefined ? 'GET' : 'POST', path, { body })

export const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
export const isStandalone = () =>
  matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true
export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

let registration: Promise<ServiceWorkerRegistration | null> | null = null

export function registerSW() {
  if (!('serviceWorker' in navigator)) return Promise.resolve(null)
  registration ??= navigator.serviceWorker.register('/sw.js').catch(() => null)
  return registration
}

function keyBytes(base64: string) {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4)
  const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await registerSW()
  return reg ? reg.pushManager.getSubscription() : null
}

export async function status(): Promise<PushSettings | null> {
  const sub = await currentSubscription()
  if (!sub) return null
  return json<PushSettings | null>('/api/push/status', { endpoint: sub.endpoint })
}

export async function enable(): Promise<PushSettings> {
  const reg = await registerSW()
  if (!reg) throw new Error(t('Browser failed to register a service worker'))
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') throw new Error(t('Notifications are blocked in browser settings'))
  const { publicKey } = await json<{ publicKey: string }>('/api/push/key')
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }))
  return json<PushSettings>('/api/push/subscribe', { subscription: sub.toJSON() })
}

export async function update(settings: Partial<PushSettings>) {
  const sub = await currentSubscription()
  if (!sub) throw new Error(t('Device is not subscribed'))
  return json<PushSettings>('/api/push/settings', { endpoint: sub.endpoint, settings })
}

export async function test() {
  const sub = await currentSubscription()
  if (!sub) throw new Error(t('Device is not subscribed'))
  await json('/api/push/test', { endpoint: sub.endpoint })
}

export async function disable() {
  const sub = await currentSubscription()
  if (!sub) return
  await json('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {})
  await sub.unsubscribe()
}

// ---------- Presence ----------

const clientId = (() => {
  try {
    const k = 'chat-client-id'
    const v = sessionStorage.getItem(k) ?? Math.random().toString(36).slice(2)
    sessionStorage.setItem(k, v)
    return v
  } catch {
    return Math.random().toString(36).slice(2)
  }
})()

export function reportPresence(chatId: string | null) {
  const body = JSON.stringify({ clientId, visible: document.visibilityState === 'visible' && document.hasFocus(), chatId })
  if (document.visibilityState === 'hidden' && navigator.sendBeacon) {
    navigator.sendBeacon('/api/presence', new Blob([body], { type: 'application/json' }))
    return
  }
  fetch('/api/presence', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, credentials: 'same-origin', keepalive: true }).catch(() => {})
}
