import {saveHardware} from './hardware'
import { be, type Row } from './backend'

/** Cached /v1/sync/pull bundle: catalogue, settings, tenders, reasons, printers (F142). */
export interface Bundle {
  serverTime: string
  company: Row
  location: Row
  device: Row
  categories: Row[]
  products: Row[]
  multipleChoiceGroups: Row[]
  taxGroups: Row[]
  taxRates: Row[]
  tenderTypes: Row[]
  refundReasons: Row[]
  discountReasons: Row[]
  cashReasons: Row[]
  orderChannels: Row[]
  printers: Row[]
  staff: Row[]
  /** Products 86'd at this location (F086). */
  unavailableProductIds?: string[]
  notePresets?: Row[]
  serviceStages?: Row[]
  courses?: Row[]
  promotions?: Row[]
  clockTypes?:Row[]
  priceBands?: Row[]
}

const BUNDLE_KEY = 'pos.bundle'
const QUEUE_KEY = 'pos.offlineQueue'

export function cachedBundle(): Bundle | null {
  try {
    const raw = localStorage.getItem(BUNDLE_KEY)
    return raw ? (JSON.parse(raw) as Bundle) : null
  } catch {
    return null
  }
}

export async function pullBundle(): Promise<Bundle> {
  const b = await be.get<Bundle>('/v1/sync/pull', 'device')
  if(b.device.tillSettings?.receiptPrinterId)saveHardware(b.device.tillSettings)
  localStorage.setItem(BUNDLE_KEY, JSON.stringify(b))
  return b
}

/** A sale completed while the server was unreachable, pushed later via /v1/sync/push (idempotent by clientRef). */
export interface OfflineSale {
  clientRef: string
  createdAt: string
  staffName: string
  total: number
  draft: Row
  tenders: Array<{ tenderTypeId: string; amount: number; idempotencyKey: string; provider?: string; providerRef?: string; last4?: string }>
  error?: string
}

export function offlineQueue(): OfflineSale[] {
  try {
    return JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]') as OfflineSale[]
  } catch {
    return []
  }
}

function saveQueue(q: OfflineSale[]) {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(q))
  window.dispatchEvent(new Event('pos-queue'))
}

export function enqueueSale(s: OfflineSale) {
  saveQueue([...offlineQueue(), s])
}

/** Pushes queued sales. Synced and duplicate entries are removed; failures stay with their error message. */
export async function pushQueue(): Promise<{ synced: number; failed: number }> {
  const q = offlineQueue()
  if (!q.length) return { synced: 0, failed: 0 }
  const res = await be.post<{ results: Array<{ clientRef: string; status: string; error?: string }> }>('/v1/sync/push', {
    transactions: q.map((s) => ({ ...s.draft, clientRef: s.clientRef, tenders: s.tenders })),
  })
  const byRef = new Map(res.results.map((r) => [r.clientRef, r]))
  const remaining = q.filter((s) => byRef.get(s.clientRef)?.status === 'error').map((s) => ({ ...s, error: byRef.get(s.clientRef)?.error }))
  saveQueue(remaining)
  return { synced: q.length - remaining.length, failed: remaining.length }
}
