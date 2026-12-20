// Passwordless sign-in: passkeys (Face ID / Touch ID / iCloud) and security keys (YubiKey etc.) via WebAuthn.
import { randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server'
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server'
import {
  type PasskeyRow,
  getPasskey,
  getSetting,
  insertPasskey,
  listPasskeys,
  setSetting,
  touchPasskey,
} from './db.ts'
import { PUBLIC_HOST } from './config.ts'

const RP_NAME = 'Hermes'
/** Domains passkeys are allowed for. localhost is for development. */
const RP_IDS = new Set([PUBLIC_HOST, 'localhost'])

export class PasskeyError extends Error {}

/** rpID and origin are taken from the address the request was sent to (the router preserves Host). */
export function relyingParty(req: IncomingMessage): { rpID: string; origin: string } {
  const host = String(req.headers.host ?? '')
  const rpID = host.split(':')[0]!.toLowerCase()
  if (!RP_IDS.has(rpID)) throw new PasskeyError(`Passkeys only work on ${PUBLIC_HOST}`)
  const secure = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.headers['cf-connecting-ip']) || rpID !== 'localhost'
  return { rpID, origin: `${secure ? 'https' : 'http'}://${host}` }
}

// ---------- Challenges live for 5 minutes ----------

type Pending = { challenge: string; rpID: string; origin: string; exp: number; kind?: 'device' | 'security-key' }
const pending = new Map<string, Pending>()
/** There are never more unfinished sign-ins at once; the rest is someone brute-forcing, so we drop the oldest. */
const MAX_PENDING = 500

function remember(p: Omit<Pending, 'exp'>): string {
  const id = randomBytes(12).toString('base64url')
  pending.set(id, { ...p, exp: Date.now() + 5 * 60_000 })
  for (const [k, v] of pending) if (v.exp < Date.now()) pending.delete(k)
  while (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value!)
  return id
}

function take(id: unknown): Pending {
  const p = typeof id === 'string' ? pending.get(id) : undefined
  if (typeof id === 'string') pending.delete(id)
  if (!p || p.exp < Date.now()) throw new PasskeyError('The confirmation time ran out, try again')
  return p
}

/** Stable identifier of the single user for authenticators. */
function userID(): Uint8Array {
  let v = getSetting('webauthn_user_id')
  if (!v) {
    v = randomBytes(32).toString('base64url')
    setSetting('webauthn_user_id', v)
  }
  return new Uint8Array(Buffer.from(v, 'base64url'))
}

export const passwordLoginAllowed = () => getSetting('password_login') !== 'off' || listPasskeys().length === 0

// ---------- Registration ----------

function deviceName(ua: string): string {
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/iPad/.test(ua)) return 'iPad'
  if (/Android/.test(ua)) return 'Android'
  if (/Macintosh|Mac OS X/.test(ua)) return 'Mac'
  if (/Windows/.test(ua)) return 'Windows'
  return 'Device'
}

export async function registrationOptions(req: IncomingMessage, username: string, kind: 'device' | 'security-key') {
  const rp = relyingParty(req)
  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: rp.rpID,
    userName: username,
    userDisplayName: username,
    userID: userID() as Uint8Array<ArrayBuffer>,
    attestationType: 'none',
    excludeCredentials: listPasskeys().map((p) => ({ id: p.id, transports: p.transports })),
    authenticatorSelection: {
      // Security key: we specifically ask for an external authenticator (USB/NFC/Bluetooth).
      ...(kind === 'security-key' ? { authenticatorAttachment: 'cross-platform' as const } : {}),
      residentKey: kind === 'security-key' ? 'discouraged' : 'preferred',
      userVerification: 'preferred',
    },
    preferredAuthenticatorType: kind === 'security-key' ? 'securityKey' : 'localDevice',
  })
  return { options, challengeId: remember({ challenge: options.challenge, ...rp, kind }) }
}

export async function registerVerify(req: IncomingMessage, challengeId: unknown, response: RegistrationResponseJSON, name?: string) {
  const p = take(challengeId)
  const v = await verifyRegistrationResponse({
    response,
    expectedChallenge: p.challenge,
    expectedOrigin: p.origin,
    expectedRPID: p.rpID,
    requireUserVerification: false,
  })
  if (!v.verified) throw new PasskeyError('The key was not verified')
  const info = v.registrationInfo
  const cross = response.authenticatorAttachment === 'cross-platform' || p.kind === 'security-key'
  const kind: PasskeyRow['kind'] = cross && info.credentialDeviceType === 'singleDevice' ? 'security-key' : 'device'
  const ua = String(req.headers['user-agent'] ?? '')
  const fallback = kind === 'security-key' ? 'Security key' : `${deviceName(ua)}${info.credentialBackedUp ? ' · synced' : ''}`
  const row: PasskeyRow = {
    id: info.credential.id,
    publicKey: Buffer.from(info.credential.publicKey).toString('base64url'),
    counter: info.credential.counter,
    transports: response.response.transports ?? info.credential.transports ?? [],
    name: (name ?? '').trim().slice(0, 60) || fallback,
    kind,
    backedUp: info.credentialBackedUp,
    createdAt: Date.now(),
    lastUsedAt: null,
  }
  if (getPasskey(row.id)) throw new PasskeyError('This key has already been added')
  insertPasskey(row)
  return row
}

// ---------- Sign-in ----------

export async function loginOptions(req: IncomingMessage, autofill: boolean) {
  const rp = relyingParty(req)
  const keys = listPasskeys()
  if (!keys.length) throw new PasskeyError('There is no key yet')
  const options = await generateAuthenticationOptions({
    rpID: rp.rpID,
    // For the "Sign in with a key" button we list all keys so security keys without a resident key work too.
    // Autofill (conditional UI) requires an empty list.
    allowCredentials: autofill ? [] : keys.map((k) => ({ id: k.id, transports: k.transports })),
    userVerification: 'preferred',
  })
  return { options, challengeId: remember({ challenge: options.challenge, ...rp }) }
}

export async function loginVerify(challengeId: unknown, response: AuthenticationResponseJSON): Promise<PasskeyRow> {
  const p = take(challengeId)
  const key = getPasskey(response.id)
  if (!key) throw new PasskeyError('This key is not registered here')
  const v = await verifyAuthenticationResponse({
    response,
    expectedChallenge: p.challenge,
    expectedOrigin: p.origin,
    expectedRPID: p.rpID,
    credential: { id: key.id, publicKey: new Uint8Array(Buffer.from(key.publicKey, 'base64url')) as Uint8Array<ArrayBuffer>, counter: key.counter, transports: key.transports },
    requireUserVerification: false,
  })
  if (!v.verified) throw new PasskeyError('The key was not verified')
  touchPasskey(key.id, v.authenticationInfo.newCounter)
  return key
}
