import { useEffect, useState } from 'react'
import { be, money, staffSessionFrom, type Row, type StaffSession } from '../lib/backend'
import type { BasketLine, Sale } from '../lib/basket'
import type { Bundle } from '../lib/store'
import { printReceipt } from '../lib/hardware'
import { canPrintA4, printInvoice } from '../lib/invoice'
import { Keypad, Modal, MoneyPad, Notice } from '../components/ui'

/** Misc product (F006): free-text name and price, sold under the business default tax group. */
export function MiscDialog({ currency, onDone, onClose }: { currency: string; onDone: (name: string, price: number) => void; onClose: () => void }) {
  const [name, setName] = useState('')
  const [price, setPrice] = useState(0)
  return (
    <Modal title="Misc item" onClose={onClose}>
      <input autoFocus placeholder="Item name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      <div className="pad-display">{money(price, currency)}</div>
      <MoneyPad minor={price} onChange={setPrice} onEnter={() => name.trim() && onDone(name.trim(), price)} />
    </Modal>
  )
}

/**
 * Manager override (F137): a manager approves an action the logged-in staff member's role does not allow,
 * with their PIN or swipe card. The approving session is returned; it is not stored as the till's staff session.
 */
export function ManagerOverrideDialog({ bundle, flag, action, forStaffId, onDone, onClose }: { bundle: Bundle; flag: string; action: string; forStaffId?: string; onDone: (s: StaffSession) => void; onClose: () => void }) {
  // The server checks the approver holds the permission and writes a manager.override audit entry (BL093).
  const override = { permission: flag, action, forStaffId }
  const [staff, setStaff] = useState<Row | null>(null)
  const [pin, setPin] = useState('')
  const [card, setCard] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const check = async (req: Promise<Row>) => {
    setBusy(true)
    setError('')
    try {
      const s = staffSessionFrom(await req)
      if (s.permissions[flag] !== true) throw new Error(s.staff.name + ' cannot approve this either')
      onDone(s)
    } catch (e) {
      setError((e as Error).message)
      setPin('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="Manager approval" onClose={onClose}>
      <p className="muted">Your role cannot {action}. A manager can approve it.</p>
      <Notice error={error} />
      {!staff ? (
        <>
          <div className="staff-grid small">
            {bundle.staff.map((s) => (
              <button key={s.id} onClick={() => setStaff(s)}>
                {s.name}
              </button>
            ))}
          </div>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault()
              if (card.trim()) void check(be.post<Row>('/v1/auth/staff-card', { cardNumber: card.trim(), override }, 'device'))
            }}
          >
            <input placeholder="or swipe manager card" value={card} onChange={(e) => setCard(e.target.value)} />
            <button className="secondary" disabled={busy || !card.trim()}>
              Approve
            </button>
          </form>
        </>
      ) : (
        <>
          <button className="link" onClick={() => setStaff(null)}>
            ← {staff.name}
          </button>
          <div className="pin-dots">
            {Array.from({ length: Math.max(4, pin.length) }).map((_, i) => (
              <span key={i} className={i < pin.length ? 'on' : ''} />
            ))}
          </div>
          <Keypad value={pin} maxLength={8} onChange={setPin} onEnter={() => pin.length >= 4 && void check(be.post<Row>('/v1/auth/staff-pin', { staffId: staff.id, pin, override }, 'device'))} />
        </>
      )}
      {busy && <p className="muted">Checking…</p>}
    </Modal>
  )
}

export interface MoveSpec {
  items?: Array<{ itemId: string; quantity: number }>
  covers?: number
}

/** Move / merge (F111): the whole order, or chosen items and quantities, plus covers to move. */
export function MoveDialog({ sale, onNext, onClose }: { sale: Sale; onNext: (m: MoveSpec) => void; onClose: () => void }) {
  const lines = sale.lines.filter((l) => l.itemId && !l.voided && l.quantity > 0)
  const [qty, setQty] = useState<Record<string, number>>({})
  const [covers, setCovers] = useState(0)
  const picked = Object.entries(qty).filter(([, q]) => q > 0)
  const bump = (l: BasketLine, d: number) => setQty({ ...qty, [l.itemId!]: Math.max(0, Math.min(l.quantity, (qty[l.itemId!] ?? 0) + d)) })
  return (
    <Modal
      title="Move or merge"
      onClose={onClose}
      wide
      footer={
        <>
          <button className="secondary big" onClick={() => onNext({})}>
            Move whole order
          </button>
          <button className="primary big" disabled={!picked.length} onClick={() => onNext({ items: picked.map(([itemId, quantity]) => ({ itemId, quantity })), covers })}>
            Move selected items
          </button>
        </>
      }
    >
      <p className="muted">Pick a table or tab next. If it is in use, the items are merged into it.</p>
      <ul className="pick-list">
        {lines.map((l) => (
          <li key={l.key}>
            <span>
              {l.quantity} × {l.name}
            </span>
            <span className="row">
              <button className="secondary" onClick={() => bump(l, -1)}>
                −
              </button>
              <strong>{qty[l.itemId!] ?? 0}</strong>
              <button className="secondary" onClick={() => bump(l, 1)}>
                +
              </button>
              <button className="link" onClick={() => setQty({ ...qty, [l.itemId!]: l.quantity })}>
                all
              </button>
            </span>
          </li>
        ))}
        {!lines.length && <li className="muted">Save or order the basket first.</li>}
      </ul>
      {(sale.covers ?? 0) > 0 && (
        <label>
          Covers to move with the items (of {sale.covers})
          <input type="number" min={0} max={sale.covers ?? 0} value={covers} onChange={(e) => setCovers(Math.max(0, Math.min(sale.covers ?? 0, Number(e.target.value) || 0)))} />
        </label>
      )}
    </Modal>
  )
}

/** Split the bill equally (F117): prints a bill showing each share; the pay screen then takes one share at a time. */
export function SplitBillDialog({ sale, total, currency, onDone, onClose }: { sale: Sale; total: number; currency: string; onDone: (ways: number) => void; onClose: () => void }) {
  const [ways, setWays] = useState(Math.max(2, sale.covers ?? 2))
  return (
    <Modal
      title="Split bill"
      onClose={onClose}
      footer={
        <button className="primary big" onClick={() => onDone(ways)}>
          Print split bill
        </button>
      }
    >
      <div className="stepper">
        <button className="secondary big" onClick={() => setWays(Math.max(2, ways - 1))}>
          −
        </button>
        <strong>{ways} ways</strong>
        <button className="secondary big" onClick={() => setWays(Math.min(50, ways + 1))}>
          +
        </button>
      </div>
      <p className="center">
        {money(Math.ceil(total / ways), currency)} each{sale.covers ? ' · ' + sale.covers + ' covers' : ''}
      </p>
    </Modal>
  )
}

/** Today's sales on this till with receipt reprint (F015). */
export function HistoryDialog({ bundle, onClose }: { bundle: Bundle; onClose: () => void }) {
  const currency = bundle.company.currency ?? 'GBP'
  const [list, setList] = useState<Row[] | null>(null)
  const [code, setCode] = useState('')
  const [detail, setDetail] = useState<Row | null>(null)
  const [msg, setMsg] = useState<{ ok?: string; error?: string }>({})

  useEffect(() => {
    const from = new Date()
    from.setHours(0, 0, 0, 0)
    be.get<{ items: Row[] }>('/v1/Transaction?status=completed,refunded&limit=100&deviceId=' + bundle.device.id + '&from=' + encodeURIComponent(from.toISOString()))
      .then((r) => setList(r.items))
      .catch((e: Error) => setMsg({ error: e.message }))
  }, [bundle.device.id])

  const open = (p: Promise<Row>) =>
    p.then((t) => {
      setDetail(t)
      setMsg({})
    }, (e: Error) => setMsg({ error: e.message }))

  const reprint = async () => {
    try {
      const r = await be.post<Row>('/v1/Transaction/' + detail!.id + '/print', { kind: 'receipt' })
      await printReceipt({ ...r, title: [r.title, 'REPRINT'].filter(Boolean).join(' - ') })
      setMsg({ ok: 'Receipt reprinted' })
    } catch (e) {
      setMsg({ error: (e as Error).message })
    }
  }

  // F101: A4 invoices from Windows / laptop tills only (not Android); the invoice number never goes on the receipt.
  const invoice = async () => {
    if (!canPrintA4()) return setMsg({ error: 'Print invoices from a Windows or laptop till, or from Back Office' })
    try {
      const inv = await be.post<Row>('/v1/Transaction/' + detail!.id + '/invoice', {})
      printInvoice(inv, currency)
      setMsg({ ok: 'Invoice ' + inv.number })
    } catch (e) {
      setMsg({ error: (e as Error).message })
    }
  }

  return (
    <Modal title={detail ? 'Receipt ' + detail.barcode : 'Transaction history'} onClose={onClose} wide>
      <Notice {...msg} />
      {detail ? (
        <>
          <button className="link" onClick={() => setDetail(null)}>
            ← Back to list
          </button>
          <ul className="pick-list">
            {(detail.items as Row[])
              .filter((i) => !i.parentItemId && i.status !== 'voided')
              .map((i) => (
                <li key={i.id}>
                  <span>
                    {Number(i.quantity)} × {i.name}
                  </span>
                  <span>{money(i.lineTotal, currency)}</span>
                </li>
              ))}
            <li>
              <strong>Total</strong>
              <strong>{money(detail.total, currency)}</strong>
            </li>
            {(detail.tenders as Row[] | undefined)?.map((t) => (
              <li key={t.id} className="muted">
                <span>{t.name}</span>
                <span>{money(t.amount, currency)}</span>
              </li>
            ))}
          </ul>
          <div className="row">
            <button className="primary big" onClick={() => void reprint()}>
              Reprint receipt
            </button>
            {detail.customerId && detail.total > 0 && canPrintA4() && (
              <button className="secondary big" onClick={() => void invoice()}>
                Invoice (A4)
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault()
              if (code.trim()) void open(be.get<Row>('/v1/Transaction/Barcode/' + encodeURIComponent(code.trim())))
            }}
          >
            <input placeholder="Scan or type a receipt code (any date)" value={code} onChange={(e) => setCode(e.target.value)} />
            <button className="secondary">Find</button>
          </form>
          <div className="list">
            {list?.map((t) => (
              <button key={t.id} onClick={() => void open(be.get<Row>('/v1/Transaction/' + t.id))}>
                <strong>
                  {t.barcode} · {money(t.total, currency)}
                </strong>
                <small>
                  {new Date(t.completedAt ?? t.createdAt).toLocaleTimeString()} · {t.staffName ?? ''} {t.tableName ? '· Table ' + t.tableName : ''}
                </small>
              </button>
            ))}
            {list && !list.length && <p className="muted">No sales on this till today.</p>}
            {!list && !msg.error && <p className="muted">Loading…</p>}
          </div>
        </>
      )}
    </Modal>
  )
}

/** Quick-add a product from the till (F082). */
export function AddProductDialog({ bundle, initialBarcode, onDone, onClose }: { bundle: Bundle; initialBarcode?: string; onDone: (p: Row) => void; onClose: () => void }) {
  const currency = bundle.company.currency ?? 'GBP'
  const [name, setName] = useState('')
  const [price, setPrice] = useState(0)
  const [categoryId, setCategoryId] = useState('')
  const [barcode, setBarcode] = useState(initialBarcode ?? '')
  const [variable, setVariable] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    setError('')
    try {
      onDone(await be.post<Row>('/v1/Product/FromTill', { name, salePrice: price, categoryId: categoryId || null, barcode: barcode || null, isVariablePrice: variable }))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title="Add product"
      onClose={onClose}
      footer={
        <button className="primary big" disabled={busy || !name.trim()} onClick={() => void save()}>
          Add and sell
        </button>
      }
    >
      <Notice error={error} />
      <input autoFocus placeholder="Product name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
      <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
        <option value="">No category</option>
        {bundle.categories.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <input placeholder="Barcode (optional)" value={barcode} onChange={(e) => setBarcode(e.target.value)} />
      <label className="check">
        <input type="checkbox" checked={variable} onChange={(e) => setVariable(e.target.checked)} /> Ask for the price each time
      </label>
      {!variable && (
        <>
          <div className="pad-display">{money(price, currency)}</div>
          <MoneyPad minor={price} onChange={setPrice} />
        </>
      )}
    </Modal>
  )
}

/** 86 board (F086): mark products unavailable at this location; they are blocked on every till here. */
export function AvailabilityDialog({ bundle, onChange, onClose }: { bundle: Bundle; onChange: (ids: string[]) => void; onClose: () => void }) {
  const [term, setTerm] = useState('')
  const [error, setError] = useState('')
  const off = new Set(bundle.unavailableProductIds ?? [])
  const t = term.trim().toLowerCase()
  const shown = bundle.products.filter((p) => p.sellOnTill !== false && (t ? String(p.name).toLowerCase().includes(t) : off.has(p.id))).slice(0, 60)
  const toggle = async (p: Row) => {
    const available = off.has(p.id)
    try {
      await be.put('/v1/ProductAvailability/' + p.id, { available })
      const next = new Set(off)
      if (available) next.delete(p.id)
      else next.add(p.id)
      onChange([...next])
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <Modal title="Item availability (86)" onClose={onClose} wide>
      <Notice error={error} />
      <input autoFocus placeholder="Search products to 86" value={term} onChange={(e) => setTerm(e.target.value)} />
      <ul className="pick-list">
        {shown.map((p) => (
          <li key={p.id}>
            <span>
              {p.name} {off.has(p.id) && <em className="tag bad">86</em>}
            </span>
            <button className={off.has(p.id) ? 'primary' : 'danger-outline'} onClick={() => void toggle(p)}>
              {off.has(p.id) ? 'Make available' : '86 it'}
            </button>
          </li>
        ))}
        {!shown.length && <li className="muted">{t ? 'No products match.' : "Nothing is 86'd. Search to find a product."}</li>}
      </ul>
    </Modal>
  )
}

/** Fire course (F088) and service stage (F112) for the current table. */
export function CoursesDialog({ bundle, sale, onFire, onStage, onClose }: { bundle: Bundle; sale: Sale; onFire: (courseId: string) => void; onStage: (stageId: string | null) => void; onClose: () => void }) {
  const courses = (bundle.courses ?? []).filter((c) => sale.lines.some((l) => l.courseId === c.id && !l.voided))
  const stages = bundle.serviceStages ?? []
  return (
    <Modal title="Courses and service" onClose={onClose} wide>
      <h3>Fire course</h3>
      <div className="menu-grid">
        {courses.map((c) => {
          const lines = sale.lines.filter((l) => l.courseId === c.id && !l.voided)
          const waiting = lines.filter((l) => l.ordered && !l.fired).length
          return (
            <button key={c.id} disabled={!waiting} onClick={() => onFire(c.id)}>
              {c.name}
              <small>{waiting ? waiting + ' to fire' : lines.some((l) => !l.ordered) ? 'order first' : 'fired'}</small>
            </button>
          )
        })}
        {!courses.length && <p className="muted">No items with a course on this order. Set courses on categories in Back Office.</p>}
      </div>
      <h3>Service stage</h3>
      <div className="menu-grid">
        {stages.map((s) => (
          <button key={s.id} className={sale.serviceStageId === s.id ? 'on' : ''} style={{ borderColor: s.colour || undefined }} onClick={() => onStage(s.id)}>
            {s.name}
            {s.alertMinutes ? <small>alert after {s.alertMinutes} min</small> : null}
          </button>
        ))}
        {sale.serviceStageId && <button onClick={() => onStage(null)}>Clear stage</button>}
        {!stages.length && <p className="muted">No service stages. Add them in Back Office.</p>}
      </div>
    </Modal>
  )
}

/** Explicit staff confirmation is required before adding an age-restricted item. */
export function AgeDialog({ product, age, sale, onDone, onClose }: { product: Row; age: number; sale:Sale; onDone: (ok: boolean) => void; onClose: () => void }) {
  const [dob,setDob]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const decide=async (result:'verified'|'declined')=>{
    setBusy(true)
    try {
      const r=await be.post<{ok:boolean}>('/v1/age-checks',{productId:product.id,saleRef:sale.id??sale.clientRef,customerId:sale.customer?.id,result,method:dob && result==='verified'?'dob':'visual',dateOfBirth:result==='verified'?dob||undefined:undefined})
      onDone(r.ok)
    } catch(e){setError((e as Error).message);setBusy(false)}
  }
  return <Modal title="Age verification" onClose={()=>{if(!busy)onClose()}}>
    <p>{product.name} requires a customer aged {age} or older. Check identification before approving.</p>
    <label>Date of birth (optional) <input type="date" value={dob} onChange={e=>setDob(e.target.value)} /></label>
    {error && <p role="alert">{error}</p>}
    <div className="menu-grid">
      <button disabled={busy} onClick={()=>void decide('declined')}>Decline sale</button>
      <button disabled={busy} onClick={()=>void decide('verified')}>{dob?'Check birth date':'Verify age'}</button>
    </div>
  </Modal>
}

export function VariantDialog({ group, price, unavailable, onPick, onClose }: { group: Row[]; price: (product: Row) => string; unavailable: Set<string>; onPick: (product: Row) => void; onClose: () => void }) {
  return <Modal title={group[0]?.variantGroupName ?? 'Choose variant'} onClose={onClose}>
    <div className="tile-grid">{group.map(product => <button key={product.id} className="tile product" disabled={unavailable.has(product.id)} onClick={() => onPick(product)}>
      <span className="tile-name">{product.variantName ?? product.name}</span>
      <span className="tile-price">{price(product)}</span>
    </button>)}</div>
  </Modal>
}
