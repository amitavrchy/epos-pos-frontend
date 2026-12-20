import { useEffect, useState } from 'react'
import { be, money, type Row } from '../lib/backend'
import type { Discount, DiscountMode } from '../lib/calc'
import { DISCOUNT_LABEL, taxRatesFor, type LineOption } from '../lib/basket'
import type { Bundle } from '../lib/store'
import { Keypad, Modal, MoneyPad, Notice } from '../components/ui'

/** Multiple choice (modifier) popup (F075, BL040): enforces min/max per group. */
export function ModifierDialog({ bundle, product, eatOut, onDone, onClose }: { bundle: Bundle; product: Row; eatOut: boolean; onDone: (opts: LineOption[]) => void; onClose: () => void }) {
  const groups = (product.multipleChoiceGroupIds as string[]).map((id) => bundle.multipleChoiceGroups.find((g) => g.id === id)).filter((g): g is Row => !!g)
  const [picked, setPicked] = useState<Record<string, string[]>>({})
  const toggle = (g: Row, optionId: string) => {
    const cur = picked[g.id] ?? []
    if (cur.includes(optionId)) return setPicked({ ...picked, [g.id]: cur.filter((x) => x !== optionId) })
    if (g.maxSelection === 1) return setPicked({ ...picked, [g.id]: [optionId] })
    if (cur.length >= g.maxSelection) return
    setPicked({ ...picked, [g.id]: [...cur, optionId] })
  }
  const missing = groups.filter((g) => (picked[g.id]?.length ?? 0) < g.minSelection)
  const done = () => {
    const out: LineOption[] = []
    for (const g of groups)
      for (const oid of picked[g.id] ?? []) {
        const o = (g.options as Row[]).find((x) => x.id === oid)!
        const op = o.productId ? bundle.products.find((p) => p.id === o.productId) : undefined
        out.push({
          groupId: g.id,
          optionId: o.id, productId:o.productId,
          name: o.name,
          unitPrice: eatOut && Number.isInteger(o.eatOutPrice) ? o.eatOutPrice : (o.salePrice ?? 0),
          taxRates: taxRatesFor(bundle, op?.saleTaxGroupId ?? product.saleTaxGroupId),
        })
      }
    onDone(out)
  }
  return (
    <Modal
      title={product.name}
      onClose={onClose}
      wide
      footer={
        <button className="primary big" disabled={missing.length > 0} onClick={done}>
          {missing.length ? 'Choose ' + missing[0].name : 'Add to basket'}
        </button>
      }
    >
      {groups.map((g) => (
        <section key={g.id} className="mc-group">
          <h3>
            {g.name}{' '}
            <small className="muted">
              {g.minSelection === g.maxSelection ? 'choose ' + g.minSelection : 'choose ' + g.minSelection + '–' + g.maxSelection}
            </small>
          </h3>
          <div className="option-grid">
            {(g.options as Row[]).map((o) => (
              <button key={o.id} className={(picked[g.id] ?? []).includes(o.id) ? 'on' : ''} onClick={() => toggle(g, o.id)}>
                {o.name}
                {o.salePrice ? <small>+{money(eatOut && Number.isInteger(o.eatOutPrice) ? o.eatOutPrice : o.salePrice, bundle.company.currency)}</small> : null}
              </button>
            ))}
          </div>
        </section>
      ))}
    </Modal>
  )
}

/** Variable price prompt (BL037). */
export function PriceDialog({ title, currency, onDone, onClose }: { title: string; currency: string; onDone: (minor: number) => void; onClose: () => void }) {
  const [v, setV] = useState(0)
  return (
    <Modal title={title} onClose={onClose}>
      <div className="pad-display">{money(v, currency)}</div>
      <MoneyPad minor={v} onChange={setV} onEnter={() => onDone(v)} />
    </Modal>
  )
}

export function QuantityDialog({ current, decimal, onDone, onClose }: { current: number; decimal: boolean; onDone: (q: number) => void; onClose: () => void }) {
  const [v, setV] = useState('')
  const q = Number(v)
  return (
    <Modal title="Quantity" onClose={onClose}>
      <div className="pad-display">{v || String(current)}</div>
      <Keypad value={v} decimal={decimal} onChange={setV} onEnter={() => v && q > 0 && onDone(q)} />
    </Modal>
  )
}

/** Line note with predefined notes (F076) shown as quick buttons. */
export function NoteDialog({ initial, presets = [], onDone, onClose }: { initial: string; presets?: string[]; onDone: (n: string) => void; onClose: () => void }) {
  const [v, setV] = useState(initial)
  const toggle = (p: string) => {
    const parts = v.split(',').map((x) => x.trim()).filter(Boolean)
    setV((parts.includes(p) ? parts.filter((x) => x !== p) : [...parts, p]).join(', '))
  }
  return (
    <Modal
      title="Line note"
      onClose={onClose}
      footer={
        <button className="primary big" onClick={() => onDone(v.trim())}>
          Save note
        </button>
      }
    >
      {presets.length > 0 && (
        <div className="chip-row">
          {presets.map((p) => (
            <button key={p} type="button" className={'chip' + (v.split(',').map((x) => x.trim()).includes(p) ? ' on' : '')} onClick={() => toggle(p)}>
              {p}
            </button>
          ))}
        </div>
      )}
      <textarea autoFocus value={v} maxLength={300} onChange={(e) => setV(e.target.value)} placeholder="e.g. no onions" />
    </Modal>
  )
}

/** Item or basket discount (F019, BL012-BL014). */
export function DiscountDialog({ bundle, target, current, onDone, onClose }: { bundle: Bundle; target: string; current?: Discount | null; onDone: (d: Discount | null) => void; onClose: () => void }) {
  const [mode, setMode] = useState<DiscountMode>(current?.mode ?? 'percentage')
  const [value, setValue] = useState(current ? String(current.mode === 'amount' || current.mode === 'set_price' ? current.value : current.value) : '')
  const [reasonId, setReasonId] = useState<string>(current?.reasonId ?? '')
  const isMoney = mode === 'amount' || mode === 'set_price'
  const numeric = isMoney ? Number(value || 0) : Number(value || 0)
  const valid = value !== '' && (isMoney || numeric <= 100)
  const pickReason = (r: Row) => {
    setReasonId(r.id)
    if (r.defaultPercentage != null) {
      setMode('percentage')
      setValue(String(r.defaultPercentage))
    }
  }
  return (
    <Modal
      title={'Discount: ' + target}
      onClose={onClose}
      wide
      footer={
        <>
          {current && (
            <button className="danger-outline big" onClick={() => onDone(null)}>
              Remove discount
            </button>
          )}
          <button className="primary big" disabled={!valid} onClick={() => onDone({ mode, value: numeric, reasonId: reasonId || null })}>
            Apply
          </button>
        </>
      }
    >
      <div className="two-col">
        <div>
          <div className="segmented full">
            {(Object.keys(DISCOUNT_LABEL) as DiscountMode[]).map((m) => (
              <button
                key={m}
                className={mode === m ? 'on' : ''}
                onClick={() => {
                  setMode(m)
                  setValue('')
                }}
              >
                {DISCOUNT_LABEL[m]}
              </button>
            ))}
          </div>
          <div className="pad-display">{isMoney ? money(numeric, bundle.company.currency) : (value || '0') + '%'}</div>
          {isMoney ? <MoneyPad minor={numeric} onChange={(n) => setValue(n ? String(n) : '')} /> : <Keypad value={value} decimal onChange={setValue} maxLength={6} />}
        </div>
        <div>
          <h3>Reason</h3>
          <div className="reason-list">
            {bundle.discountReasons.map((r) => (
              <button key={r.id} className={reasonId === r.id ? 'on' : ''} onClick={() => pickReason(r)}>
                {r.name}
                {r.defaultPercentage != null && <small>{r.defaultPercentage}%</small>}
              </button>
            ))}
            {!bundle.discountReasons.length && <p className="muted">No discount reasons set up.</p>}
          </div>
        </div>
      </div>
    </Modal>
  )
}

/** Refund reason picker (BL006). */
export function ReasonDialog({ title, reasons, onDone, onClose }: { title: string; reasons: Row[]; onDone: (r: Row) => void; onClose: () => void }) {
  return (
    <Modal title={title} onClose={onClose}>
      <div className="reason-list">
        {reasons.map((r) => (
          <button key={r.id} onClick={() => onDone(r)}>
            {r.name}
            {r.returnToStock !== undefined && <small>{r.returnToStock ? 'returns to stock' : 'no stock return'}</small>}
          </button>
        ))}
        {!reasons.length && <p className="muted">No reasons set up in Back Office.</p>}
      </div>
    </Modal>
  )
}

const customerName = (c: Row) => [c.forename, c.surname].filter(Boolean).join(' ') || c.businessName || c.emailAddress || 'Customer'

/** Attach a customer to the sale (F097), with quick add. */
export function CustomerDialog({ onDone, onClose, canRemove }: { onDone: (c: { id: string; name: string; customerTypeId?:string } | null) => void; onClose: () => void; canRemove: boolean }) {
  const [search, setSearch] = useState('')
  const [list, setList] = useState<Row[]>([])
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState({ forename: '', surname: '', emailAddress: '', contactNumber: '' })
  const [error, setError] = useState('')
  useEffect(() => {
    const t = setTimeout(() => {
      be.get<Row[]>('/v1/Customer?limit=50' + (search ? '&search=' + encodeURIComponent(search) : ''))
        .then(setList)
        .catch((e: Error) => setError(e.message))
    }, 250)
    return () => clearTimeout(t)
  }, [search])
  const create = async () => {
    try {
      const c = await be.post<Row>('/v1/Customer', Object.fromEntries(Object.entries(form).filter(([, v]) => v.trim())))
      onDone({id:c.id,name:customerName(c),customerTypeId:c.customerTypeId})
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <Modal
      title="Customer"
      onClose={onClose}
      wide
      footer={
        <>
          {canRemove && (
            <button className="danger-outline big" onClick={() => onDone(null)}>
              Remove customer
            </button>
          )}
          {adding ? (
            <button className="primary big" onClick={() => void create()}>
              Save customer
            </button>
          ) : (
            <button className="secondary big" onClick={() => setAdding(true)}>
              + New customer
            </button>
          )}
        </>
      }
    >
      <Notice error={error} />
      {adding ? (
        <div className="form-grid">
          {(
            [
              ['forename', 'First name'],
              ['surname', 'Last name'],
              ['emailAddress', 'Email'],
              ['contactNumber', 'Phone'],
            ] as const
          ).map(([k, l]) => (
            <label key={k}>
              {l}
              <input value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
            </label>
          ))}
        </div>
      ) : (
        <>
          <input className="search" autoFocus placeholder="Search name, email, phone or card" value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="list">
            {list.map((c) => (
              <button key={c.id} onClick={() => onDone({id:c.id,name:customerName(c),customerTypeId:c.customerTypeId})}>
                <strong>{customerName(c)}</strong>
                <small>{[c.emailAddress, c.contactNumber].filter(Boolean).join(' · ')}</small>
              </button>
            ))}
            {!list.length && <p className="muted">No customers found.</p>}
          </div>
        </>
      )}
    </Modal>
  )
}

/** Refund with receipt (F010, BL007): look up the receipt barcode and choose quantities to refund. */
export function ReceiptRefundDialog({
  bundle,
  onDone,
  onClose,
}: {
  bundle: Bundle
  onDone: (lines: Array<{ item: Row; quantity: number; reason: Row }>, original: Row) => void
  onClose: () => void
}) {
  const [code, setCode] = useState('')
  const [txn, setTxn] = useState<Row | null>(null)
  const [qty, setQty] = useState<Record<string, number>>({})
  const [reasonId, setReasonId] = useState('')
  const [error, setError] = useState('')
  const lookup = async (e?: React.FormEvent) => {
    e?.preventDefault()
    setError('')
    try {
      const t = await be.get<Row>('/v1/Transaction/Barcode/' + encodeURIComponent(code.trim()))
      if (t.status !== 'completed') throw new Error('That transaction is ' + t.status + ', not completed')
      setTxn(t)
      setQty({})
    } catch (err) {
      setError((err as Error).message)
    }
  }
  const items: Row[] = txn ? (txn.items as Row[]).filter((i) => i.refundableQuantity > 0) : []
  const chosen = items.filter((i) => (qty[i.id] ?? 0) > 0)
  const reason = bundle.refundReasons.find((r) => r.id === reasonId)
  return (
    <Modal
      title="Refund with receipt"
      onClose={onClose}
      wide
      footer={
        txn && (
          <button className="primary big" disabled={!chosen.length || !reason} onClick={() => onDone(chosen.map((i) => ({ item: i, quantity: qty[i.id], reason: reason! })), txn)}>
            {reason ? 'Add ' + chosen.length + ' line(s) to refund' : 'Choose a refund reason'}
          </button>
        )
      }
    >
      <Notice error={error} />
      <form className="row" onSubmit={(e) => void lookup(e)}>
        <input className="search" autoFocus placeholder="Scan or type the receipt code (e.g. RECB…)" value={code} onChange={(e) => setCode(e.target.value)} />
        <button className="secondary big">Find</button>
      </form>
      {txn && (
        <>
          <p className="muted">
            {txn.barcode} · {new Date(txn.completedAt).toLocaleString()} · {money(txn.total, bundle.company.currency)}
          </p>
          <table className="refund-table">
            <tbody>
              {items.map((i) => (
                <tr key={i.id}>
                  <td>{i.name}</td>
                  <td className="muted">{i.refundableQuantity} refundable</td>
                  <td className="qty-stepper">
                    <button onClick={() => setQty({ ...qty, [i.id]: Math.max(0, (qty[i.id] ?? 0) - 1) })}>−</button>
                    <span>{qty[i.id] ?? 0}</span>
                    <button onClick={() => setQty({ ...qty, [i.id]: Math.min(i.refundableQuantity, (qty[i.id] ?? 0) + 1) })}>+</button>
                  </td>
                </tr>
              ))}
              {!items.length && (
                <tr>
                  <td className="muted">Everything on this receipt has already been refunded.</td>
                </tr>
              )}
            </tbody>
          </table>
          <h3>Reason</h3>
          <div className="reason-list inline">
            {bundle.refundReasons.map((r) => (
              <button key={r.id} className={reasonId === r.id ? 'on' : ''} onClick={() => setReasonId(r.id)}>
                {r.name}
              </button>
            ))}
          </div>
        </>
      )}
    </Modal>
  )
}
