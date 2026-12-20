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
  net?:boolean
  overCapacity?:boolean
  underCapacity?:boolean
}

export interface PaymentResult {
  id: string
  reference?: string
  status: string
  amount: number
  message?: string
  authCode?: string
  cardBrand?: string
  cardLast4?: string
  processorTransactionId?: string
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
  holdCard:(terminal:string,order:string,amount:number,currency:string)=>request<{reference:string;amount:number}>(config.deviceServiceUrl,'/api/payments/'+terminal+'/hold',{method:'POST',body:JSON.stringify({order,amount,currency,cardPresent:true})}),
  captureCard:(terminal:string,order:string,reference:string,amount:number)=>request<PaymentResult>(config.deviceServiceUrl,'/api/payments/'+terminal+'/capture',{method:'POST',body:JSON.stringify({order,reference,amount})}),
  cardSale: (terminalId: string, reference: string, amount: number, currency: string, allowOffline = true) =>
    request<PaymentResult>(config.deviceServiceUrl, '/api/payments/' + terminalId + '/sale', {
      method: 'POST',
      body: JSON.stringify({ reference, amount, currency, allowOffline }),
    }),
  /** F055: push the terminal's store-and-forward queue to the processor. */
  syncOffline: (terminalId: string) =>
    request<{ synced: number; failed: number; remaining: number; items: Array<{ queueId: string; state: string; result?: PaymentResult }> }>(config.deviceServiceUrl, '/api/payments/' + terminalId + '/sync', { method: 'POST' }),
  /** F052/F053: card provider profiles known to the bridge. */
  paymentProviders: () => request<{ adapters: string[]; providers: Array<{ id: string; name: string; models: Array<{ range: string; connections: string[] }>; requires: string[] }> }>(config.deviceServiceUrl, '/api/payments/providers'),
  updateCustomerDisplay: (displayId: string, state: unknown) =>
    request<unknown>(config.deviceServiceUrl, '/api/customer-display/' + displayId, { method: 'PUT', body: JSON.stringify(state) }),
  sendKitchenOrder: (order: unknown) =>
    request<unknown>(config.deviceServiceUrl, '/api/kitchen/orders', { method: 'POST', body: JSON.stringify(order) }),
  /** Print a kitchen ticket on a specific kitchen printer, or let the bridge route by station when no id is given. */
  printKitchenTicket: (ticket: unknown, printerId?: string) =>
    printerId
      ? request<unknown>(config.deviceServiceUrl, '/api/kitchen-printers/' + printerId + '/print', { method: 'POST', body: JSON.stringify(ticket) })
      : request<unknown>(config.deviceServiceUrl, '/api/kitchen-printers/print', { method: 'POST', body: JSON.stringify({ ticket }) }),
  devicesOfType: (type: string) => request<BridgeDeviceConfig[]>(config.deviceServiceUrl, '/api/devices?type=' + encodeURIComponent(type)),
  saveDevice: (device: Partial<BridgeDeviceConfig> & { id: string }) =>
    request<BridgeDeviceConfig>(config.deviceServiceUrl, '/api/devices', { method: 'POST', body: JSON.stringify(device) }),
  discover: () => request<Record<string, unknown>>(config.deviceServiceUrl, '/api/devices/discover'),
  cardRefund: (terminalId: string, reference: string, amount: number, currency: string, originalReference?: string) =>
    request<PaymentResult>(config.deviceServiceUrl, '/api/payments/' + terminalId + '/refund', {
      method: 'POST',
      body: JSON.stringify({ reference, amount, currency, originalReference }),
    }),
}

export interface BridgeDeviceConfig {
  id: string
  name: string
  type: string
  driver: string
  enabled: boolean
  status?: string
  connection: { kind: string; host?: string; port?: number; path?: string; baudRate?:number; printerId?: string }
  settings?: Record<string, unknown>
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
