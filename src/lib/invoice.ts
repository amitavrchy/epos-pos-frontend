import { money, type Row } from './backend'

/** A4 printing is for laptops and desktops (F101: not Android tills). */
export const canPrintA4 = () => window.matchMedia('(pointer:fine)').matches && !/Android/i.test(navigator.userAgent)

/** Builds a print-only A4 invoice from server data and opens the browser print dialog. */
export function printInvoice(inv: Row, currency: string) {
  const m = (v: number) => money(v, currency)
  const node = document.createElement('article')
  node.id = 'invoice-print'
  const add = (parent: HTMLElement, tag: string, text = '', cls = '') => {
    const el = document.createElement(tag)
    el.textContent = text
    if (cls) el.className = cls
    parent.appendChild(el)
    return el
  }
  const style = document.createElement('style')
  style.textContent = `@page{size:A4;margin:18mm}
#invoice-print{display:none}
@media print{body> :not(#invoice-print){display:none!important}#invoice-print{display:block;color:#000;background:#fff;font:11pt/1.4 system-ui,sans-serif}
#invoice-print h1{font-size:20pt;margin:0 0 4mm}#invoice-print table{width:100%;border-collapse:collapse;margin:6mm 0}
#invoice-print th,#invoice-print td{border-bottom:1px solid #ccc;padding:2mm;text-align:left}#invoice-print .num{text-align:right}
#invoice-print .cols{display:flex;justify-content:space-between;gap:10mm}#invoice-print .total td{font-weight:700;border-top:2px solid #000}}`
  node.appendChild(style)
  const b = inv.business ?? {}
  const c = inv.customer ?? {}
  const addr = c.address ?? {}
  add(node, 'h1', 'Invoice ' + inv.number)
  const cols = add(node, 'div', '', 'cols')
  const from = add(cols, 'div')
  for (const l of [b.name, b.address1, b.address2, b.town, b.postCode, b.phone, b.email, b.taxNumber ? 'Tax no. ' + b.taxNumber : '']) if (l) add(from, 'div', String(l))
  const to = add(cols, 'div')
  add(to, 'strong', 'Bill to')
  for (const l of [c.businessName, [c.title, c.forename, c.surname].filter(Boolean).join(' '), addr.line1 ?? addr.address1, addr.town, addr.postCode, c.emailAddress]) if (l) add(to, 'div', String(l))
  const meta = add(cols, 'div')
  add(meta, 'div', 'Issued ' + new Date(inv.issuedAt).toLocaleDateString())
  add(meta, 'div', 'Due ' + new Date(inv.dueAt).toLocaleDateString())
  add(meta, 'div', 'Sale ' + new Date(inv.sale?.completedAt).toLocaleDateString())
  const table = add(node, 'table')
  const head = add(add(table, 'thead'), 'tr')
  for (const h of ['Item', 'Qty', 'Unit price', 'Tax', 'Amount']) add(head, 'th', h, h === 'Item' ? '' : 'num')
  const body = add(table, 'tbody')
  for (const it of inv.items ?? []) {
    const tr = add(body, 'tr')
    add(tr, 'td', it.name)
    add(tr, 'td', String(it.quantity), 'num')
    add(tr, 'td', m(it.unitPrice), 'num')
    add(tr, 'td', m(it.taxAmount), 'num')
    add(tr, 'td', m(it.lineTotal), 'num')
  }
  const foot = add(table, 'tfoot')
  const row = (label: string, value: number, cls = '') => {
    const tr = add(foot, 'tr', '', cls)
    add(tr, 'td', label).setAttribute('colspan', '4')
    add(tr, 'td', m(value), 'num')
  }
  for (const t of inv.taxBreakdown ?? []) row(t.label, t.amount)
  if (inv.sale?.discountTotal) row('Discounts', -inv.sale.discountTotal)
  if (inv.sale?.serviceCharge) row('Service charge', inv.sale.serviceCharge)
  row('Total', inv.sale?.total ?? 0, 'total')
  for (const t of inv.tenders ?? []) row('Paid · ' + t.name, t.amount)
  row(inv.amountDue > 0 ? 'Amount due (on account)' : 'Amount due', inv.amountDue ?? 0, 'total')
  if (inv.notes) add(node, 'p', String(inv.notes))
  document.body.appendChild(node)
  try {
    window.print()
  } finally {
    node.remove()
  }
}

