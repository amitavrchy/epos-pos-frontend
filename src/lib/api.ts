import { config } from '../config'

export class ApiError extends Error {
  status: number
  body: unknown
  constructor(message: string, status: number, body: unknown) {
    super(message)
    this.status = status
    this.body = body
  }
}

async function request<T>(base: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(base.replace(/\/$/, '') + path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  })
  const text = await res.text()
  const body = text ? JSON.parse(text) : null
  if (!res.ok) throw new ApiError((body && (body.message as string)) || res.statusText, res.status, body)
  return body as T
}

/** Calls to the main backend (epos-backend). */
export const backendApi = {
  health: () => request<{ status: string }>(config.apiUrl, '/health'),
  products: () => request<Product[]>(config.apiUrl, '/products'),
}

export interface Product {
  id: string
  name: string
  price: number
  category?: string
  barcode?: string
  color?: string
}

export interface ScanEvent {
  id: number
  source: string
  parsed: {
    code: string
    symbology: string
    valid: boolean
    lookupCode: string
    embedded?: { kind: 'price' | 'weight'; itemCode: string; value: number; unit: string }
  }
}

export interface WeightReading {
  weight: number | null
  unit: string
  stable: boolean
}

export interface PaymentResult {
  id: string
  status: string
  amount: number
  message?: string
  authCode?: string
}

export interface DeviceInfo {
  id: string
  name: string
  type: string
  status: string
}

/** Calls to the local device bridge (epos-device-integration) running on the till machine. */
export const deviceApi = {
  health: () => request<{ status: string; devices: number }>(config.deviceServiceUrl, '/health'),
  devices: () => request<DeviceInfo[]>(config.deviceServiceUrl, '/api/devices'),
  scan: (code: string, source: 'scanner' | 'keyboard' | 'camera') =>
    request<ScanEvent>(config.deviceServiceUrl, '/api/scanners/scan', { method: 'POST', body: JSON.stringify({ code, source }) }),
  printReceipt: (printerId: string, receipt: unknown) =>
    request<{ bytes: number }>(config.deviceServiceUrl, '/api/printers/' + printerId + '/receipt', { method: 'POST', body: JSON.stringify(receipt) }),
  testPrint: (printerId: string) =>
    request<{ bytes: number }>(config.deviceServiceUrl, '/api/printers/' + printerId + '/test', { method: 'POST' }),
  openDrawer: (drawerId: string, reason: string) =>
    request<{ success: boolean }>(config.deviceServiceUrl, '/api/drawers/' + drawerId + '/open', { method: 'POST', body: JSON.stringify({ reason }) }),
  readWeight: (scaleId: string) => request<WeightReading>(config.deviceServiceUrl, '/api/scales/' + scaleId + '/weight'),
  cardSale: (terminalId: string, reference: string, amount: number, currency: string, allowOffline = true) =>
    request<PaymentResult>(config.deviceServiceUrl, '/api/payments/' + terminalId + '/sale', {
      method: 'POST',
      body: JSON.stringify({ reference, amount, currency, allowOffline }),
    }),
  updateCustomerDisplay: (displayId: string, state: unknown) =>
    request<unknown>(config.deviceServiceUrl, '/api/customer-display/' + displayId, { method: 'PUT', body: JSON.stringify(state) }),
  sendKitchenOrder: (order: unknown) =>
    request<unknown>(config.deviceServiceUrl, '/api/kitchen/orders', { method: 'POST', body: JSON.stringify(order) }),
}

export interface BridgeEvent<T = unknown> {
  type: string
  ts: string
  deviceId?: string
  data: T
}

/** Subscribe to bridge events (scans, weights, customer actions, device status) with auto-reconnect. */
export function subscribeBridge(topics: string[], onEvent: (evt: BridgeEvent) => void, onStatus?: (connected: boolean) => void): () => void {
  let ws: WebSocket | null = null
  let closed = false
  let retry: ReturnType<typeof setTimeout> | undefined

  const connect = () => {
    if (closed) return
    ws = new WebSocket(config.deviceWsUrl)
    ws.onopen = () => {
      onStatus?.(true)
      ws?.send(JSON.stringify({ type: 'subscribe', topics }))
    }
    ws.onmessage = (e) => {
      try {
        onEvent(JSON.parse(String(e.data)) as BridgeEvent)
      } catch {
        /* ignore malformed messages */
      }
    }
    ws.onclose = () => {
      onStatus?.(false)
      if (!closed) retry = setTimeout(connect, 2000)
    }
    ws.onerror = () => ws?.close()
  }
  connect()
  return () => {
    closed = true
    if (retry) clearTimeout(retry)
    ws?.close()
  }
}
