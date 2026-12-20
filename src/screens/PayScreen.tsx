import { useEffect, useRef, useState } from 'react'
import { be, BackendError, money, type Row, type StaffSession } from '../lib/backend'
import { draftBody, lineTotal, saleFromServer, totals, type Sale } from '../lib/basket'
import { enqueueSale, type Bundle, type OfflineSale } from '../lib/store'
import { deviceApi,subscribeBridge } from '../lib/api'
import { hardware, localReceipt, openDrawer, printReceipt, showOnCustomerDisplay } from '../lib/hardware'
import { MoneyPad, Notice } from '../components/ui'

interface Tendered {
  name: string
  amount: number
}

export interface PayResult {
  change: number
  offline: boolean
  barcode?: string
}

const QUICK = [500, 1000, 2000, 5000]

/**
 * Tender screen (F002, F004, F048): split tenders, quick cash, integrated card via the device bridge.
 * Online, each tender is recorded on the server immediately (idempotency keys); the sale completes when the
 * balance reaches zero. Offline, tenders are collected locally and the sale is queued for sync (F142).
 */
export function PayScreen({ bundle, staff, sale: initial, splitWays = 0, onBack, onDone }: { bundle: Bundle; staff: StaffSession; sale: Sale; splitWays?: number; onBack: (s: Sale) => void; onDone: (r: PayResult) => void }) {
  const currency = bundle.company.currency ?? 'GBP'
  const [sale, setSale] = useState<Sale>(initial)
  const [serverTxn, setServerTxn] = useState<Row | null>(null)
  const [offline, setOffline] = useState(false)
  const [tendered, setTendered] = useState<Tendered[]>([])
  const [localTenders, setLocalTenders] = useState<OfflineSale['tenders']>([])
  const [tip,setTip]=useState(0)
  const [bill,setBill]=useState('')
  const [rated,setRated]=useState(false)
  const [receiptChoice,setReceiptChoice]=useState('')
  const [entry, setEntry] = useState(0)
  const [busy, setBusy] = useState('Saving…')
  const [error, setError] = useState('')
  const [done, setDone] = useState<PayResult | null>(null)
  const started = useRef(false)

  const localTotals = totals(bundle, sale)
  const local = localTotals.result
  const total = serverTxn ? serverTxn.total : localTotals.total
  const [ways, setWays] = useState(splitWays)
  const [sharesPaid, setSharesPaid] = useState(0)
  const paid = serverTxn ? serverTxn.paid : localTenders.reduce((s, t) => s + t.amount, 0)
  const balance = total - paid
  const refund = total < 0
  const cashBase=Math.max(0,total-(serverTxn?.containerFees??0)-(serverTxn?.serviceCharge??0))
  const savings=serverTxn&&!paid&&bundle.company.cashDiscountEnabled&&currency==='USD'?Math.min(cashBase,bundle.company.cashDiscountFixed||Math.round(cashBase*Number(bundle.company.cashDiscountPercent)/100)):0

  const cashDue=(tt:Row)=>{
    const raw=Math.abs(balance)-savings+tip
    return tt.roundingStep?Math.round(raw/tt.roundingStep)*tt.roundingStep:raw
  }
  const eligible=(kind:string)=>Math.max(0,Math.min(balance,(serverTxn?.items??[]).filter((i:Row)=>i.benefit===kind&&i.status==='active').reduce((n:number,i:Row)=>n+i.lineTotal,0)-(serverTxn?.tenders??[]).filter((t:Row)=>t.benefit===kind).reduce((n:number,t:Row)=>n+t.amount,0)))
  const digital=async(txn:Row,channel:string,recipient?:string)=>{
    const destination=recipient??prompt('Receipt '+channel+' destination (local queue only)')?.trim()
    if(!destination)return
    try{
      await be.post('/v1/Transaction/'+txn.id+'/digital',{recipient:destination,channel})
      setReceiptChoice(channel+' queued locally · delivery pending')
    }catch(e){setError((e as Error).message)}
  }
  const tipAllowed=!!(bundle.company.tippingEnabled && serverTxn && !refund && !done && !paid && total>0)
  useEffect(()=>{
    if(!serverTxn)return
    const h=hardware()
    if(!h.displayEnabled)return
    return subscribeBridge(['customer-display'],evt=>{
      if(evt.type!=='customer-display.action'||evt.deviceId!==h.customerDisplayId)return
      const a=evt.data as Row
      if(a.saleId!==serverTxn.id)return
      if(tipAllowed&&h.tipScreen&&a.action==='tip-selected'){
        const amount=Math.round(Number(a.tip)*100)
        if(Number.isSafeInteger(amount)&&amount>=0&&amount<=total){
          setTip(amount)
          showOnCustomerDisplay(sale,currency,'payment',bundle)
        }
      }
      if(done&&h.receiptScreen&&h.autoPrintReceipt&&a.action==='receipt-option'){
        if(['email','sms'].includes(a.option))void digital(serverTxn,a.option,a.destination)
        else setReceiptChoice(a.option)
        if(a.option==='print')void be.post<Row>('/v1/Transaction/'+serverTxn.id+'/print',{kind:'receipt'}).then(printReceipt).catch(e=>setError(e.message))
        showOnCustomerDisplay(null,currency,'thank-you')
      }
    })
  },[serverTxn,tipAllowed,done,sale,currency,bundle,total])

  // Save the basket to the server before taking payment.
  useEffect(() => {
    if (started.current) return
    started.current = true
    const body = draftBody(initial, 'save')
    const req = initial.id ? be.put<Row>('/v1/Transaction/' + initial.id, body) : be.post<Row>('/v1/Transaction', body)
    req
      .then((t) => {
        setServerTxn(t)
        setSale(saleFromServer(t))
        const h=hardware()
        if(h.displayEnabled&&h.tipScreen&&bundle.company.tippingEnabled&&t.total>0&&!t.paid){
          void deviceApi.updateCustomerDisplay(h.customerDisplayId,{mode:'tip',saleId:t.id,total:t.total/100,currency,items:[]}).catch(()=>undefined)
        }else showOnCustomerDisplay(saleFromServer(t),currency,'payment',bundle)
      })
      .catch((e: BackendError) => {
        if (e instanceof BackendError && e.offline && !bundle.company.cashDiscountEnabled && !initial.ageVerified && !initial.id && totals(bundle, initial).total >= 0) {
          setOffline(true)
          showOnCustomerDisplay(initial, currency, 'payment', bundle)
        } else setError(e.message)
      })
      .finally(() => setBusy(''))
  }, [initial, currency, bundle])

  const finish = async (change: number, cashUsed: boolean, txn?: Row) => {
    const result: PayResult = { change, offline: !txn, barcode: txn?.barcode }
    setDone(result)
    showOnCustomerDisplay(null, currency, 'thank-you')
    if (cashUsed) await openDrawer(refund ? 'cash refund' : 'cash sale').catch(() => setError('Cash drawer did not open (device bridge unavailable)'))
    const h=hardware()
    if(txn&&h.autoPrintReceipt&&h.displayEnabled&&h.receiptScreen){
      await deviceApi.updateCustomerDisplay(h.customerDisplayId,{mode:'receipt-options',saleId:txn.id,total:txn.total/100,currency,items:[]}).catch(()=>setError('Choose print receipt on the till'))
    }else if (h.autoPrintReceipt) await printCurrent(txn).catch((e: Error) => setError('Receipt not printed: ' + e.message))
  }

  const printCurrent = async (txn?: Row) => {
    if (txn) {
      const receipt = await be.post<Row>('/v1/Transaction/' + txn.id + '/print', { kind: 'receipt' })
      await printReceipt(receipt)
    } else {
      await printReceipt(localReceipt(bundle, sale, staff.staff.name, tendered, done?.change ?? 0))
    }
  }

  const tender = async (tt: Row, requested?: number) => {
    setError('')
    const cash=tt.classification==='cash'
    if(offline&&(tt.roundingStep||tt.benefit||Number(tt.surchargePercent)||tt.accountKind))return setError('This tender needs a connection')
    if(tt.benefit&&(tip||entry>eligible(tt.benefit)))return setError('Use the eligible balance without a tip')
    let amount = requested ?? (entry || (cash?cashDue(tt)-tip:tt.benefit?eligible(tt.benefit):Math.abs(balance)))
    const rounded=cash&&amount+tip>=cashDue(tt)&&tt.roundingStep
    if(refund&&rounded)amount=cashDue(tt)
    if(tt.isIntegrated&&serverTxn?.holdReference&&Number(tt.surchargePercent))return setError('Choose a fee-free integrated card for capture')
    // Even exchanges (F012) complete with a zero tender.
    if (amount <= 0 && balance !== 0 && !(cash&&cashDue(tt)===0)) return
    if (amount < 0) return
    if (!refund && tt.classification !== 'cash' && amount > balance) return setError('Only cash can be more than the amount due')
    if (refund && !rounded && amount > -balance) amount = -balance
    if(tip && !['cash','card'].includes(tt.classification))return setError('Choose cash or card for tips')
    amount+=tip
    const surcharge=!refund&&tt.surchargePercent?Math.round(amount*Number(tt.surchargePercent)/100):0
    if(surcharge&&!confirm('Card fee '+money(surcharge,currency)+' · Total '+money(amount+surcharge,currency)+' · Continue?'))return
    setBusy(tt.isIntegrated ? 'Follow the card terminal…' : 'Processing…')
    try {
      const idempotencyKey = sale.clientRef + ':' + crypto.randomUUID()
      let provider: Row = {tip,surcharge}
      if(['gift','note'].includes(tt.accountKind)&&!refund){
        const noteCode=prompt(tt.accountKind==='gift'?'Scan gift card code':'Scan credit note barcode')?.trim()
        if(!noteCode)return
        provider={noteCode}
      }
      if(tt.isIntegrated && serverTxn?.holdReference){
        if(amount>serverTxn.holdAmount||serverTxn.holdCaptured!=null)throw Error('Use no more than the available hold once, then a different tender')
        const r=await deviceApi.captureCard(serverTxn.holdTerminal,serverTxn.id,serverTxn.holdReference,amount)
        provider={tip,provider:'mock-hold',holdReference:serverTxn.holdReference,providerRef:r.id,last4:r.cardLast4}
      }else if (tt.isIntegrated) {
        const h = hardware()
        const r = refund
          ? await deviceApi.cardRefund(h.terminalId, idempotencyKey, amount / 100, currency)
          : await deviceApi.cardSale(h.terminalId, idempotencyKey, (amount+surcharge) / 100, currency, !!h.storeForward&&!tt.benefit&&amount+surcharge<=2000)
        if (!['approved', 'queued-offline', 'refunded', 'synced'].includes(r.status)) throw new Error('Card ' + r.status + (r.message ? ': ' + r.message : ''))
        provider = { tip,surcharge,provider: r.status==='queued-offline'?'queued-offline':'device-bridge', providerRef: r.processorTransactionId ?? r.id, last4: r.cardLast4 }
      } else if (tt.standalone) {
        // F059: the card machine took the payment in standalone (4G) mode; record it with its approval code.
        const auth = prompt('Take ' + money(amount, currency) + ' on the card machine in standalone mode, then enter the approval code from its slip (optional).')
        if (auth === null) return
        provider = { tip, providerRef: auth.trim().slice(0, 40) || undefined }
      }
      if (offline) {
        const nextPaid = paid + amount
        const change = tt.classification === 'cash' && nextPaid > total ? nextPaid - total : 0
        const applied = amount - change
        const tenders = [...localTenders, { tenderTypeId: tt.id, amount: applied, idempotencyKey, ...provider }]
        setLocalTenders(tenders)
        setTendered([...tendered, { name: tt.name, amount: applied }])
        setEntry(0)
        if (paid + applied >= total) {
          enqueueSale({ clientRef: sale.clientRef, createdAt: new Date().toISOString(), staffName: staff.staff.name, total, draft: draftBody(sale, 'save'), tenders })
          await finish(change, tenders.some((t) => bundle.tenderTypes.find((x) => x.id === t.tenderTypeId)?.classification === 'cash'))
        }
        return
      }
      const r = await be.post<Row>('/v1/transactions/' + serverTxn!.id + '/pay', { tenderTypeId: tt.id, amount, idempotencyKey, ...provider })
      setTip(0)
      setServerTxn(r)
      setTendered([...tendered, { name: tt.name, amount: refund ? -amount : amount+surcharge - (r.change ?? 0) }])
      setEntry(0)
      if (ways && requested === undefined && amount === share) setSharesPaid((n) => n + 1)
      if (r.completed) {
        const cashUsed = (r.tenders as Row[]).some((t) => t.classification === 'cash')
        await finish(r.change ?? 0, cashUsed, r)
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy('')
    }
  }

  if (done) {
    return (
      <div className="pay-screen done">
        <div className="done-card">
          <h1>{refund ? 'Refund complete' : 'Sale complete'}</h1>
          {done.change > 0 && (
            <p className="change">
              Change due <strong>{money(done.change, currency)}</strong>
            </p>
          )}
          {serverTxn?.tenders?.some((x:Row)=>x.provider==='queued-offline')&&<p className="notice warn">Card queued offline · approval pending</p>}
          {done.offline && <p className="notice warn">Saved offline. It will be sent to the server when the connection returns.</p>}
          {serverTxn?.tenders?.filter((t:Row)=>t.noteCode).map((t:Row)=><p key={t.id}>Credit note {t.noteCode} · Balance {money(t.noteBalance,currency)}</p>)}
          {serverTxn&&['email','sms'].map(c=><button className="secondary" key={c} onClick={()=>void digital(serverTxn,c)}>Queue {c} receipt</button>)}
          {receiptChoice && <p>Receipt choice · {receiptChoice}{['email','sms'].includes(receiptChoice)?' (delivery unavailable)':''}</p>}
          {serverTxn&&<div>{rated?'Thanks for your feedback':<>Rate your visit {[1,2,3,4,5].map(stars=><button key={stars} className="secondary" onClick={()=>void be.post('/v1/transactions/'+serverTxn.id+'/rating',{stars}).then(()=>setRated(true),e=>setError(e.message))}>{stars} ★</button>)}</>}</div>}
          {serverTxn?.gifts?.map((g:Row)=><p key={g.barcode}>Gift card · {money(g.issued,currency)} <code>{g.barcode}</code></p>)}
          {done.barcode && <p className="muted">Receipt {done.barcode}</p>}
          <Notice error={error} />
          <div className="row center">
            <button className="secondary big" onClick={() => void printCurrent(serverTxn ?? undefined).catch((e: Error) => setError(e.message))}>
              Print receipt
            </button>
            <button className="primary big" onClick={() => onDone(done)}>
              New sale
            </button>
          </div>
        </div>
      </div>
    )
  }

  const tenders = bundle.tenderTypes.filter((t) => {
    if(!t.isEnabled)return false
    if(t.benefit&&(!bundle.company.ebtAuthorized||currency!=='USD'||!eligible(t.benefit)||serverTxn?.holdReference))return false
    if(serverTxn?.holdReference&&t.classification==='card'&&(!t.isIntegrated||serverTxn.holdCaptured!=null))return false
    if(!t.accountKind)return true
    if(!serverTxn||offline)return false
    if(t.accountKind==='gift')return !refund&&!serverTxn.items.some((i:Row)=>i.giftCard)
    if(t.accountKind==='voucher')return serverTxn.customerId&&(refund||serverTxn.voucherBalance>0)
    if(t.accountKind==='credit')return !refund && serverTxn.maxCredit>serverTxn.currentBalance
    return bundle.company.loyaltyEnabled && (t.accountKind==='note'||(!refund && serverTxn.currentPoints>=bundle.company.minimumPoints))
  })
  // Split bill (F117): each guest pays one equal share; the last share takes the remainder.
  const sharesLeft = Math.max(1, ways - sharesPaid)
  const share = ways ? Math.ceil(balance / sharesLeft) : 0
  const quick = [Math.abs(balance), ...QUICK.filter((q) => q > balance)].slice(0, 5)
  return (
    <div className="pay-screen">
      <section className="pay-left">
        <div className="pay-amounts">
          <div>
            <span>{refund ? 'To refund' : 'To pay'}</span>
            <strong>{money(Math.abs(balance)+tip, currency)}</strong>
          </div>
          <div>
            <span>Tendered</span>
            <strong>{money(entry || 0, currency)}</strong>
          </div>
        </div>
        {serverTxn?.customerId && <p>{serverTxn.customerName} · Available credit {money(serverTxn.maxCredit-serverTxn.currentBalance,currency)} {bundle.company.loyaltyEnabled && ' · '+serverTxn.currentPoints+' points ('+money(serverTxn.currentPoints*bundle.company.pointValue,currency)+')'}</p>}
        {offline && <div className="notice warn">Offline: this sale will be saved on the till and synced later.</div>}
        <Notice error={error} />
        {!refund && balance > 0 && (
          <div className="split-bar">
            <span>Split</span>
            {[0, 2, 3, 4, 5, 6].map((n) => (
              <button key={n} className={ways === n ? 'on' : ''} onClick={() => { setWays(n); setSharesPaid(0) }}>
                {n ? n + ' ways' : 'off'}
              </button>
            ))}
            {ways > 0 && (
              <button className="primary" onClick={() => setEntry(share)}>
                Share {Math.min(sharesPaid + 1, ways)}/{ways}: {money(share, currency)}
              </button>
            )}
          </div>
        )}
        {balance === 0 && total === 0 && !done && (
          <div className="notice ok">
            Even exchange: nothing to pay.{' '}
            <button className="primary" disabled={!!busy || !serverTxn} onClick={() => void tender(tenders.find((t) => t.classification === 'cash') ?? tenders[0], 0)}>
              Complete exchange
            </button>
          </div>
        )}
        {serverTxn?.tableId&&!serverTxn.holdReference&&import.meta.env.DEV&&<div>
        <button onClick={()=>void be.post<Row>('/v1/transactions/'+serverTxn.id+'/table-link').then(l=>setBill((import.meta.env.VITE_STORE_URL||'http://localhost:3000')+'/?pay='+l.id),e=>setError(e.message))}>Simulate table payment</button>
        {bill&&<><input readOnly value={bill} onFocus={e=>e.target.select()}/><button onClick={()=>void be.get<Row>('/v1/Transaction/'+serverTxn.id).then(t=>{if(t.status==='completed'){setServerTxn(t);void finish(0,false,t)}else setError('Bill still open')},e=>setError(e.message))}>Check payment</button></>}
        </div>}
        {serverTxn?.holdReference&&<p>Simulated hold {money(serverTxn.holdAmount,currency)} · {serverTxn.holdCaptured==null?'Use integrated card to capture':'Captured'}</p>}
        {savings>0&&<p>Pay in full with cash for {money(balance-savings+tip,currency)} · Save {money(savings,currency)}</p>}
        {tipAllowed && <div className="split-bar">
          <span>Tip {money(tip,currency)}</span>
          {[0,10,15,20].map(n=><button key={n} disabled={!!busy} onClick={()=>setTip(Math.round(total*n/100))}>{n?n+'%':'None'}</button>)}
          <button disabled={!!busy} onClick={()=>{const n=Math.round(Number(prompt('Tip amount'))*100);if(Number.isSafeInteger(n)&&n>=0&&n<=10000000)setTip(n)}}>Amount</button>
        </div>}
        <div className="pay-entry">
          <MoneyPad minor={entry} onChange={setEntry} />
          {!refund && (
            <div className="quick-cash">
              {quick.map((q, i) => (
                <button key={i} disabled={!!busy} onClick={() => void tender(tenders.find((t) => t.classification === 'cash') ?? tenders[0], q)}>
                  {i === 0 ? 'Exact ' : ''}
                  {money(q, currency)}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="tender-list">
          {tenders.map((t) => (
            <button
              key={t.id}
              disabled={!!busy || (!serverTxn && !offline)}
              style={t.colour ? { background: t.colour, borderColor: t.colour, color: '#fff' } : undefined}
              onClick={() => void tender(t)}
            >
              {t.name}{t.benefit?' · '+money(eligible(t.benefit),currency):t.roundingStep?' · Cash amount due '+money(cashDue(t),currency):Number(t.surchargePercent)?' +'+Number(t.surchargePercent)+'%':''}
              {t.isIntegrated && <small>card terminal</small>}
            </button>
          ))}
        </div>
        {busy && <p className="busy">{busy}</p>}
      </section>
      <aside className="pay-right">
        <h2>{sale.tableName ?? (sale.tabNumber ? 'Tab ' + sale.tabNumber : 'Basket')}</h2>
        <ul className="pay-lines">
          {sale.lines
            .filter((l) => !l.voided)
            .map((l) => (
              <li key={l.key}>
                <span>
                  {l.quantity} × {l.name}
                </span>
                <span>{money(lineTotal(local, l), currency)}</span>
              </li>
            ))}
        </ul>
        <dl className="totals">
          {local.discountTotal > 0 && (
            <>
              <dt>Discounts</dt>
              <dd>−{money(local.discountTotal, currency)}</dd>
            </>
          )}
          <dt>Tax</dt>
          <dd>{money(serverTxn?.taxTotal ?? local.taxTotal, currency)}</dd>
          {!!localTotals.containerFees&&<><dt>Container deposits</dt><dd>{money(localTotals.containerFees,currency)}</dd></>}
          {(serverTxn?.serviceCharge ?? localTotals.serviceCharge) > 0 && (
            <>
              <dt>Service charge</dt>
              <dd>{money(serverTxn?.serviceCharge ?? localTotals.serviceCharge, currency)}</dd>
            </>
          )}
          {(tip||serverTxn?.tip)>0 && <><dt>Tip</dt><dd>{money(tip||serverTxn?.tip,currency)}</dd></>}
          <dt className="grand">Total</dt>
          <dd className="grand">{money(total+tip, currency)}</dd>
          {tendered.map((t, i) => (
            <span key={i} className="contents">
              <dt>{t.name}</dt>
              <dd>{money(t.amount, currency)}</dd>
            </span>
          ))}
        </dl>
        <button className="secondary big wide" disabled={!!busy || paid !== 0} onClick={() => onBack(sale)}>
          ← Back to basket
        </button>
        {paid !== 0 && <p className="muted small">A part payment has been taken; complete the remaining balance.</p>}
      </aside>
    </div>
  )
}
