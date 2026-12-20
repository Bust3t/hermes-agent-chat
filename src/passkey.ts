// Passkeys (WebAuthn) on the client: sign-in, autofill in the login field and registering new keys.
import {
  WebAuthnAbortService,
  browserSupportsWebAuthn,
  browserSupportsWebAuthnAutofill,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser'
import { request } from './http.ts'
import { t } from './i18n/index.ts'

export type PasskeyInfo = { id: string; name: string; kind: 'device' | 'security-key'; backedUp: boolean; createdAt: number; lastUsedAt: number | null }
export type SessionInfo = { id: string; createdAt: number; lastSeen: number; ua: string; ip: string; current: boolean }
export type Security = { passkeys: PasskeyInfo[]; passwordLogin: boolean; sessions: SessionInfo[] }

const post = <T>(path: string, body: unknown) => request<T>('POST', path, { body })
const call = <T>(method: string, path: string, body?: unknown) => request<T>(method, path, { body })

export const supported = () => browserSupportsWebAuthn()

/** A human error instead of a technical one: cancellation, timeout, wrong key. */
function friendly(err: unknown): Error {
  const e = err as Error & { name?: string; code?: string }
  if (e.name === 'NotAllowedError' || e.code === 'ERROR_CEREMONY_ABORTED') return new Error(t('Cancelled or timed out'))
  if (e.name === 'InvalidStateError' || e.code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED') return new Error(t('This key is already added'))
  if (e.name === 'AbortError') return new Error(t('Cancelled'))
  return e instanceof Error ? e : new Error(String(e))
}

export const methods = () => call<{ passkeys: boolean; password: boolean }>('GET', '/api/auth/methods')

export async function login(): Promise<void> {
  const { options, challengeId } = await post<{ options: Parameters<typeof startAuthentication>[0]['optionsJSON']; challengeId: string }>('/api/auth/passkey/options', { autofill: false })
  let response
  try {
    response = await startAuthentication({ optionsJSON: options })
  } catch (err) {
    throw friendly(err)
  }
  await post('/api/auth/passkey/login', { challengeId, response })
}

/** Autofill of a key in the login field (iPhone shows it above the keyboard). Returns true after signing in. */
export async function autofillLogin(): Promise<boolean> {
  if (!(await browserSupportsWebAuthnAutofill())) return false
  const { options, challengeId } = await post<{ options: Parameters<typeof startAuthentication>[0]['optionsJSON']; challengeId: string }>('/api/auth/passkey/options', { autofill: true })
  try {
    const response = await startAuthentication({ optionsJSON: options, useBrowserAutofill: true })
    await post('/api/auth/passkey/login', { challengeId, response })
    return true
  } catch {
    return false
  }
}

export const cancelPending = () => WebAuthnAbortService.cancelCeremony()

export const security = () => call<Security>('GET', '/api/auth/security')

export async function register(kind: 'device' | 'security-key'): Promise<Security> {
  cancelPending()
  const { options, challengeId } = await post<{ options: Parameters<typeof startRegistration>[0]['optionsJSON']; challengeId: string }>('/api/auth/passkeys/options', { kind })
  let response
  try {
    response = await startRegistration({ optionsJSON: options })
  } catch (err) {
    throw friendly(err)
  }
  return post<Security>('/api/auth/passkeys', { challengeId, response })
}

export const rename = (id: string, name: string) => call<Security>('PATCH', `/api/auth/passkeys/${id}`, { name })
export const remove = (id: string) => call<Security>('DELETE', `/api/auth/passkeys/${id}`)
export const revokeSession = (id: string) => call<Security>('DELETE', `/api/auth/sessions/${id}`)
export const revokeOtherSessions = () => post<Security>('/api/auth/sessions/revoke-others', {})
export const setPasswordLogin = (enabled: boolean) => post<Security>('/api/auth/password-login', { enabled })
