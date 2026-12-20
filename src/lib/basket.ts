import { calculateBasket, roundMoney, type CalcLine, type CalcResult, type Discount, type TaxRateSnapshot } from './calc'
import type { Row } from './backend'
import type { Bundle } from './store'
import { activePriceBands, applyPromotions, bandPrice, localTime, type PriceBand, type PromoResult, type Promotion } from './promotions'

export type DiningOption = 'eat_in' | 'take_away' | 'delivery'

export interface LineOption {
  groupId: string
  optionId: string
  productId?: string
  name: string
  unitPrice: number
  taxRates: TaxRateSnapshot[]
  /** Server item id of the child line, when loaded from the server. */
  itemId?: string
}

export interface BasketLine {
  key: string
  /** Server transaction_items id once saved. */
  itemId?: string
  containerFee?:number
  productId?: string | null
  name: string
  quantity: number
  unitPrice: number
  priceIncTax: boolean
  taxRates: TaxRateSnapshot[]
  discount?: Discount | null
  options: LineOption[]
  notes?: string | null
  refundReasonId?: string | null
  originalItemId?: string | null
  /** Variable price products send their price. */
  variablePrice?: boolean
  ordered?: boolean
  voided?: boolean
  productType?: string
  /** Misc product (F006): custom name/price, no catalogue product. */
  misc?: boolean
  /** Product may be sold without tax on tax exempt sales (F030). */
  exemptable?: boolean
  courseId?: string | null
  fired?: boolean
}

export interface Sale {
  id?: string
  clientRef: string
  status: 'new' | 'open' | 'held' | 'ordered'
  barcode?: string
  ticketNumber?: string | null
  diningOption: DiningOption
  customer?: { id: string; name: string; customerTypeId?: string | null } | null
  tableId?: string | null
  tableName?: string | null
  tabNumber?: number | null
  tabName?: string | null
  covers?: number | null
  basketDiscount?: Discount | null
  lines: BasketLine[]
  /** Already paid on the server (partial tenders). */
  paid: number
  taxExempt?: boolean
  serviceChargeDisabled?: boolean
  serviceStageId?: string | null
  serviceStageAt?: string | null
  /** Highest age level verified for this sale (F087). */
  ageVerified?: number
  ageVerifiedAt?: number
  ageStaffId?: string
}

let seq = 0
export const newKey = () => 'l' + Date.now().toString(36) + (seq++).toString(36)

export function newSale(diningOption: DiningOption = 'eat_in'): Sale {
  return { clientRef: crypto.randomUUID(), status: 'new', diningOption, lines: [], paid: 0 }
}

export function taxRatesFor(bundle: Bundle, groupId: string | null | undefined): TaxRateSnapshot[] {
  if (!groupId) return []
  const g = bundle.taxGroups.find((x) => x.id === groupId)
  if (!g) return []
  return bundle.taxRates
    .filter((r) => (g.taxRateIds as string[]).includes(r.id))
    .map((r) => ({ id: r.id, name: r.name, percentage: Number(r.percentage) }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Same eat-in / eat-out rule as the server: eat out pricing applies off-premises or on eat-out devices. */
export function usesEatOut(bundle: Bundle, dining: DiningOption) {
  return dining !== 'eat_in' || bundle.device.priceMode === 'eat_out'
}

const nowLocal = (bundle: Bundle) => localTime(new Date(), bundle.company.timezone)

/** Price bands active on this till now (F025), same rules as the server. */
export function activeBands(bundle: Bundle) {
  return activePriceBands((bundle.priceBands ?? []) as PriceBand[], { now: nowLocal(bundle), locationId: bundle.location.id, deviceId: bundle.device.id, deviceGroup:bundle.device.deviceGroup })
}

/** Price, tax group and inc-tax flag for a product under the current dining option (and active price bands). */
export function productPricing(bundle: Bundle, p: Row, dining: DiningOption, bands = activeBands(bundle)) {
  const eatOut = usesEatOut(bundle, dining) && p.eatOutPrice !== null && p.eatOutPrice !== undefined
  const taxGroupId = (eatOut ? (p.eatOutTaxGroupId ?? p.saleTaxGroupId) : p.saleTaxGroupId) ?? null
  const base = (eatOut ? p.eatOutPrice : p.salePrice) as number
  const band = p.isVariablePrice ? null : bandPrice(bands, p.id, base, usesEatOut(bundle, dining))
  return {
    unitPrice: band ? band.price : base,
    priceIncTax: (eatOut ? p.isEatOutPriceIncTax : p.isSalePriceIncTax) as boolean,
    taxRates: taxRatesFor(bundle, taxGroupId),
    eatOut,
  }
}

/** Promotions on the basket (F021-F023), evaluated exactly like the server (same engine, same line order). */
export function promotionsFor(bundle: Bundle, sale: Sale): PromoResult {
  const live = sale.lines.filter((l) => !l.voided)
  return applyPromotions(
    live
      .filter((l) => !l.misc && !l.originalItemId && l.quantity > 0 && l.productId)
      .map((l) => ({
        key: l.key,
        productId: l.productId as string,
        categoryId: bundle.products.find((p) => p.id === l.productId)?.categoryId ?? null,
        quantity: l.quantity,
        unitPrice: l.unitPrice + l.options.reduce((s, o) => s + o.unitPrice, 0),
      })),
    (bundle.promotions ?? []) as Promotion[],
    { now: nowLocal(bundle), eatOut: usesEatOut(bundle, sale.diningOption), customerTypeId: sale.customer?.customerTypeId ?? null, locationId: bundle.location.id },
  )
}

/** Splits a line's promotion discount over the line and its options (same arithmetic as the server). */
function splitPromo(l: BasketLine, d: number): number[] {
  const weights = [l.unitPrice, ...l.options.map((o) => o.unitPrice)].map((u) => Math.max(0, u * l.quantity))
  const total = weights.reduce((a, b) => a + b, 0)
  let left = d
  return weights.map((w, k) => {
    const part = k === weights.length - 1 ? left : Math.min(left, Math.floor((d * w) / (total || 1)))
    left -= part
    return part
  })
}

export function calc(sale: Sale, promo?: PromoResult,postTax=false): CalcResult {
  const lines: CalcLine[] = []
  for (const l of sale.lines) {
    if (l.voided) continue
    // Tax exempt sales drop tax on exemptable lines only, like the server.
    const exempt = !!sale.taxExempt && !!l.exemptable
    const parts = splitPromo(l, promo?.discounts[l.key] ?? 0)
    lines.push({ key: l.key, quantity: l.quantity, unitPrice: l.unitPrice, priceIncTax: l.priceIncTax, taxRates: exempt ? [] : l.taxRates, discount: l.discount, nonDiscountable: l.quantity < 0, promoDiscount: parts[0] })
    l.options.forEach((o, i) =>
      lines.push({ key: l.key + ':' + i, quantity: l.quantity, unitPrice: o.unitPrice, priceIncTax: l.priceIncTax, taxRates: exempt ? [] : o.taxRates, nonDiscountable: l.quantity < 0, promoDiscount: parts[i + 1] }),
    )
  }
  return calculateBasket(lines, sale.basketDiscount,postTax)
}

/** Service charge (F115), same rule as the server: eat in, positive total, covers threshold met, not removed. */
export function serviceCharge(bundle: Bundle, sale: Sale, total: number): number {
  const pct = Number(bundle.company.serviceChargePercentage ?? 0)
  if (!pct || sale.serviceChargeDisabled || sale.diningOption !== 'eat_in' || total <= 0) return 0
  const threshold = Number(bundle.company.serviceChargeCoversThreshold ?? 0)
  if (threshold > 0 && (sale.covers ?? 0) < threshold) return 0
  return roundMoney((total * pct) / 100)
}

/** Basket calculation plus service charge: the amount actually due. */
export function totals(bundle: Bundle, sale: Sale) {
  const promo = promotionsFor(bundle, sale)
  const result = calc(sale, promo,bundle.company.postTaxDiscounts)
  const sc = serviceCharge(bundle, sale, result.total)
  const names = new Map(((bundle.promotions ?? []) as Promotion[]).map((p) => [p.id, p.name]))
  const linePromotion: Record<string, string> = {}
  for (const [key, id] of Object.entries(promo.lineDiscountPromotion)) linePromotion[key] = names.get(id) ?? 'Promotion'
  const containerFees=sale.lines.reduce((n,l)=>n+(l.voided?0:roundMoney(l.quantity*(l.containerFee??0))),0)
  return { result, containerFees,serviceCharge: sc, total: result.total + sc+containerFees, promotions: promo.applied, linePromotion }
}

/** Charged amount for a line incl. its options (after discounts). */
export function lineTotal(result: CalcResult, l: BasketLine): number {
  return result.lines.filter((r) => r.key === l.key || r.key.startsWith(l.key + ':')).reduce((s, r) => s + r.total, 0)
}

/** Body for POST/PUT /v1/Transaction (DraftInput). */
export function draftBody(sale: Sale, action?: 'save' | 'order' | 'hold') {
  return {
    clientRef: sale.id ? undefined : sale.clientRef,
    diningOption: sale.diningOption,
    customerId: sale.customer?.id ?? null,
    tableId: sale.tableId ?? null,
    tabNumber: sale.tabNumber ?? null,
    tabName: sale.tabName ?? null,
    covers: sale.covers ?? null,
    basketDiscount: sale.basketDiscount ?? null,
    taxExempt: !!sale.taxExempt,
    serviceChargeDisabled: !!sale.serviceChargeDisabled,
    action,
    lines: sale.lines
      .filter((l) => !l.voided)
      .map((l) =>
        l.itemId
          ? { id: l.itemId, quantity: l.quantity, discount: l.discount ?? null }
          : l.misc
            ? { quantity: l.quantity, notes: l.notes ?? null, discount: l.discount ?? null, misc: { name: l.name, unitPrice: l.unitPrice } }
            : {
              productId: l.originalItemId ? undefined : l.productId,
              quantity: l.quantity,
              unitPrice: l.variablePrice ? l.unitPrice : undefined,
              discount: l.discount ?? null,
              notes: l.notes ?? null,
              refundReasonId: l.refundReasonId ?? null,
              originalItemId: l.originalItemId ?? null,
              options: l.options.map((o) => ({ groupId: o.groupId, optionId: o.optionId })),
            },
      ),
  }
}

/** Converts a server transaction into the till's basket model. */
export function saleFromServer(t: Row): Sale {
  const items: Row[] = t.items ?? []
  const parents = items.filter((i) => !i.parentItemId)
  return {
    id: t.id,
    clientRef: t.clientRef ?? crypto.randomUUID(),
    status: t.status === 'open' ? 'open' : t.status === 'held' ? 'held' : t.status === 'ordered' ? 'ordered' : 'open',
    barcode: t.barcode,
    ticketNumber: t.ticketNumber,
    diningOption: t.diningOption,
    customer: t.customerId ? { id: t.customerId, customerTypeId:t.customerTypeId, name: (t.customerName ?? '').trim() || 'Customer' } : null,
    tableId: t.tableId,
    tableName: t.tableName,
    tabNumber: t.tabNumber,
    tabName: t.tabName,
    covers: t.covers,
    basketDiscount: t.basketDiscount,
    paid: t.paid ?? 0,
    taxExempt: !!t.taxExempt,
    serviceChargeDisabled: !!t.serviceChargeDisabled,
    serviceStageId: t.serviceStageId ?? null,
    serviceStageAt: t.serviceStageAt ?? null,
    lines: parents.map((p) => ({
      key: 'srv-' + p.id,
      itemId: p.id,containerFee:p.containerFee,
      productId: p.productId,
      name: p.name,
      quantity: Number(p.quantity),
      unitPrice: p.unitPrice,
      priceIncTax: p.priceIncTax,
      taxRates: p.taxRates ?? [],
      discount: p.discount,
      notes: p.notes,
      refundReasonId: p.refundReasonId,
      originalItemId: p.originalItemId,
      ordered: !!p.orderedAt,
      voided: p.status === 'voided',
      misc: !!p.isMisc,
      exemptable: !!p.taxExemptable,
      courseId: p.courseId ?? null,
      fired: !!p.firedAt,
      options: items
        .filter((c) => c.parentItemId === p.id && c.status === 'active')
        .map((c) => ({ groupId: c.mcGroupId, optionId: c.mcOptionId, name: c.name, unitPrice: c.unitPrice, taxRates: c.taxRates ?? [], itemId: c.id })),
    })),
  }
}

export const DISCOUNT_LABEL: Record<Discount['mode'], string> = {
  percentage: '% off',
  amount: 'Amount off',
  set_price: 'Set price',
  set_percentage: 'Set %',
}

export function describeDiscount(d: Discount, currency: string) {
  if (d.mode === 'percentage') return d.value + '% off'
  if (d.mode === 'set_percentage') return 'charge ' + d.value + '%'
  const v = new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(d.value / 100)
  return d.mode === 'amount' ? v + ' off' : 'price ' + v
}
