import {hardware,openDrawer} from '../lib/hardware'
import {Camera} from './Camera'
import { useRef,useCallback, useEffect, useMemo, useState } from 'react'
import { be, money, setOverride, type Row, type StaffSession } from '../lib/backend'
import {
  describeDiscount,
  draftBody,
  lineTotal,
  newKey,
  newSale,
  productPricing,
  saleFromServer,
  activeBands,
  totals,
  usesEatOut,
  type BasketLine,
  type DiningOption,
  type LineOption,
  type Sale,
} from '../lib/basket'
import type { Discount } from '../lib/calc'
import { deviceApi, subscribeBridge } from '../lib/api'
import { printOrderTickets, printReceipt, showOnCustomerDisplay } from '../lib/hardware'
import { useKeyboardWedgeScanner } from '../lib/scanner'
import { offlineQueue, pullBundle, pushQueue, type Bundle } from '../lib/store'
import { config } from '../config'
import { Modal, Notice } from '../components/ui'
import { CustomerDialog, DiscountDialog, ModifierDialog, NoteDialog, PriceDialog, QuantityDialog, ReasonDialog, ReceiptRefundDialog } from './dialogs'
import { PayScreen } from './PayScreen'
import { TabsScreen, type TabPick } from './TabsScreen'
import { CashScreen } from './CashScreen'
import { SettingsScreen } from './SettingsScreen'
import { AddProductDialog, AgeDialog, AvailabilityDialog, CoursesDialog, HistoryDialog, ManagerOverrideDialog, MiscDialog, MoveDialog, SplitBillDialog, VariantDialog, type MoveSpec } from './extraDialogs'

type Dialog =
  | { kind: 'modifiers'; product: Row; quantity: number }
  | { kind: 'price'; product: Row; quantity: number; options: LineOption[] }
  | { kind: 'qty'; line: BasketLine }
  | { kind: 'note'; line: BasketLine }
  | { kind: 'discount'; line?: BasketLine }
  | { kind: 'refundReason'; line: BasketLine }
  | { kind: 'voidReason'; line: BasketLine }
  | { kind: 'customer' }
  | { kind: 'receiptRefund' }
  | { kind: 'recall'; list: Row[] }
  | { kind: 'menu' }
  | { kind: 'cash' }
  | { kind: 'settings' }
  | { kind: 'popup'; text: string }
  | { kind: 'misc' }
  | { kind: 'override'; flag: string; action: string; run: () => void }
  | { kind: 'move' }
  | { kind: 'split' }
  | { kind: 'history' }
  | { kind: 'addProduct'; barcode?: string }
  | { kind: 'availability' }
  | { kind: 'courses' }
  | { kind: 'age'; product: Row; age: number; approve: (staffId:string)=>void }
  | { kind: 'variants'; group: Row[] }

const SALE_KEY = 'pos.sale'
const DINING: Array<{ id: DiningOption; label: string }> = [
  { id: 'eat_in', label: 'Eat In' },
  { id: 'take_away', label: 'Take Away' },
  { id: 'delivery', label: 'Delivery' },
]

function loadSale(bundle: Bundle): Sale {
  try {
    const s = JSON.parse(localStorage.getItem(SALE_KEY) ?? 'null') as Sale | null
    if (s && Array.isArray(s.lines)) return s
  } catch {
    /* ignore */
  }
  return newSale(bundle.device.defaultDiningOption ?? 'eat_in')
}

export function Till({ bundle, staff, onBundle, onLogout, onDayClosed }: { bundle: Bundle; staff: StaffSession; onBundle: (b: Bundle) => void; onLogout: () => void; onDayClosed: () => void }) {
  const currency = bundle.company.currency ?? 'GBP'
  // Manager override (F137): an approving manager's permissions apply until the sale ends.
  const [override, setOverrideState] = useState<StaffSession | null>(null)
  const perms = useMemo<Row>(() => ({ ...(staff.permissions ?? {}), ...(override?.permissions ?? {}) }), [staff.permissions, override])
  const can = useCallback((flag: string) => perms[flag] === true, [perms])
  const [moveSpec, setMoveSpec] = useState<MoveSpec | null>(null)
  const [splitWays, setSplitWays] = useState(0)
  const [sale, setSaleState] = useState<Sale>(() => loadSale(bundle))
  const [catPath, setCatPath] = useState<string[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [screen, setScreen] = useState<'till' | 'pay' | 'tabs'>('till')
  const [search, setSearch] = useState('')
  const [msg, setMsg] = useState<{ ok?: string; error?: string }>({})
  const [online, setOnline] = useState(true)
  const [bridge, setBridge] = useState<boolean | null>(null)
  const [queued, setQueued] = useState(() => offlineQueue().length)
  const [busy, setBusy] = useState(false)

  const setSale = useCallback((s: Sale) => {
    setSaleState(s)
    localStorage.setItem(SALE_KEY, JSON.stringify(s))
  }, [])
  const resetSale = useCallback(() => {
    setSale(newSale(bundle.device.defaultDiningOption ?? 'eat_in'))
    setSelected(null)
    setOverride(null)
    setOverrideState(null)
    setSplitWays(0)
  }, [bundle.device.defaultDiningOption, setSale])

  const [camera,setCamera]=useState(false)
  const [detail,setDetail]=useState<Row|null>(null)
  const press=useRef(0)
  const held=useRef(false)
  useEffect(()=>()=>clearTimeout(press.current),[])
  const system='system:'+bundle.device.id+':'
  const live=localStorage.getItem(system+'promotions')!=='off'
  const tot = useMemo(() => totals(live?bundle:{...bundle,promotions:[]},sale), [bundle, sale,live])
  const result = tot.result
  const promoTotal = tot.promotions.reduce((s, p) => s + p.amount, 0)
  const unavailable = useMemo(() => new Set(bundle.unavailableProductIds ?? []), [bundle.unavailableProductIds])
  const selectedLine = sale.lines.find((l) => l.key === selected)
  const hasOrdered = sale.lines.some((l) => l.ordered)

  useEffect(() => {
    showOnCustomerDisplay(sale, currency, undefined, bundle,staff.staff.name)
  }, [sale, currency, bundle,staff.staff.name])

  useEffect(()=>{
    if(screen!=='till')return
    let live=true
    const checkDay=()=>void be.get<Row>('/v1/end-of-day/'+bundle.device.id+'/current').then(d=>{
      if(!live)return
      if(d.needsFloat)onDayClosed()
      else if(d.reminder)setMsg({error:'This till has been open for three days or longer. Run End of day.'})
    }).catch(()=>undefined)
    const timer=setInterval(checkDay,60000)
    return ()=>{live=false;clearInterval(timer)}
  },[bundle.device.id,onDayClosed,screen])
  // Caller ID (F181): incoming calls from a caller ID unit on the device bridge, matched to a customer by phone.
  const [call, setCall] = useState<Row | null>(null)
  const callerId = !!bundle.company.callerIdEnabled
  useEffect(() => {
    if (!callerId) return
    return subscribeBridge(['call'], (evt) => {
      if (evt.type !== 'call.incoming') return
      const data = evt.data as Row
      setCall({ ...data, customer: null })
      if (data.number)
        be.get<Row>('/v1/caller-id/lookup?number=' + encodeURIComponent(data.number))
          .then((r) => setCall((c) => (c && c.id === data.id ? { ...c, customer: r.customer, lastVisit: r.lastVisit, ambiguous: r.ambiguous } : c)))
          .catch(() => undefined)
    })
  }, [callerId])

  // Connectivity: server health + device bridge; push the offline queue when the server comes back (F142).
  useEffect(() => {
    let alive = true
    const check = async () => {
      const up = await fetch(config.apiUrl + '/health')
        .then((r) => r.ok)
        .catch(() => false)
      if (!alive) return
      setOnline((was) => {
        if (up && !was) {
          void pushQueue()
            .then((r) => r.synced && setMsg({ ok: r.synced + ' offline sale(s) synced' }))
            .catch(() => undefined)
            .finally(() => setQueued(offlineQueue().length))
        }
        return up
      })
      deviceApi
        .health()
        .then(() => alive && setBridge(true))
        .catch(() => alive && setBridge(false))
    }
    void check()
    const t = setInterval(() => void check(), 15000)
    const onQueue = () => setQueued(offlineQueue().length)
    window.addEventListener('pos-queue', onQueue)
    return () => {
      alive = false
      clearInterval(t)
      window.removeEventListener('pos-queue', onQueue)
    }
  }, [])

  const fail = (e: unknown) => setMsg({ error: (e as Error).message })

  /** Runs an action the role must allow; otherwise asks for manager approval first (F137). */
  const requirePerm = (flag: string, action: string, run: () => void) => {
    if (can(flag)) return run()
    setDialog({ kind: 'override', flag, action, run })
  }

  // ------------------------------------------------------------------ adding items
  const restriction = useCallback((p:Row)=> !bundle.company.ageChecksEnabled?0:Math.max(Number(p.ageRestriction??0),Number(bundle.categories.find(c=>c.id===p.categoryId)?.ageRestriction??0)),[bundle.categories,bundle.company.ageChecksEnabled])
  const pushLine = useCallback(
    (p: Row, quantity: number, options: LineOption[], unitPriceOverride?: number) => {
      if(unavailable.has(p.id)) return setMsg({error:'Product unavailable'})
      const related=[p,...options.flatMap(o=>bundle.products.filter(x=>x.id===o.productId))]
      const restricted=related.sort((a,b)=>restriction(b)-restriction(a))[0]
      const age=restriction(restricted)
      const operator=override?.staff??staff.staff
      const pricing = productPricing(bundle, p, sale.diningOption)
      const line: BasketLine = {
        key: newKey(),
        productId: p.id,
        name: p.name,
        quantity,
        containerFee:p.containerFee,
        unitPrice: unitPriceOverride ?? pricing.unitPrice,
        priceIncTax: pricing.priceIncTax,
        taxRates: pricing.taxRates,
        options,
        variablePrice: !!p.isVariablePrice,
        productType: p.productType,
        exemptable: !!p.isTaxExemptable,
      }
      const same = sale.lines.find(
        (l) => !l.itemId && !l.voided && l.productId === p.id && !l.options.length && !options.length && !l.discount && !l.notes && l.quantity > 0 && !p.isVariablePrice && p.productType === 'standard',
      )
      const lines = same ? sale.lines.map((l) => (l === same ? { ...l, quantity: l.quantity + quantity } : l)) : [...sale.lines, line]
      const commit=(staffId?:string)=>{
      setSale({ ...sale, lines, ...(staffId ? {ageVerified:age,ageStaffId:staffId,ageVerifiedAt:Date.now()}: {}) })
      setSelected(same ? same.key : line.key)
      const cat = bundle.categories.find((c) => c.id === p.categoryId)
      const note = p.popupNote || cat?.popupNote
      if (note) setDialog({ kind: 'popup', text: note })
      }
      if(age>0 && (sale.ageStaffId!==operator.id || (sale.ageVerified??0)<age || Date.now()-(sale.ageVerifiedAt??0)>29*60000)){
        const run=()=>setDialog({kind:'age',age,product:restricted,approve:commit})
        if(operator.isMinor) return setDialog({kind:'override',flag:'canAccessTillAdminOptions',action:'approve an age-restricted sale',run})
        return run()
      }
      commit()
    },
    [bundle, sale, setSale, override, staff.staff, restriction, unavailable],
  )

  const addProduct = useCallback(
    (p: Row, quantity = 1) => {
      setMsg({})
      if (unavailable.has(p.id)) return setMsg({ error: p.name + " is 86'd (unavailable) at this location" })
      if ((p.multipleChoiceGroupIds as string[])?.length) return setDialog({ kind: 'modifiers', product: p, quantity })
      if (p.isVariablePrice) return setDialog({ kind: 'price', product: p, quantity, options: [] })
      if(p.productType!=='standard' && quantity===1) return setDialog({kind:'qty',line:{key:'',productId:p.id,name:p.name+' ('+(p.unitOfSale||'quantity')+')',quantity:0,unitPrice:0,priceIncTax:true,taxRates:[],options:[],productType:p.productType}})
      pushLine(p, quantity, [])
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pushLine, unavailable],
  )

  const findByCode = useCallback((code: string) => bundle.products.find((p) => p.barcode && String(p.barcode).toLowerCase() === code.toLowerCase() && !p.isArchived), [bundle.products])

  const weigh=useCallback((p:Row,value:number,unit:string,net=false)=>{
    const grams:Record<string,number>={kg:1000,g:1,lb:453.59237,oz:28.349523125}
    const from=grams[unit.toLowerCase()],to=grams[(p.unitOfSale||unit).toLowerCase()]
    const qty=Math.round((value*from/to-(net?0:Number(p.tareWeight??0)))*1000)/1000
    if(!from||!to||!Number.isFinite(qty)||qty<=0)return setMsg({error:'Check units, tare and weight before selling'})
    pushLine(p,qty,[])
  },[pushLine])
  const handleCode = useCallback(
    async (raw: string, source: 'scanner' | 'keyboard') => {
      const code = raw.trim()
      if (!code) return
      if (/^RECB/i.test(code)) return setDialog({ kind: 'receiptRefund' })
      let lookup = code
      let embedded: { kind: 'price' | 'weight'; value: number } | undefined
      try {
        const evt = await deviceApi.scan(code, source)
        lookup = evt.parsed.lookupCode || code
        if (evt.parsed.embedded) embedded = { kind: evt.parsed.embedded.kind, value: evt.parsed.embedded.value }
      } catch {
        /* bridge offline: use the raw code */
      }
      const p = findByCode(lookup) ?? findByCode(code)
      if (!p) {
        if(can('canAccessCustomers')){
          try{
            const [c]=await be.get<Row[]>('/v1/Customer?cardNumber='+encodeURIComponent(code))
            if(c && c.cardNumber===code){
              setSale({...sale,ageVerified:undefined,customer:{id:c.id,name:[c.forename,c.surname].filter(Boolean).join(' '),customerTypeId:c.customerTypeId}})
              return
            }
          }catch(e){return fail(e)}
        }
        if (can('canAccessTillAdminOptions') && confirm('No product with barcode ' + code + '. Add it now?')) return setDialog({ kind: 'addProduct', barcode: code })
        return setMsg({ error: 'No product with barcode ' + code })
      }
      if (embedded?.kind === 'weight') return weigh(p,embedded.value,'kg',true)
      if (embedded?.kind === 'price') {
        const minor = Math.round(embedded.value * 100)
        if (p.isVariablePrice) return pushLine(p, 1, [], minor)
        const unit = productPricing(bundle, p, sale.diningOption).unitPrice
        if (p.productType !== 'standard' && unit > 0) return pushLine(p, Math.round((minor / unit) * 1000) / 1000, [])
      }
      if (p.productType === 'weighed') {
        try {
          if(bundle.company.measurementsEnabled){
            const w=await deviceApi.readWeight(hardware().scaleId)
            if(w.weight && w.stable && !w.overCapacity && !w.underCapacity)return weigh(p,w.weight,w.unit,w.net)
          }
        } catch {
          /* no scale */
        }
        return setDialog({ kind: 'qty', line: { key: '', productId: p.id, name: p.name, quantity: 0, unitPrice: 0, priceIncTax: true, taxRates: [], options: [], productType: p.productType } })
      }
      addProduct(p)
    },
    [addProduct, bundle, can, findByCode, pushLine, sale,setSale,weigh],
  )

  const scanned=useCallback((code:string)=>{setCamera(false);void handleCode(code,'scanner')},[handleCode])
  useKeyboardWedgeScanner((s) => void handleCode(s.code, s.source), { enabled: screen === 'till' && !dialog&&!detail&&!camera })

  // ------------------------------------------------------------------ line operations
  const updateLine = (key: string, patch: Partial<BasketLine>) => setSale({ ...sale, lines: sale.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) })

  const changeQty = (l: BasketLine, q: number) => {
    if (l.ordered) return setMsg({ error: 'Ordered lines cannot change quantity; void the line instead' })
    if (q === 0) return removeLine(l)
    if (l.quantity < 0) q = -Math.abs(q)
    updateLine(l.key, { quantity: q })
  }

  const removeLine = (l: BasketLine, reason?: string) => {
    if (l.ordered) {
      if (!can('canVoidItems')) return requirePerm('canVoidItems', 'void ordered items', () => setDialog({ kind: 'voidReason', line: l }))
      if (!sale.id) return
      if (reason === undefined) return setDialog({ kind: 'voidReason', line: l })
      setBusy(true)
      be.post<Row>('/v1/transactions/' + sale.id + '/void-line', { itemId: l.itemId, reason })
        .then(async (r) => {
          const problems = await printOrderTickets(r.tickets ?? [], bundle)
          setSale(saleFromServer(r))
          setMsg(problems.length ? { error: problems.join('; ') } : { ok: l.name + ' voided' })
        })
        .catch(fail)
        .finally(() => setBusy(false))
      return
    }
    const del = () => {
      setSale({ ...sale, lines: sale.lines.filter((x) => x.key !== l.key) })
      setSelected(null)
    }
    if (l.itemId) return requirePerm('canDeleteUnorderedItems', 'delete saved lines', del)
    del()
  }

  const markRefund = (l: BasketLine, reason: Row) => {
    updateLine(l.key, { quantity: -Math.abs(l.quantity), refundReasonId: reason.id, discount: null })
  }

  // ------------------------------------------------------------------ server actions
  const save = async (action: 'save' | 'order' | 'hold') => {
    const body = draftBody(sale, action)
    return sale.id ? be.put<Row>('/v1/Transaction/' + sale.id, body) : be.post<Row>('/v1/Transaction', body)
  }

  const order = async () => {
    if(bundle.company.mustOrderOnTab&&!sale.tabNumber)return setDialog({kind:'popup',text:'Choose a tab before sending an order.'})
    if (!sale.lines.some((l) => !l.voided)) return
    setBusy(true)
    try {
      const r = await save('order')
      const problems = await printOrderTickets(r.tickets ?? [], bundle)
      const where = r.tableName ? 'table ' + r.tableName : r.tabNumber ? 'tab ' + r.tabNumber : 'ticket ' + (r.ticketNumber ?? '')
      resetSale()
      setMsg(problems.length ? { error: 'Ordered to ' + where + ', but: ' + problems.join('; ') } : { ok: 'Ordered to ' + where + (r.tickets?.length ? ' · ' + r.tickets.length + ' ticket(s) sent' : '') })
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const hold = () => requirePerm('canHoldTransaction', 'hold transactions', () => void doHold())
  const doHold = async () => {
    setBusy(true)
    try {
      await save('hold')
      resetSale()
      setMsg({ ok: 'Transaction held' })
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const printBill = async (split?: number) => {
    setBusy(true)
    try {
      const r = await save('save')
      setSale(saleFromServer(r))
      const bill = await be.post<Row>('/v1/Transaction/' + r.id + '/print', { kind: 'bill', split })
      await printReceipt(bill)
      if (split) setSplitWays(split)
      setMsg({ ok: split ? 'Split bill printed (' + split + ' ways)' : 'Bill printed' })
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const clearSale = () => {
    if (!sale.lines.length && !sale.id) return
    if (sale.lines.some((l) => l.itemId)) requirePerm('canClearTransaction', 'clear saved transactions', () => void doClear())
    else void doClear()
  }
  const doClear = async () => {
    if (!confirm('Clear this transaction?')) return
    try {
      if (sale.id && !hasOrdered) await be.del('/v1/Transaction/' + sale.id)
      resetSale()
    } catch (e) {
      fail(e)
    }
  }

  const recall = async () => {
    try {
      const r = await be.get<{ items: Row[] }>('/v1/Transaction?status=open,held&limit=50&deviceId=' + bundle.device.id)
      setDialog({ kind: 'recall', list: r.items })
    } catch (e) {
      fail(e)
    }
  }

  const loadTransaction = async (id: string) => {
    try {
      const t = await be.get<Row>('/v1/Transaction/' + id)
      setSale(saleFromServer(t))
      setSelected(null)
      setDialog(null)
      setScreen('till')
    } catch (e) {
      fail(e)
    }
  }

  /** Move / merge to the picked table or tab (F111). Unsaved changes are saved first. */
  const doMove = async (p: TabPick, spec: MoveSpec) => {
    setMoveSpec(null)
    setScreen('till')
    setBusy(true)
    try {
      if (sale.lines.some((l) => !l.itemId)) setSale(saleFromServer(await save('save')))
      const r = await be.post<Row>('/v1/transactions/' + sale.id + '/move', { ...(p.kind === 'tab' ? { tabNumber: p.number } : { tableId: p.id }), ...spec })
      const where = p.kind === 'tab' ? 'tab ' + p.number : 'table ' + p.name
      if (spec.items?.length) {
        setSale(saleFromServer(await be.get<Row>('/v1/Transaction/' + sale.id)))
        setMsg({ ok: 'Items moved to ' + where })
      } else {
        resetSale()
        setMsg({ ok: (p.transactionId ? 'Merged into ' : 'Moved to ') + where + ' · ' + money(r.total, currency) })
      }
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const pickTab = (p: TabPick) => {
    if (moveSpec) return void doMove(p, moveSpec)
    if (p.transactionId) {
      if (sale.lines.some((l) => !l.itemId) && !confirm('Discard the current unsaved basket and open this ' + p.kind + '?')) return
      void loadTransaction(p.transactionId)
      return
    }
    if (p.kind === 'table' && !can('canAccessTablePlan')) return setMsg({ error: 'Your role cannot use the table plan' })
    const next: Sale =
      p.kind === 'tab'
        ? { ...sale, tabNumber: p.number, tableId: null, tableName: null, tabName: prompt('Tab name (optional)', sale.tabName ?? '') || null }
        : { ...sale, tableId: p.id, tableName: p.name, tabNumber: null, covers: !bundle.company.setCoversOnTablePlan && !Number(bundle.company.serviceChargeCoversThreshold) ? sale.covers : Number(prompt('Covers', String(sale.covers ?? 2))) || null }
    setSale(next)
    setScreen('till')
  }

  const fireCourse = async (courseId: string) => {
    setDialog(null)
    setBusy(true)
    try {
      const r = await be.post<Row>('/v1/transactions/' + sale.id + '/fire-course', { courseId })
      const problems = await printOrderTickets(r.tickets ?? [], bundle)
      setSale(saleFromServer(r))
      setMsg(problems.length ? { error: problems.join('; ') } : { ok: 'Course fired to the kitchen' })
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  async function holdCard(){
    const amount=Math.round(Number(prompt('Simulated hold amount','50.00'))*100)
    if(!(amount>0)||!confirm('Simulate presenting a card on the terminal?'))return
    setDialog(null);setBusy(true)
    try{
      const txn=await save('save')
      setSale(saleFromServer(txn))
      if(txn.holdReference)throw Error('A card is already authorised')
      const terminalId=hardware().terminalId
      const hold=await deviceApi.holdCard(terminalId,txn.id,amount,currency)
      await be.post('/v1/transactions/'+txn.id+'/hold-card',{...hold,terminalId})
      setMsg({ok:'Simulated card hold '+money(amount,currency)})
    }catch(e){fail(e)}finally{setBusy(false)}
  }
  const banking=async(action:string)=>{
    try{
      const review=await be.post<Row>('/v1/BankingShift',{action})
      setDialog(null)
      setMsg({ok:action==='open'?'Shift opened':review.closed?'Shift closed':'Review sent to printer'})
      if(action!=='open')await printReceipt({header:{businessName:bundle.company.name},title:review.closed?'SHIFT CLOSED':'SHIFT REVIEW',staff:staff.staff.name,dateTime:new Date().toLocaleString(),items:review.items.map((r:Row)=>({name:r.name+' · tips '+money(r.tips,currency),unitPrice:r.amount/100,total:(r.amount+r.tips)/100,quantity:1})),total:review.items.reduce((n:number,r:Row)=>n+r.amount+r.tips,0)/100})
    }catch(e){fail(e)}
  }
  const redeemMinutes=async()=>{
    if(!sale.customer)return
    setDialog(null)
    try{
      const c=await be.get<Row>('/v1/Customer/'+sale.customer.id)
      const amount=Number(prompt(c.minutes+' minutes available · Enter minutes to use'))
      if(!amount||!confirm('Use '+amount+' minutes?'))return
      const result=await be.post<Row>('/v1/Customer/'+c.id+'/minutes',{amount,reference:crypto.randomUUID()})
      setMsg({ok:result.minutes+' minutes remaining'})
    }catch(e){setMsg({error:(e as Error).message})}
  }
  const giftBalance=async()=>{
    const code=prompt('Gift card code')?.trim()
    if(!code)return
    setDialog(null)
    try{const r=await be.post<Row>('/v1/GiftCard/balance',{code});setMsg({ok:'Gift card balance '+money(r.balance,currency)})}
    catch(e){setMsg({error:(e as Error).message})}
  }
  const accountAction=async (claim:boolean)=>{
    if(!sale.customer)return
    setDialog(null)
    try{
      if(claim){
        const barcode=prompt('Receipt barcode')?.trim()
        if(!barcode)return
        const r=await be.post<Row>('/v1/CustomerPoints/transaction',{barcode,customerId:sale.customer.id})
        setMsg({ok:r.points+' points claimed'})
      }else{
        const c=await be.get<Row>('/v1/Customer/'+sale.customer.id)
        const amount=Math.round(Number(prompt('Cash repayment for '+sale.customer.name+' · Outstanding '+money(c.currentBalance,currency)))*100)
        if(!amount||!confirm('Confirm receipt of '+money(amount,currency)+' in cash?'))return
        const r=await be.post<Row>('/v1/Customer/'+c.id+'/Repay',{amount,reference:crypto.randomUUID()})
        setMsg({ok:'Outstanding '+money(r.balance,currency)})
        await openDrawer('Customer repayment').catch(()=>setMsg({error:'Payment recorded. Drawer did not open.'}))
      }
    }catch(e){fail(e)}
  }

  const setStage = async (stageId: string | null) => {
    setDialog(null)
    try {
      const r = await be.post<Row>('/v1/transactions/' + sale.id + '/stage', { stageId })
      setSale({ ...sale, serviceStageId: r.serviceStageId ?? null, serviceStageAt: r.serviceStageAt ?? null })
      setMsg({ ok: stageId ? 'Stage set: ' + (bundle.serviceStages ?? []).find((x) => x.id === stageId)?.name : 'Stage cleared' })
    } catch (e) {
      fail(e)
    }
  }

  const toggleServiceCharge = () => {
    if (!sale.serviceChargeDisabled) requirePerm('canDisableServiceCharge', 'remove the service charge', () => setSale({ ...sale, serviceChargeDisabled: true }))
    else setSale({ ...sale, serviceChargeDisabled: false })
  }

  const setDining = (d: DiningOption) => {
    if (hasOrdered) return setMsg({ error: 'Dining option cannot be changed after ordering' })
    // Re-price unsaved lines for eat in / eat out.
    const lines = sale.lines.map((l) => {
      if (l.itemId || l.variablePrice || l.originalItemId || l.misc) return l
      const p = bundle.products.find((x) => x.id === l.productId)
      if (!p) return l
      const pr = productPricing(bundle, p, d)
      return { ...l, unitPrice: pr.unitPrice, priceIncTax: pr.priceIncTax, taxRates: pr.taxRates }
    })
    setSale({ ...sale, diningOption: d, lines })
  }

  const startPay = () => {
    if (!sale.lines.some((l) => !l.voided)) return
    if (bundle.device.payButtonEnabled === false) return setMsg({ error: 'The pay button is disabled on this device' })
    if (bundle.device.mandatoryCustomer && !sale.customer) {
      setMsg({ error: 'Select a customer before paying (required on this device)' })
      return setDialog({ kind: 'customer' })
    }
    setMsg({})
    setScreen('pay')
  }

  const addRefundLines = (picked: Array<{ item: Row; quantity: number; reason: Row }>, original: Row) => {
    const lines: BasketLine[] = picked.map(({ item, quantity, reason }) => {
      const kids = (original.items as Row[]).filter((c) => c.parentItemId === item.id && c.status === 'active')
      const unit = Math.round((item.netAmount + kids.reduce((s, k) => s + k.netAmount, 0)) / Number(item.quantity))
      return {
        key: newKey(),
        productId: item.productId,
        name: item.name,
        quantity: -quantity,
        unitPrice: unit,
        priceIncTax: item.priceIncTax,
        taxRates: item.taxRates ?? [],
        options: [],
        refundReasonId: reason.id,
        originalItemId: item.id,containerFee:item.containerFee,
      }
    })
    setSale({ ...sale, lines: [...sale.lines, ...lines] })
    setDialog(null)
  }

  // ------------------------------------------------------------------ catalogue grid
  const currentCat = catPath[catPath.length - 1] ?? null
  const visibleCats = bundle.categories.filter((c) => c.showOnTill !== false && (c.parentId ?? null) === currentCat)
  const term = search.trim().toLowerCase()
  const products = term
    ? bundle.products.filter((p) => p.sellOnTill !== false && (String(p.name).toLowerCase().includes(term) || String(p.barcode ?? '').includes(term) || String(p.sku ?? '').toLowerCase() === term)).slice(0, 60)
    : currentCat
      ? bundle.products.filter((p) => p.sellOnTill !== false && p.categoryId === currentCat)
      : bundle.products.filter((p) => p.sellOnTill !== false && !p.categoryId)

  // Variants (F074) share one button: the first product of each variant group stands for the group.
  const bands = activeBands(bundle)
  const tiles = products.filter((p, i) => !p.variantGroupId || products.findIndex((x) => x.variantGroupId === p.variantGroupId) === i)

  if (screen === 'pay')
    return (
      <PayScreen
        bundle={bundle}
        staff={staff}
        sale={sale}
        splitWays={splitWays}
        onBack={(s) => {
          setSale(s)
          setScreen('till')
        }}
        onDone={() => {
          resetSale()
          setQueued(offlineQueue().length)
          setScreen('till')
          showOnCustomerDisplay(null, currency)
        }}
      />
    )
  if (screen === 'tabs')
    return (
      <TabsScreen
        bundle={bundle}
        onPick={pickTab}
        title={moveSpec ? (moveSpec.items?.length ? 'Move items to…' : 'Move / merge order to…') : undefined}
        onClose={() => {
          setMoveSpec(null)
          setScreen('till')
        }}
      />
    )

  const eatOut = usesEatOut(bundle, sale.diningOption)
  return (
    <div className="till">
      {camera&&<Camera onCode={scanned} onClose={()=>setCamera(false)}/>}
      {detail&&<Modal title={detail.name} onClose={()=>setDetail(null)}>
      {detail.imageUrl?.startsWith('https://')&&<img style={{maxWidth:'100%',maxHeight:280}} referrerPolicy="no-referrer" alt="" src={detail.imageUrl}/>}
      <p>{detail.description||'No description'}</p><p>Stock · {detail.trackStock?detail.currentStock??0:'Not tracked'}</p></Modal>}
      <header className="till-top">
        <button className="icon menu-btn" aria-label="Menu" onClick={() => setDialog({ kind: 'menu' })}>
          ☰
        </button>
        <div className="dining-tabs">
          {DINING.map((d) => (
            <button key={d.id} className={sale.diningOption === d.id ? 'on' : ''} onClick={() => setDining(d.id)}>
              {d.label}
            </button>
          ))}
        </div>
        <span className="spacer" />
        {override && (
          <button
            className="pill warn"
            title="Manager approval is active for this sale; tap to end it"
            onClick={() => {
              setOverride(null)
              setOverrideState(null)
            }}
          >
            Approved by {override.staff.name} ✕
          </button>
        )}
        {sale.taxExempt && <span className="pill warn">Tax exempt</span>}
        {queued > 0 && <span className="pill warn">{queued} to sync</span>}
        <span className={'dot ' + (online ? 'ok' : 'bad')} title={online ? 'Server online' : 'Offline'}>
          {online ? 'Online' : 'Offline'}
        </span>
        <span className={'dot ' + (bridge ? 'ok' : 'bad')} title="Device bridge">
          Devices
        </span>
        <span className="staff-name">{staff.staff.name}</span>
        <button className="secondary" onClick={onLogout}>
          Log out
        </button>
      </header>

      <main className="till-body">
        <section className="grid-pane">
          <div className="grid-tools">
            {catPath.length > 0 && !term && (
              <button className="secondary" onClick={() => setCatPath(catPath.slice(0, -1))}>
                ← {bundle.categories.find((c) => c.id === currentCat)?.name}
              </button>
            )}
            <button className="secondary" onClick={() => requirePerm('canAccessMiscProducts', 'sell misc items', () => setDialog({ kind: 'misc' }))}>
              Misc
            </button>
            {localStorage.getItem(system+'camera')==='on'&&<button className="action" onClick={()=>setCamera(true)}>Scan with camera</button>}
            <input className="search" placeholder="Search products or type a barcode" value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => {
              if (e.key === 'Enter' && search.trim()) {
                const p = findByCode(search.trim())
                if (p) {
                  addProduct(p)
                  setSearch('')
                } else if (products.length === 1) {
                  addProduct(products[0])
                  setSearch('')
                }
              }
            }} />
          </div>
          <div className="tile-grid">
            {!term &&
              visibleCats.map((c) => (
                <button key={c.id} className={'tile category' + (currentCat ? ' child' : '')} style={c.buttonColour ? { background: c.buttonColour } : undefined} onClick={() => setCatPath([...catPath, c.id])}>
                  {c.imageUrl?.startsWith('https://')&&<img src={c.imageUrl} height={38} width={54} style={{objectFit:'cover'}} referrerPolicy="no-referrer" alt=""/>}{c.name}
                  </button>
              ))}
            {tiles.map((p) => {
              const group = p.variantGroupId ? products.filter((x) => x.variantGroupId === p.variantGroupId) : null
              if (group && group.length > 1)
                return (
                  <button key={'vg-' + p.variantGroupId} className="tile product variants" style={p.buttonColour ? { background: p.buttonColour, color: '#fff' } : undefined} onClick={() => setDialog({ kind: 'variants', group })}>
                    <span className="tile-name">{group.some(x=>restriction(x)>0)?'🔒 ':''}{p.variantGroupName ?? p.name}</span>
                    <span className="tile-price">{group.length} options</span>
                  </button>
                )
              const pr = productPricing(bundle, p, sale.diningOption, bands)
              return (
                <button
                  key={p.id}
                  className={'tile product' + (unavailable.has(p.id) ? ' unavailable' : '')}
                  style={p.buttonColour && !unavailable.has(p.id) ? { background: p.buttonColour, color: '#fff' } : undefined}
                  onPointerDown={()=>{clearTimeout(press.current);held.current=false;press.current=window.setTimeout(()=>{held.current=true;setDetail(p)},550)}}
                  onPointerUp={()=>clearTimeout(press.current)} onPointerCancel={()=>clearTimeout(press.current)} onPointerLeave={()=>clearTimeout(press.current)}
                  onContextMenu={e=>{e.preventDefault();clearTimeout(press.current);held.current=true;setDetail(p)}}
                  onClick={e=>{if(!held.current||e.detail===0)addProduct(p);held.current=false}}
                >
                  {p.imageUrl?.startsWith('https://')&&<img draggable={false} src={p.imageUrl} height={38} width={54} style={{objectFit:'cover'}} referrerPolicy="no-referrer" alt=""/>}
                  {unavailable.has(p.id) && <span className="tile-badge bad">86</span>}
                  <span className="tile-name">{restriction(p)>0?"🔒 ":""}{p.name}</span>
                  <span className="tile-price">{p.isVariablePrice ? 'Price…' : money(pr.unitPrice, currency)}{p.unitOfSale && ' / '+p.unitOfSale}</span>
                  {p.trackStock && p.currentStock !== null && p.currentStock !== undefined && Number(p.currentStock) <= 0 && <span className="tile-badge">out of stock</span>}
                </button>
              )
            })}
            {!products.length && (term || currentCat) && !visibleCats.length && <p className="muted">No products.</p>}
          </div>
        </section>

        <aside className="basket">
          <div className="basket-head">
            <div>
              <strong>{sale.tableName ? 'Table ' + sale.tableName : sale.tabNumber ? 'Tab ' + sale.tabNumber + (sale.tabName ? ' · ' + sale.tabName : '') : sale.status === 'held' ? 'Held transaction' : 'New sale'}</strong>
              {sale.ticketNumber && <small> · Ticket {sale.ticketNumber}</small>}
              {sale.covers ? <small> · {sale.covers} covers</small> : null}
              {sale.serviceStageId && <small> · {(bundle.serviceStages ?? []).find((x) => x.id === sale.serviceStageId)?.name}</small>}
            </div>
            <button className="link" onClick={() => setDialog({ kind: 'customer' })}>
              {sale.customer ? '👤 ' + sale.customer.name : '+ Customer'}
            </button>
          </div>
          <Notice {...msg} />
          {call && (
            <div className="notice caller" role="status">
              <strong>Incoming call</strong>{' '}
              {call.status === 'withheld' ? 'Number withheld' : call.status === 'unavailable' ? 'Number unavailable' : call.number}
              {call.customer ? (
                <>
                  {' · '}
                  {[call.customer.forename, call.customer.surname].filter(Boolean).join(' ') || call.customer.businessName}
                  {call.lastVisit && <small> · last visit {new Date(call.lastVisit.completedAt).toLocaleDateString()}</small>}
                  {call.ambiguous && <small> · more than one customer has this number</small>}
                  <button className="secondary" onClick={() => { setSale({ ...sale, customer: { id: call.customer.id, name: [call.customer.forename, call.customer.surname].filter(Boolean).join(' ') || call.customer.businessName || 'Customer', customerTypeId: call.customer.customerTypeId ?? null }, ageVerified: undefined }); setCall(null) }}>
                    Attach to sale
                  </button>
                </>
              ) : (
                call.name && <> · {call.name}</>
              )}
              <button className="link" onClick={() => setCall(null)}>
                Dismiss
              </button>
            </div>
          )}
          <ul className="lines">
            {!sale.lines.length && <li className="empty">Add an item</li>}
            {sale.lines.map((l) => (
              <li key={l.key} className={(l.key === selected ? 'selected ' : '') + (l.voided ? 'voided ' : '') + (l.quantity < 0 ? 'refund' : '')} onClick={() => !l.voided && setSelected(l.key === selected ? null : l.key)}>
                <div className="line-main">
                  <span className="line-qty">
                    {l.quantity}
                    {l.productType && l.productType !== 'standard' ? ' ' + (bundle.products.find((p) => p.id === l.productId)?.unitOfSale ?? (l.productType === 'weighed' ? 'kg' : '')) : ''}
                  </span>
                  <span className="line-name">
                    {l.name}
                    {l.ordered && !l.voided && <em className="tag">{l.fired ? 'fired' : 'ordered'}</em>}
                    {l.misc && <em className="tag">misc</em>}
                    {l.voided && <em className="tag">void</em>}
                  </span>
                  <span className="line-total">{l.voided ? '' : money(lineTotal(result, l), currency)}</span>
                </div>
                {l.options.map((o) => (
                  <div key={o.optionId} className="line-sub">
                    + {o.name} {o.unitPrice ? money(o.unitPrice, currency) : ''}
                  </div>
                ))}
                {tot.linePromotion[l.key] && !l.voided && <div className="line-sub promo">{tot.linePromotion[l.key]}</div>}
                {l.discount && <div className="line-sub disc">Discount: {describeDiscount(l.discount, currency)}</div>}
                {l.refundReasonId && <div className="line-sub disc">Refund: {bundle.refundReasons.find((r) => r.id === l.refundReasonId)?.name}</div>}
                {l.notes && <div className="line-sub">“{l.notes}”</div>}
              </li>
            ))}
          </ul>

          {selectedLine && (
            <div className="line-actions">
              <button disabled={!!selectedLine.ordered} onClick={() => changeQty(selectedLine, Math.abs(selectedLine.quantity) - 1)}>
                −
              </button>
              <button disabled={!!selectedLine.ordered} onClick={() => changeQty(selectedLine, Math.abs(selectedLine.quantity) + 1)}>
                +
              </button>
              <button disabled={!!selectedLine.ordered} onClick={() => setDialog({ kind: 'qty', line: selectedLine })}>
                Qty
              </button>
              <button disabled={selectedLine.quantity < 0} onClick={() => setDialog({ kind: 'discount', line: selectedLine })}>
                Discount
              </button>
              <button disabled={!!selectedLine.itemId} onClick={() => setDialog({ kind: 'note', line: selectedLine })}>
                Note
              </button>
              <button disabled={!!selectedLine.itemId || selectedLine.quantity < 0} onClick={() => setDialog({ kind: 'refundReason', line: selectedLine })}>
                Refund
              </button>
              <button className="danger" onClick={() => removeLine(selectedLine)}>
                {selectedLine.ordered ? 'Void' : 'Delete'}
              </button>
            </div>
          )}

          <dl className="totals">
            <dt>Subtotal</dt>
            <dd>{money(result.subtotal, currency)}</dd>
            {tot.promotions.map((p) => (
              <span key={p.promotionId} className="contents">
                <dt className="promo">
                  {p.name}
                  {p.times > 1 ? ' ×' + p.times : ''}
                </dt>
                <dd className="promo">−{money(p.amount, currency)}</dd>
              </span>
            ))}
            {result.discountTotal - promoTotal > 0 && (
              <>
                <dt>Discounts{sale.basketDiscount ? ' (' + describeDiscount(sale.basketDiscount, currency) + ')' : ''}</dt>
                <dd>−{money(result.discountTotal - promoTotal, currency)}</dd>
              </>
            )}
            <dt>Tax{sale.taxExempt ? ' (exempt sale)' : sale.lines.every((l) => l.priceIncTax) ? ' (included)' : ''}</dt>
            <dd>{money(result.taxTotal, currency)}</dd>
            {!!tot.containerFees&&<><dt>Container deposits</dt><dd>{money(tot.containerFees,currency)}</dd></>}
            {(tot.serviceCharge > 0 || sale.serviceChargeDisabled) && (
              <>
                <dt>
                  Service charge{' '}
                  <button className="link small" onClick={toggleServiceCharge}>
                    {sale.serviceChargeDisabled ? 'add back' : 'remove'}
                  </button>
                </dt>
                <dd>{sale.serviceChargeDisabled ? 'removed' : money(tot.serviceCharge, currency)}</dd>
              </>
            )}
            {sale.paid !== 0 && (
              <>
                <dt>Paid</dt>
                <dd>{money(sale.paid, currency)}</dd>
              </>
            )}
            <dt className="grand">{tot.total < 0 ? 'Refund' : 'Total'}</dt>
            <dd className="grand">{money(tot.total - sale.paid, currency)}</dd>
          </dl>
          {eatOut && <p className="muted small">Eat-out pricing</p>}

          <div className="basket-actions">
            <button className="danger-outline" onClick={clearSale} disabled={busy}>
              DELETE
            </button>
            <button className="secondary" onClick={() => setDialog({ kind: 'discount' })} disabled={busy || !sale.lines.length}>
              Discount
            </button>
            <button className="secondary" onClick={() => setScreen('tabs')} disabled={busy || !online}>
              Tabs / Tables
            </button>
            <button className="secondary" onClick={() => void printBill()} disabled={busy || !online || !sale.lines.length}>
              Print bill
            </button>
            <button className="secondary" onClick={hold} disabled={busy || !online || !sale.lines.length}>
              Hold
            </button>
            <button className="action" onClick={() => void order()} disabled={busy || !online || !sale.lines.some((l) => !l.ordered && !l.voided)}>
              ORDER
            </button>
            <button className="pay" onClick={startPay} disabled={busy || !sale.lines.some((l) => !l.voided)}>
              {tot.total < 0 ? 'REFUND' : 'PAY'} {money(tot.total - sale.paid, currency)}
            </button>
          </div>
        </aside>
      </main>

      {dialog?.kind === 'modifiers' && (
        <ModifierDialog
          bundle={bundle}
          product={dialog.product}
          eatOut={productPricing(bundle, dialog.product, sale.diningOption).eatOut}
          onClose={() => setDialog(null)}
          onDone={(opts) => {
            if (dialog.product.isVariablePrice) return setDialog({ kind: 'price', product: dialog.product, quantity: dialog.quantity, options: opts })
            setDialog(null)
            pushLine(dialog.product, dialog.quantity, opts)
          }}
        />
      )}
      {dialog?.kind === 'price' && (
        <PriceDialog
          title={'Price for ' + dialog.product.name}
          currency={currency}
          onClose={() => setDialog(null)}
          onDone={(v) => {
            setDialog(null)
            pushLine(dialog.product, dialog.quantity, dialog.options, v)
          }}
        />
      )}
      {dialog?.kind === 'qty' && (
        <QuantityDialog
          current={Math.abs(dialog.line.quantity)}
          decimal={dialog.line.productType !== undefined && dialog.line.productType !== 'standard'}
          onClose={() => setDialog(null)}
          onDone={(q) => {
            setDialog(null)
            if (!dialog.line.key) {
              const p = bundle.products.find((x) => x.id === dialog.line.productId)
              if (p) pushLine(p, q, [])
            } else changeQty(dialog.line, q)
          }}
        />
      )}
      {dialog?.kind === 'note' && (
        <NoteDialog
          initial={dialog.line.notes ?? ''}
          presets={(bundle.notePresets ?? [])
            .filter((n) => {
              const cat = bundle.products.find((p) => p.id === dialog.line.productId)?.categoryId
              return !(n.categoryIds as string[] | null)?.length || (cat && (n.categoryIds as string[]).includes(cat))
            })
            .map((n) => n.name as string)}
          onClose={() => setDialog(null)}
          onDone={(n) => {
            updateLine(dialog.line.key, { notes: n || null })
            setDialog(null)
          }}
        />
      )}
      {dialog?.kind === 'discount' && (
        <DiscountDialog
          bundle={bundle}
          target={dialog.line ? dialog.line.name : 'whole basket'}
          current={dialog.line ? dialog.line.discount : sale.basketDiscount}
          onClose={() => setDialog(null)}
          onDone={(d: Discount | null) => {
            const line = dialog.line
            setDialog(null)
            if (line) {
              const apply = () => updateLine(line.key, { discount: d })
              if (d) requirePerm('canApplyItemDiscounts', 'apply item discounts', apply)
              else apply()
            } else {
              const apply = () => setSale({ ...sale, basketDiscount: d })
              if (d) requirePerm('canApplyBasketDiscounts', 'apply basket discounts', apply)
              else apply()
            }
          }}
        />
      )}
      {dialog?.kind === 'refundReason' && (
        <ReasonDialog
          title={'Refund ' + dialog.line.name + ': reason'}
          reasons={bundle.refundReasons}
          onClose={() => setDialog(null)}
          onDone={(r) => {
            const line = dialog.line
            setDialog(null)
            requirePerm('canRefundItems', 'refund items', () => markRefund(line, r))
          }}
        />
      )}
      {dialog?.kind === 'voidReason' && (
        <ReasonDialog
          title={'Void ' + dialog.line.name + ': reason'}
          reasons={bundle.cashReasons.filter((r) => r.kind === 'void').length ? bundle.cashReasons.filter((r) => r.kind === 'void') : [{ id: 'none', name: 'No reason' }]}
          onClose={() => setDialog(null)}
          onDone={(r) => {
            setDialog(null)
            removeLine(dialog.line, r.id === 'none' ? '' : r.name)
          }}
        />
      )}
      {dialog?.kind === 'customer' && (
        <CustomerDialog
          canRemove={!!sale.customer}
          onClose={() => setDialog(null)}
          onDone={(c) => {
            setSale({ ...sale, customer: c, ageVerified:undefined })
            setDialog(null)
          }}
        />
      )}
      {dialog?.kind === 'receiptRefund' && <ReceiptRefundDialog bundle={bundle} onClose={() => setDialog(null)} onDone={addRefundLines} />}
      {dialog?.kind === 'recall' && (
        <Modal title="Recall transaction" onClose={() => setDialog(null)} wide>
          <div className="list">
            {dialog.list.map((t) => (
              <button key={t.id} onClick={() => void loadTransaction(t.id)}>
                <strong>
                  {t.tableName ? 'Table ' + t.tableName : t.tabNumber ? 'Tab ' + t.tabNumber : t.barcode} · {money(t.total, currency)}
                </strong>
                <small>
                  {t.status} · {t.staffName ?? ''} · {new Date(t.createdAt).toLocaleTimeString()}
                </small>
              </button>
            ))}
            {!dialog.list.length && <p className="muted">No held transactions on this till.</p>}
          </div>
        </Modal>
      )}
      {dialog?.kind === 'popup' && (
        <Modal title="Note" onClose={() => setDialog(null)} footer={<button className="primary big" onClick={() => setDialog(null)}>OK</button>}>
          <p className="popup-note">{dialog.text}</p>
        </Modal>
      )}
      {dialog?.kind === 'menu' && (
        <Modal title="Menu" onClose={() => setDialog(null)} wide>
          <div className="menu-grid">
            <button onClick={() => { setDialog(null); setScreen('tabs') }} disabled={!online}>Tabs / Tables</button>
            <button onClick={() => void recall()} disabled={!online}>Recall held</button>
            <button onClick={() => requirePerm('canRefundItems', 'refund items', () => setDialog({ kind: 'receiptRefund' }))} disabled={!online}>Refund with receipt</button>
            <button onClick={() => setDialog({ kind: 'history' })} disabled={!online}>Transaction history / reprint</button>
            <button
              onClick={() => {
                const c = prompt('Covers', String(sale.covers ?? 2))
                if (c !== null) setSale({ ...sale, covers: Math.max(0, Math.floor(Number(c))) || null })
                setDialog(null)
              }}
            >
              Covers{sale.covers ? ' (' + sale.covers + ')' : ''}
            </button>
            <button disabled={!online || !sale.lines.some((l) => !l.voided)} onClick={() => setDialog({ kind: 'move' })}>Move / merge</button>
            <button disabled={!online || !sale.id || !sale.lines.some((l) => l.courseId)} onClick={() => setDialog({ kind: 'courses' })}>Courses / service stage</button>
            <button disabled={!online || !sale.lines.some((l) => !l.voided)} onClick={() => setDialog({ kind: 'split' })}>Split bill</button>
            <button
              onClick={() => {
                setSale({ ...sale, taxExempt: !sale.taxExempt })
                setDialog(null)
              }}
            >
              {sale.taxExempt ? 'Remove tax exemption' : 'Tax exempt sale'}
            </button>
            <button disabled={!online} onClick={() => requirePerm('canAccessTillAdminOptions', 'change item availability', () => setDialog({ kind: 'availability' }))}>Item availability (86)</button>
            <button disabled={!online} onClick={() => requirePerm('canAccessTillAdminOptions', 'add products', () => setDialog({ kind: 'addProduct' }))}>Add product</button>
            <button disabled={!online||!sale.lines.length||busy} onClick={()=>void holdCard()}>Pre-authorise card · simulator</button>
            {can('canServerBank')&&['open','review','close'].map(a=><button key={a} disabled={!online} onClick={()=>{if(a!=='close'||confirm('Close this banking shift?'))void banking(a)}}>{a==='review'?'Print shift review':a==='open'?'New shift':'Close shift'}</button>)}
            <button disabled={!online||!sale.customer||!can('canAccessCustomers')} onClick={()=>void accountAction(false)}>Customer credit · repay</button>
            <button disabled={!online||!sale.customer||!can('canAccessCustomers')} onClick={()=>void redeemMinutes()}>Use minutes</button>
            <button disabled={!online} onClick={()=>void giftBalance()}>Gift balance</button>
            {bundle.company.loyaltyEnabled && <button disabled={!online||!sale.customer||!can('canAccessCustomers')} onClick={()=>void accountAction(true)}>Claim receipt points</button>}
            <button onClick={() => setDialog({ kind: 'cash' })} disabled={!online}>Cash / End of day</button>
            <button onClick={() => setDialog({ kind: 'settings' })}>Settings</button>
            <button
              disabled={!online}
              onClick={() => {
                setDialog(null)
                void pushQueue()
                  .then(() => pullBundle())
                  .then((b) => {
                    onBundle(b)
                    setQueued(offlineQueue().length)
                    setMsg({ ok: 'Cloud sync complete' })
                  })
                  .catch(fail)
              }}
            >
              Cloud sync
            </button>
            <button onClick={onLogout}>Log out</button>
          </div>
        </Modal>
      )}
      {dialog?.kind === 'misc' && (
        <MiscDialog
          currency={currency}
          onClose={() => setDialog(null)}
          onDone={(name, price) => {
            setDialog(null)
            const pr = { priceIncTax: bundle.company.isSalePriceIncTax !== false, taxRates: [] as BasketLine['taxRates'] }
            const std = bundle.taxGroups.find((g) => g.name === 'Standard') ?? bundle.taxGroups[0]
            if (std) pr.taxRates = bundle.taxRates.filter((r) => (std.taxRateIds as string[]).includes(r.id)).map((r) => ({ id: r.id, name: r.name, percentage: Number(r.percentage) }))
            const line: BasketLine = { key: newKey(), productId: null, name, quantity: 1, unitPrice: price, ...pr, options: [], misc: true }
            setSale({ ...sale, lines: [...sale.lines, line] })
            setSelected(line.key)
          }}
        />
      )}
      {dialog?.kind === 'override' && (
        <ManagerOverrideDialog
          bundle={bundle}
          flag={dialog.flag}
          action={dialog.action}
          forStaffId={staff.staff.id}
          onClose={() => setDialog(null)}
          onDone={(s) => {
            const run = dialog.run
            setOverride(s)
            setOverrideState(s)
            setDialog(null)
            setMsg({ ok: 'Approved by ' + s.staff.name })
            // Run after the override state has applied so permission checks inside see it.
            setTimeout(run, 0)
          }}
        />
      )}
      {dialog?.kind === 'move' && (
        <MoveDialog
          sale={sale}
          onClose={() => setDialog(null)}
          onNext={(m) => {
            if (!sale.id && !sale.lines.some((l) => !l.voided)) return
            setDialog(null)
            if (!sale.id) {
              setBusy(true)
              void save('save')
                .then((r) => {
                  setSale(saleFromServer(r))
                  setMoveSpec(m)
                  setScreen('tabs')
                })
                .catch(fail)
                .finally(() => setBusy(false))
              return
            }
            setMoveSpec(m)
            setScreen('tabs')
          }}
        />
      )}
      {dialog?.kind === 'split' && (
        <SplitBillDialog
          sale={sale}
          total={tot.total - sale.paid}
          currency={currency}
          onClose={() => setDialog(null)}
          onDone={(ways) => {
            setDialog(null)
            void printBill(ways)
          }}
        />
      )}
      {dialog?.kind === 'history' && <HistoryDialog bundle={bundle} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'addProduct' && (
        <AddProductDialog
          bundle={bundle}
          initialBarcode={dialog.barcode}
          onClose={() => setDialog(null)}
          onDone={(p) => {
            setDialog(null)
            const next = { ...bundle, products: [...bundle.products, { ...p, multipleChoiceGroupIds: [] }] }
            onBundle(next)
            setMsg({ ok: p.name + ' added to the catalogue' })
            if (p.isVariablePrice) setDialog({ kind: 'price', product: p, quantity: 1, options: [] })
            else {
              const pricing = productPricing(next, p, sale.diningOption)
              const line: BasketLine = { key: newKey(), productId: p.id, name: p.name, quantity: 1, unitPrice: pricing.unitPrice, priceIncTax: pricing.priceIncTax, taxRates: pricing.taxRates, options: [], productType: p.productType }
              setSale({ ...sale, lines: [...sale.lines, line] })
            }
          }}
        />
      )}
      {dialog?.kind === 'availability' && <AvailabilityDialog bundle={bundle} onClose={() => setDialog(null)} onChange={(ids) => onBundle({ ...bundle, unavailableProductIds: ids })} />}
      {dialog?.kind === 'courses' && <CoursesDialog bundle={bundle} sale={sale} onClose={() => setDialog(null)} onFire={(id) => void fireCourse(id)} onStage={(id) => void setStage(id)} />}
      {dialog?.kind === 'age' && (
        <AgeDialog
          product={dialog.product}
          age={dialog.age} sale={sale}
          onClose={() => setDialog(null)}
          onDone={(ok) => {
            const d = dialog
            setDialog(null)
            if (!ok) {
              setSale({...sale,ageVerified:undefined})
              return setMsg({error:'Sale of '+d.product.name+' declined (age check)'})
            }
            d.approve((override?.staff??staff.staff).id)
          }}
        />
      )}
      {dialog?.kind === 'variants' && (
        <VariantDialog
          group={dialog.group}
          price={(p) => (p.isVariablePrice ? 'Price…' : money(productPricing(bundle, p, sale.diningOption, bands).unitPrice, currency))}
          unavailable={unavailable}
          onClose={() => setDialog(null)}
          onPick={(p) => {
            setDialog(null)
            addProduct(p)
          }}
        />
      )}
      {dialog?.kind === 'cash' && <CashScreen bundle={bundle} staff={staff} onClose={() => setDialog(null)} onClosedDay={() => { setDialog(null); onDayClosed() }} />}
      {dialog?.kind === 'settings' && <SettingsScreen bundle={bundle} staff={staff} onClose={() => setDialog(null)} onBundle={onBundle} />}
    </div>
  )
}

