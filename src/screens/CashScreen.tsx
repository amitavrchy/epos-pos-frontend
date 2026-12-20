import { useEffect, useState } from 'react'
import { be, money, type Row, type StaffSession } from '../lib/backend'
import type { Bundle } from '../lib/store'
import { hardware,openDrawer, printReceipt } from '../lib/hardware'
import { Modal, MoneyPad, Notice } from '../components/ui'

const can = (s: StaffSession, flag: string) => s.permissions?.[flag] === true

/** Opening float prompt (F038, BL025): shown when the previous End of Day was completed. */
export function FloatPrompt({ bundle, onOpened, onLogout }: { bundle: Bundle; onOpened: () => void; onLogout: () => void }) {
  const [float, setFloat] = useState(0)
  const [error, setError] = useState('')
  const open = async () => {
    try {
      await be.post('/v1/end-of-day/' + bundle.device.id + '/open', { float })
      await openDrawer('opening float').catch(() => undefined)
      onOpened()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <div className="login-screen">
      <div className="login-card">
        <h1>Opening float</h1>
        <p className="muted">Count the cash in the drawer to start the day on {bundle.device.name}.</p>
        <Notice error={error} />
        <div className="pad-display">{money(float, bundle.company.currency)}</div>
        <MoneyPad minor={float} onChange={setFloat} onEnter={() => void open()} />
        <button className="primary big wide" onClick={() => void open()}>
          Start day
        </button>
        <button className="link" onClick={onLogout}>
          Log out
        </button>
      </div>
    </div>
  )
}

type Mode = 'menu' | 'no_sale' | 'petty_cash' | 'float_adjust' | 'lottery' | 'eod'

/** Cash management (F035, F038, F039): No Sale, petty cash, float adjustments and End of Day. */
export function CashScreen({ bundle, staff, onClose, onClosedDay }: { bundle: Bundle; staff: StaffSession; onClose: () => void; onClosedDay: () => void }) {
  const [mode, setMode] = useState<Mode>('menu')
  const [msg, setMsg] = useState<{ ok?: string; error?: string }>({})
  const done = (ok: string) => {
    setMsg({ ok })
    setMode('menu')
  }
  const items: Array<{ mode: Mode; label: string; flag: string }> = [
    { mode: 'no_sale', label: 'No sale', flag: 'canUseNoSale' },
    { mode: 'petty_cash', label: 'Petty cash', flag: 'canUsePettyCash' },
    { mode: 'float_adjust', label: 'Float adjustment', flag: 'canAdjustFloat' },
    { mode: 'lottery', label: 'Lottery payout', flag: 'canUsePayouts' },
    { mode: 'eod', label: 'End of day', flag: 'canRunEndOfDay' },
  ]
  if (mode === 'eod') return <EndOfDay bundle={bundle} staff={staff} onBack={() => setMode('menu')} onClosed={onClosedDay} />
  return (
    <Modal title="Cash management" onClose={onClose} wide>
      <Notice {...msg} />
      {mode === 'menu' ? (
        <div className="menu-grid">
          {items.map((i) => (
            <button key={i.mode} disabled={!can(staff, i.flag) && !(i.flag === 'canAdjustFloat' && can(staff, 'isAdminOnTill'))} onClick={() => { setMsg({}); setMode(i.mode) }}>
              {i.label}
              {!can(staff, i.flag) && <small>not permitted</small>}
            </button>
          ))}
        </div>
      ) : mode === 'lottery' ? (
        <LotteryPayout bundle={bundle} onDone={done} onBack={() => setMode('menu')} />
      ) : (
        <Movement bundle={bundle} kind={mode} onDone={done} onBack={() => setMode('menu')} />
      )}
    </Modal>
  )
}

/** F047 lottery prize payout from the drawer: needs the Lottery app at this location; each ticket pays once. */
function LotteryPayout({ bundle, onDone, onBack }: { bundle: Bundle; onDone: (msg: string) => void; onBack: () => void }) {
  const [amount, setAmount] = useState(0)
  const [ticket, setTicket] = useState('')
  const [error, setError] = useState('')
  const currency = bundle.company.currency
  const submit = async () => {
    setError('')
    try {
      await be.post('/v1/end-of-day/' + bundle.device.id + '/lottery-payout', { amount, ticket: ticket.trim() })
      await openDrawer('lottery payout').catch(() => undefined)
      onDone('Lottery payout of ' + money(amount, currency) + ' recorded for ticket ' + ticket.trim())
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <div className="two-col">
      <div>
        <button className="link" onClick={onBack}>
          ← Back
        </button>
        <Notice error={error} />
        <div className="pad-display">{money(amount, currency)}</div>
        <MoneyPad minor={amount} onChange={setAmount} />
      </div>
      <div>
        <h3>Winning ticket</h3>
        <label>
          Scan or type the ticket reference
          <input autoFocus value={ticket} maxLength={40} onChange={(e) => setTicket(e.target.value)} />
        </label>
        <p className="muted">Validate the win on the lottery terminal first. The payout is taken from the drawer and shown on the End of Day report.</p>
        <button className="primary big wide" disabled={amount <= 0 || ticket.trim().length < 4} onClick={() => void submit()}>
          Pay prize
        </button>
      </div>
    </div>
  )
}

function Movement({ bundle, kind, onDone, onBack }: { bundle: Bundle; kind: 'no_sale' | 'petty_cash' | 'float_adjust'; onDone: (msg: string) => void; onBack: () => void }) {
  const [amount, setAmount] = useState(0)
  const [direction, setDirection] = useState<'in' | 'out'>(kind === 'petty_cash' ? 'out' : 'in')
  const [reasonId, setReasonId] = useState('')
  const [error, setError] = useState('')
  const reasons = bundle.cashReasons.filter((r) => r.kind === kind)
  const currency = bundle.company.currency
  const submit = async () => {
    setError('')
    try {
      const path = '/v1/end-of-day/' + bundle.device.id + '/' + (kind === 'no_sale' ? 'no-sale' : kind === 'petty_cash' ? 'petty-cash' : 'float-adjust')
      const body: Row = { reasonId: reasonId || undefined }
      if (kind === 'petty_cash') body.amount = amount
      if (kind === 'float_adjust') body.amount = direction === 'in' ? amount : -amount
      await be.post(path, body)
      await openDrawer(kind.replace('_', ' ')).catch(() => undefined)
      onDone(kind === 'no_sale' ? 'Drawer opened (No sale recorded)' : kind === 'petty_cash' ? 'Petty cash of ' + money(amount, currency) + ' recorded' : 'Float adjusted by ' + money(direction === 'in' ? amount : -amount, currency))
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const needsReason = reasons.length > 0
  return (
    <div className="two-col">
      <div>
        <button className="link" onClick={onBack}>
          ← Back
        </button>
        <Notice error={error} />
        {kind !== 'no_sale' && (
          <>
            {kind === 'float_adjust' && (
              <div className="segmented full">
                <button className={direction === 'in' ? 'on' : ''} onClick={() => setDirection('in')}>
                  Add to float
                </button>
                <button className={direction === 'out' ? 'on' : ''} onClick={() => setDirection('out')}>
                  Remove from float
                </button>
              </div>
            )}
            <div className="pad-display">{money(amount, currency)}</div>
            <MoneyPad minor={amount} onChange={setAmount} />
          </>
        )}
      </div>
      <div>
        <h3>Reason</h3>
        <div className="reason-list">
          {reasons.map((r) => (
            <button key={r.id} className={reasonId === r.id ? 'on' : ''} onClick={() => setReasonId(r.id)}>
              {r.name}
            </button>
          ))}
          {!reasons.length && <p className="muted">No reasons configured.</p>}
        </div>
        <button className="primary big wide" disabled={(needsReason && !reasonId) || (kind !== 'no_sale' && amount <= 0)} onClick={() => void submit()}>
          {kind === 'no_sale' ? 'Open drawer' : 'Confirm'}
        </button>
      </div>
    </div>
  )
}

/** End of Day (F039, BL026-BL029): checklist, totals, counted vs expected per tender, close and print. */
function EndOfDay({ bundle, staff, onBack, onClosed }: { bundle: Bundle; staff: StaffSession; onBack: () => void; onClosed: () => void }) {
  const currency = bundle.company.currency
  const [report, setReport] = useState<Row | null>(null)
  const [counted, setCounted] = useState<Record<string, number>>({})
  const [editing, setEditing] = useState<string>('')
  const [closed, setClosed] = useState<Row | null>(null)
  const [error, setError] = useState('')
  const blind = !can(staff, 'canSeeEndOfDayReport')
  useEffect(() => {
    be.get<Row>('/v1/end-of-day/' + bundle.device.id + '/summary')
      .then((r) => {
        setReport(r)
        setCounted(Object.fromEntries((r.tenders as Row[]).filter((t) => t.classification !== 'cash').map((t) => [t.tenderTypeId, t.expected])))
      })
      .catch((e: Error) => setError(e.message))
  }, [bundle.device.id])

  const close = async () => {
    if (!confirm('Close the till? The End of Day cannot be changed afterwards.')) return
    try {
      const r = await be.post<Row>('/v1/end-of-day/' + bundle.device.id + '/close', { counted })
      setClosed(r)
      if(blind)return
      const h=hardware()
      const rep = r.report as Row
      await printReceipt({
        header: { businessName: bundle.company.name },
        title: 'Z · END OF DAY',
        staff: staff.staff.name,
        dateTime: new Date().toLocaleString(),
        items: (h.eodTenders?rep.tenders as Row[]:[]).map((t) => ({ name: t.name + ' (counted ' + (t.counted / 100).toFixed(2) + ')', quantity: 1, unitPrice: t.expected / 100, total: t.variance / 100 })),
        subtotal: h.eodTotals?rep.net/100:undefined,
        total: r.variance / 100,
        footerLines: [bundle.device.name,...(h.eodTotals?['Transactions '+rep.transactionCount,'Net '+money(rep.net,currency)]:[]),...(h.eodCash?['Opening float '+money(rep.openingFloat,currency),'Repayments '+money(rep.repayments,currency)]:[]),'Total = variance (counted - expected)'],
      }).catch(() => setError('End of Day saved, but the report could not be printed'))
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <Modal title="End of day" onClose={onBack} wide>
      <Notice error={error} />
      {closed ? (
        <div className="center">
          <h2>Till closed</h2>
          <p>
            Counted cash {money(closed.countedCash, currency)} · Variance <strong className={closed.variance < 0 ? 'neg' : ''}>{money(closed.variance, currency)}</strong>
          </p>
          <button className="primary big" onClick={onClosed}>
            Done
          </button>
        </div>
      ) : !report ? (
        <p className="muted">Loading…</p>
      ) : (
        <div className="two-col">
          <div>
            <h3>Checklist</h3>
            <ul className="checklist">
              <li className={report.checklist.openTransactions ? 'warn' : 'ok'}>{report.checklist.openTransactions} open transactions</li>
              <li className={report.checklist.heldTransactions ? 'warn' : 'ok'}>{report.checklist.heldTransactions} held / ordered transactions</li>
              <li className={report.checklist.openTabs ? 'warn' : 'ok'}>{report.checklist.openTabs} open tabs or tables</li>
              <li>{report.voids.length} voids / deletes</li>
              <li>{report.noSales} no sales</li>
            </ul>
            {!blind && <button className="secondary" onClick={()=>void printReceipt({header:{businessName:bundle.company.name},title:'X · CURRENT TOTALS',staff:staff.staff.name,dateTime:new Date().toLocaleString(),items:report.tenders.map((t:Row)=>({name:t.name,quantity:1,unitPrice:t.amount/100,total:t.amount/100})),total:report.net/100,footerLines:['Expected cash '+money(report.expectedCash,currency)]}).catch(e=>setError(e.message))}>Print X report</button>}
            {!blind && (
              <dl className="totals">
                <dt>Transactions</dt>
                <dd>{report.transactionCount}</dd>
                <dt>Sales</dt>
                <dd>{money(report.sales, currency)}</dd>
                <dt>Refunds</dt>
                <dd>{money(report.refunds, currency)}</dd>
                <dt>Discounts</dt>
                <dd>{money(report.discounts, currency)}</dd>
                <dt>Opening float</dt>
                <dd>{money(report.openingFloat, currency)}</dd>
                <dt>Float adjustments</dt>
                <dd>{money(report.floatAdjustments, currency)}</dd>
                <dt>Petty cash</dt>
                <dd>{money(report.pettyCash, currency)}</dd>
                {report.lotteryPayouts ? (
                  <>
                    <dt>Lottery payouts</dt>
                    <dd>{money(report.lotteryPayouts, currency)}</dd>
                  </>
                ) : null}
                <dt className="grand">Expected cash</dt>
                <dd className="grand">{money(report.expectedCash, currency)}</dd>
              </dl>
            )}
            {blind && <p className="muted">Blind End of Day: enter what you count; expected totals are hidden for your role.</p>}
          </div>
          <div>
            <h3>Count</h3>
            <table className="count-table">
              <tbody>
                {(report.tenders as Row[]).map((t) => (
                  <tr key={t.tenderTypeId} className={editing === t.tenderTypeId ? 'editing' : ''} onClick={() => setEditing(t.tenderTypeId)}>
                    <td>{t.name}</td>
                    {!blind && <td className="muted">exp. {money(t.expected, currency)}</td>}
                    <td className="num">{money(counted[t.tenderTypeId] ?? 0, currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {editing && <MoneyPad minor={counted[editing] ?? 0} onChange={(v) => setCounted({ ...counted, [editing]: v })} />}
            <button className="primary big wide" onClick={() => void close()}>
              Close till
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
}
