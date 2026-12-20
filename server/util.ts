import { randomBytes } from 'node:crypto'

/** Short random id for chats, messages and files. */
export const newId = () => randomBytes(9).toString('base64url')

/** Any value as a string; null and undefined become empty. */
export const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v))
