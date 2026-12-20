import { deviceApi } from './api'
import type { Row } from './backend'
import { calc, lineTotal, totals, type Sale } from './basket'
import type { Bundle } from './store'

/**
 * Which device-bridge devices this till uses. Stored per terminal (Till settings > Hardware).
 * Defaults match the bridge's virtual devices; real hardware has not been verified.
 */
export interface HardwareSettings {
  receiptPrinterId: string
  drawerId: string
  storeForward:boolean
  terminalId: string
  customerDisplayId: string
  autoPrintReceipt: boolean
  scaleId:string
  poleId:string
  poleEnabled:boolean
  displayEnabled:boolean
  darkDisplay:boolean
  clock24:boolean
  tipScreen:boolean
  receiptScreen:boolean
  eodTotals:boolean
  eodCash:boolean
  eodTenders:boolean
}

const KEY = 'pos.hardware'
const DEFAULTS: HardwareSettings = {storeForward:false,eodTotals:true,eodCash:true,eodTenders:true,scaleId:'scale-1',poleId:'pole-1',poleEnabled:false,displayEnabled:true,darkDisplay:false,clock24:true,tipScreen:false,receiptScreen:false, receiptPrinterId: 'receipt-1', drawerId: 'drawer-1', terminalId: 'terminal-1', customerDisplayId: 'customer-screen-1', autoPrintReceipt: true }

export function hardware(): HardwareSettings {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<HardwareSettings>) }
  } catch {
    return DEFAULTS
  }
}

export function saveHardware(h: HardwareSettings) {
  localStorage.setItem(KEY, JSON.stringify(h))
}

export async function printReceipt(receipt: unknown) {
  await deviceApi.printReceipt(hardware().receiptPrinterId, receipt)
}

export async function openDrawer(reason: string) {
  await deviceApi.openDrawer(hardware().drawerId, reason)
}

const major = (n: number) => Math.round(n) / 100

/** Pushes the basket to the customer-facing screen (best effort; ignored when the bridge is offline). */
export function showOnCustomerDisplay(sale: Sale | null, currency: string, mode?: 'idle' | 'cart' | 'payment' | 'thank-you', bundle?: Bundle, operator?:string) {
  const h=hardware()
  const id=h.customerDisplayId
  const meta={poleId:h.poleEnabled?h.poleId:null,businessName:bundle?.company.name,operator}
  if(!h.displayEnabled && !h.poleEnabled)return
  if (!sale || (!sale.lines.length && !mode)) {
    void deviceApi.updateCustomerDisplay(id, { ...meta, mode: mode ?? 'idle', items: [], total: 0, currency }).catch(() => undefined)
    return
  }
  const t = bundle ? totals(bundle, sale) : null
  const r = t ? t.result : calc(sale)
  void deviceApi
    .updateCustomerDisplay(id, {
      ...meta,mode: mode ?? 'cart',
      currency,
      items: sale.lines.filter((l) => !l.voided).map((l) => ({ name: l.name, quantity: l.quantity, unitPrice: major(l.unitPrice), total: major(lineTotal(r, l)) })),
      subtotal: major(r.subtotal),
      tax: major(r.taxTotal),
      total: major((t ? t.total : r.total) - sale.paid),
    })
    .catch(() => undefined)
}

/**
 * Prints kitchen/bar tickets produced by an Order (F108, F119, F175). Tickets are routed to the order printers
 * configured for each order channel (copies per channel). Without configured printers the bridge routes by station.
 * Tickets are also posted to the bridge's kitchen order board so kitchen display screens show them.
 */
export async function printOrderTickets(tickets: Row[], bundle: Bundle): Promise<string[]> {
  const problems: string[] = []
  if (bundle.device.printOrderTickets === false) return problems
  const printers = bundle.printers.filter((p) => p.role === 'order' && p.isEnabled !== false && (!p.deviceId || p.deviceId === bundle.device.id))
  for (const t of tickets) {
    const payload = t.payload as Row
    const targets = printers.flatMap((p) => ((p.channels as Row[]) ?? []).filter((c) => c.channelId === t.channelId).map((c) => ({ printer: p, copies: Number(c.copies) || 1 })))
    try {
      if (!targets.length) await deviceApi.printKitchenTicket({ ...payload, station: String(payload.station ?? 'kitchen').toLowerCase() })
      for (const { printer, copies } of targets) {
        for (let i = 0; i < copies; i++) await deviceApi.printKitchenTicket(payload, printer.bridgeDeviceId || undefined)
      }
    } catch (e) {
      problems.push((t.channelName ?? 'Order') + ' ticket: ' + (e as Error).message)
    }
    const station = String(payload.station ?? 'kitchen').toLowerCase()
    const isVoid = payload.type === 'void'
    await deviceApi
      .sendKitchenOrder({
        id: t.id,
        orderNumber: payload.orderNumber,
        serviceType: payload.serviceType,
        table: payload.table,
        staff: payload.staff,
        notes: isVoid ? 'VOID - remove these items' : undefined,
        priority: isVoid ? 1 : undefined,
        items: (payload.items as Row[]).map((i, n) => ({ id: t.id + '-' + n, name: i.name, quantity: i.quantity, modifiers: i.modifiers, note: i.note, station, voided: isVoid || undefined })),
      })
      .catch(() => undefined)
  }
  return problems
}

/** Minimal receipt built on the till, used when a sale completes offline (server receipt unavailable). */
export function localReceipt(bundle: Bundle, sale: Sale, staffName: string, tenders: Array<{ name: string; amount: number }>, change: number) {
  const t = totals(bundle, sale)
  const r = t.result
  const c = bundle.company
  const symbol = new Intl.NumberFormat('en-GB', { style: 'currency', currency: c.currency ?? 'GBP' }).formatToParts(0).find((p) => p.type === 'currency')?.value ?? ''
  return {
    header: { businessName: c.name, addressLines: [c.address1, c.address2, c.town, c.postcode].filter(Boolean), phone: c.phone ?? undefined, taxNumber: c.taxNumber ?? undefined },
    title: 'RECEIPT (offline)',
    receiptNumber: sale.clientRef.slice(0, 8).toUpperCase(),
    staff: staffName,
    dateTime: new Date().toLocaleString(),
    items: sale.lines.filter((l) => !l.voided).map((l) => ({ name: l.name, quantity: l.quantity, unitPrice: major(l.unitPrice), total: major(lineTotal(r, l)), modifiers: l.options.map((o) => o.name) })),
    subtotal: major(r.subtotal),
    discounts: [
      ...t.promotions.map((p) => ({ name: p.name + (p.times > 1 ? ' x' + p.times : ''), amount: major(p.amount) })),
      ...(r.discountTotal - t.promotions.reduce((s, p) => s + p.amount, 0) > 0 ? [{ name: 'Discounts', amount: major(r.discountTotal - t.promotions.reduce((s, p) => s + p.amount, 0)) }] : []),
    ],
    serviceCharge: t.serviceCharge ? major(t.serviceCharge) : undefined,
    taxes: r.taxes.map((t) => ({ name: t.name, rate: t.percentage, amount: major(t.tax) })),
    total: major(t.total),
    payments: tenders.map((t) => ({ method: t.name, amount: major(t.amount) })),
    change: change ? major(change) : undefined,
    footerLines: [...(t.containerFees?['Container deposits '+major(t.containerFees).toFixed(2)]:[]),'Saved offline - will sync when the connection returns'],
    currencySymbol: symbol,
  }
}
