import { config } from '../config'

/**
 * Client for epos-backend. The till holds two tokens:
 *  - a long-lived device token (licence bound to this terminal) used for staff login and catalogue sync
 *  - a short-lived staff token (PIN login) used for sales, cash and refunds
 */
export class BackendError extends Error {
  status: number
  body: unknown
  code?: string
  constructor(message: string, status: number, body: unknown) {
    super(message)
    this.status = status
    this.body = body
    this.code = (body as { code?: string } | null)?.code
  }
  /** True when the server could not be reached (offline). */
  get offline() {
    return this.status === 0
  }
}

export type Row = Record<string, any>

const DEVICE_KEY = 'pos.device'
const STAFF_KEY = 'pos.staff'

export interface DeviceSession {
  deviceToken: string
  device: Row
  businessName?: string
  fingerprint: string
}

export interface StaffSession {
  accessToken: string
  staff: { id: string; name: string; roleId?: string; isMinor?: boolean }
  permissions: Row
  expiresAt: number
}

const read = <T>(k: string): T | null => {
  try {
    const raw = localStorage.getItem(k)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

export const sessions = {
  device: () => read<DeviceSession>(DEVICE_KEY),
  setDevice(s: DeviceSession | null) {
    if (s) localStorage.setItem(DEVICE_KEY, JSON.stringify(s))
    else localStorage.removeItem(DEVICE_KEY)
  },
  staff: () => {
    const s = read<StaffSession>(STAFF_KEY)
    return s && s.expiresAt > Date.now() ? s : null
  },
  setStaff(s: StaffSession | null) {
    if (s) localStorage.setItem(STAFF_KEY, JSON.stringify(s))
    else localStorage.removeItem(STAFF_KEY)
  },
}

/** A stable per-browser terminal fingerprint used to bind the till licence (F140). */
export function terminalFingerprint(): string {
  let fp = localStorage.getItem('pos.fingerprint')
  if (!fp) {
    fp = 'term-' + crypto.randomUUID()
    localStorage.setItem('pos.fingerprint', fp)
  }
  return fp
}

/** Builds a staff session from a /v1/auth/staff-pin or /v1/auth/staff-card response. */
export function staffSessionFrom(r: Row): StaffSession {
  return { accessToken: r.accessToken, staff: r.staff, permissions: r.permissions ?? {}, expiresAt: Date.now() + (r.expiresIn ?? 3600) * 1000 - 60000 }
}

/**
 * Manager override (F137): while set, staff-token calls use the approving manager's token so the server
 * checks (and audits) the manager's permissions. The till clears it when the sale ends.
 */
let overrideSession: StaffSession | null = null
export function setOverride(s: StaffSession | null) {
  overrideSession = s
}
export const currentOverride = () => (overrideSession && overrideSession.expiresAt > Date.now() ? overrideSession : null)

type TokenKind = 'staff' | 'device' | 'none' | { bearer: string }

export async function call<T>(path: string, init: RequestInit & { token?: TokenKind } = {}): Promise<T> {
  const kind = init.token ?? 'staff'
  let bearer: string | undefined
  if (typeof kind === 'object') bearer = kind.bearer
  else if (kind === 'staff') bearer = currentOverride()?.accessToken ?? sessions.staff()?.accessToken
  else if (kind === 'device') bearer = sessions.device()?.deviceToken
  let res: Response
  try {
    res = await fetch(config.apiUrl + path, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}), ...(init.headers ?? {}) },
    })
  } catch (e) {
    throw new BackendError('Cannot reach the server (' + (e as Error).message + ')', 0, null)
  }
  const text = await res.text()
  let body: unknown = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }
  if (!res.ok) {
    const b = body as { message?: string | string[] } | null
    const msg = Array.isArray(b?.message) ? b.message.join(', ') : (b?.message ?? res.statusText)
    throw new BackendError(msg, res.status, body)
  }
  return body as T
}

export const be = {
  get: <T>(p: string, token?: TokenKind) => call<T>(p, { token }),
  post: <T>(p: string, body?: unknown, token?: TokenKind) => call<T>(p, { method: 'POST', body: JSON.stringify(body ?? {}), token }),
  put: <T>(p: string, body?: unknown, token?: TokenKind) => call<T>(p, { method: 'PUT', body: JSON.stringify(body ?? {}), token }),
  del: <T>(p: string, token?: TokenKind) => call<T>(p, { method: 'DELETE', token }),
}

/** Formats integer minor units. */
export function money(minor: number | null | undefined, currency = 'GBP') {
  if (minor === null || minor === undefined) return ''
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(minor / 100)
}
