import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import './App.css'
import { backendApi, deviceApi, subscribeBridge, type BridgeEvent, type Product, type ScanEvent } from './lib/api'
import { isCameraScanSupported, startCameraScan, useKeyboardWedgeScanner } from './lib/scanner'
import { CustomerDisplay } from './CustomerDisplay'

interface CartLine {
  key: string
  productId: string
  name: string
  quantity: number
  unitPrice: number
}

const DEMO_PRODUCTS: Product[] = [
  { id: 'p1', name: 'Espresso', price: 2.5, category: 'Drinks', barcode: '5012345678900', color: '#6f4e37' },
  { id: 'p2', name: 'Latte', price: 3.5, category: 'Drinks', color: '#c8a27a' },
  { id: 'p3', name: 'Cappuccino', price: 3.5, category: 'Drinks', color: '#b08968' },
  { id: 'p4', name: 'Tea', price: 2.0, category: 'Drinks', color: '#7a9e5a' },
  { id: 'p5', name: 'Croissant', price: 2.75, category: 'Food', color: '#e0a94b' },
  { id: 'p6', name: 'Sandwich', price: 5.25, category: 'Food', color: '#d98c5f' },
  { id: 'p7', name: 'Muffin', price: 2.25, category: 'Food', color: '#9c6b4f' },
  { id: 'p8', name: 'Bananas (kg)', price: 1.2, category: 'Weighed', barcode: '12345', color: '#e3c341' },
  { id: 'p9', name: 'Cola', price: 1.8, category: 'Drinks', color: '#a33' },
  { id: 'p10', name: 'Water', price: 1.0, category: 'Drinks', color: '#4a90c2' },
  { id: 'p11', name: 'Gift card', price: 10, category: 'Other', color: '#7b68b5' },
  { id: 'p12', name: 'Cake slice', price: 3.95, category: 'Food', color: '#d46a8c' },
]

const TAX_RATE = 0
const CURRENCY = 'USD'
const money = (n: number) => n.toFixed(2)

function Clock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30000)
    return () => clearInterval(t)
  }, [])
  return <span>{now.toLocaleDateString()}</span>
}

function Till() {
  const [products, setProducts] = useState<Product[]>(DEMO_PRODUCTS)
  const [category, setCategory] = useState('All')
  const [cart, setCart] = useState<CartLine[]>([])
  const [backendOnline, setBackendOnline] = useState<boolean | null>(null)
  const [bridgeOnline, setBridgeOnline] = useState<boolean | null>(null)
  const [log, setLog] = useState<string[]>([])
  const [manualCode, setManualCode] = useState('')
  const [cameraOn, setCameraOn] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)

  const note = useCallback((msg: string) => setLog((l) => [new Date().toLocaleTimeString() + '  ' + msg, ...l].slice(0, 30)), [])

  useEffect(() => {
    backendApi
      .health()
      .then(() => setBackendOnline(true))
      .catch(() => setBackendOnline(false))
    backendApi
      .products()
      .then((p) => p.length && setProducts(p))
      .catch(() => undefined)
    deviceApi
      .health()
      .then(() => setBridgeOnline(true))
      .catch(() => setBridgeOnline(false))
  }, [])

  const addProduct = useCallback((p: Product, quantity = 1, unitPrice = p.price) => {
    setCart((c) => {
      const key = p.id + '@' + unitPrice
      const existing = c.find((l) => l.key === key)
      if (existing && quantity === 1) return c.map((l) => (l.key === key ? { ...l, quantity: l.quantity + 1 } : l))
      return [...c, { key: key + '#' + Date.now(), productId: p.id, name: p.name, quantity, unitPrice }]
    })
  }, [])

  const handleScanEvent = useCallback(
    (evt: ScanEvent) => {
      const { parsed } = evt
      const lookup = parsed.embedded ? parsed.embedded.itemCode.replace(/^0+/, '') : parsed.code
      const product = products.find((p) => p.barcode === parsed.code || p.barcode === lookup || p.barcode === parsed.lookupCode)
      if (!product) {
        note('Scan ' + parsed.code + ' (' + parsed.symbology + '): no matching product')
        return
      }
      if (parsed.embedded?.kind === 'weight') {
        addProduct(product, parsed.embedded.value)
        note('Scanned weighted item ' + product.name + ' ' + parsed.embedded.value + ' kg')
      } else if (parsed.embedded?.kind === 'price') {
        addProduct(product, 1, parsed.embedded.value)
        note('Scanned price-embedded item ' + product.name + ' ' + money(parsed.embedded.value))
      } else {
        addProduct(product)
        note('Scanned ' + product.name)
      }
    },
    [products, addProduct, note],
  )

  const submitCode = useCallback(
    async (code: string, source: 'scanner' | 'keyboard' | 'camera') => {
      try {
        handleScanEvent(await deviceApi.scan(code, source))
      } catch {
        // Bridge unavailable: fall back to a direct lookup by code.
        const product = products.find((p) => p.barcode === code)
        if (product) addProduct(product)
        note('Device bridge offline; local lookup for ' + code + (product ? '' : ' found nothing'))
      }
    },
    [handleScanEvent, products, addProduct, note],
  )

  useKeyboardWedgeScanner(({ code, source }) => void submitCode(code, source))

  useEffect(() => {
    return subscribeBridge(
      ['scan', 'customer-display', 'device'],
      (evt: BridgeEvent) => {
        if (evt.type === 'scan' && evt.data && (evt.data as ScanEvent).source === 'serial') handleScanEvent(evt.data as ScanEvent)
        if (evt.type === 'customer-display.action') note('Customer action: ' + JSON.stringify(evt.data))
      },
      (connected) => setBridgeOnline(connected),
    )
  }, [handleScanEvent, note])

  useEffect(() => {
    if (!cameraOn || !videoRef.current) return
    let stop: (() => void) | undefined
    startCameraScan(videoRef.current, (code) => void submitCode(code, 'camera'))
      .then((s) => (stop = s))
      .catch((e: Error) => note('Camera error: ' + e.message))
    return () => stop?.()
  }, [cameraOn, submitCode, note])

  const subtotal = useMemo(() => cart.reduce((s, l) => s + l.quantity * l.unitPrice, 0), [cart])
  const tax = subtotal * TAX_RATE
  const total = subtotal + tax

  useEffect(() => {
    deviceApi
      .updateCustomerDisplay('customer-screen-1', {
        mode: cart.length ? 'cart' : 'idle',
        currency: CURRENCY,
        items: cart.map((l) => ({ name: l.name, quantity: l.quantity, unitPrice: l.unitPrice })),
        subtotal,
        tax,
        total,
      })
      .catch(() => undefined)
  }, [cart, subtotal, tax, total])

  const categories = ['All', ...new Set(products.map((p) => p.category ?? 'Other'))]
  const visible = category === 'All' ? products : products.filter((p) => (p.category ?? 'Other') === category)

  const changeQty = (key: string, delta: number) =>
    setCart((c) => c.map((l) => (l.key === key ? { ...l, quantity: Math.round((l.quantity + delta) * 1000) / 1000 } : l)).filter((l) => l.quantity > 0))

  const receiptPayload = (method: string, tendered?: number) => ({
    header: { businessName: 'Epos Clone Demo Store' },
    receiptNumber: 'T' + Date.now().toString().slice(-6),
    dateTime: new Date().toLocaleString(),
    items: cart.map((l) => ({ name: l.name, quantity: l.quantity, unitPrice: l.unitPrice })),
    subtotal,
    taxes: tax ? [{ name: 'Tax', amount: tax }] : [],
    total,
    payments: [{ method, amount: tendered ?? total, change: tendered ? Math.max(0, tendered - total) : undefined }],
    footerLines: ['Thank you'],
  })

  const payCash = async () => {
    if (!cart.length) return
    try {
      await deviceApi.openDrawer('drawer-1', 'cash sale')
      await deviceApi.printReceipt('receipt-1', receiptPayload('Cash'))
      note('Cash sale completed: drawer opened, receipt printed')
    } catch (e) {
      note('Cash sale device error: ' + (e as Error).message)
    }
    setCart([])
  }

  const payCard = async () => {
    if (!cart.length) return
    try {
      await deviceApi.updateCustomerDisplay('customer-screen-1', { mode: 'tip', total, amountDue: total })
      const res = await deviceApi.cardSale('terminal-1', 'pos-' + Date.now(), Number(total.toFixed(2)), CURRENCY)
      note('Card payment ' + res.status + (res.authCode ? ' auth ' + res.authCode : ''))
      if (res.status === 'approved' || res.status === 'queued-offline') {
        await deviceApi.printReceipt('receipt-1', receiptPayload('Card')).catch(() => undefined)
        setCart([])
      }
    } catch (e) {
      note('Card payment error: ' + (e as Error).message)
    }
  }

  const weigh = async () => {
    try {
      const w = await deviceApi.readWeight('scale-1')
      const p = products.find((x) => x.category === 'Weighed')
      if (p && w.weight) addProduct(p, w.weight)
      note('Scale: ' + w.weight + ' ' + w.unit + (w.stable ? ' (stable)' : ' (unstable)'))
    } catch (e) {
      note('Scale error: ' + (e as Error).message)
    }
  }

  const run = (label: string, fn: () => Promise<unknown>) => async () => {
    try {
      await fn()
      note(label + ' ok')
    } catch (e) {
      note(label + ' failed: ' + (e as Error).message)
    }
  }

  return (
    <div className="till">
      <header className="topbar">
        <strong>Till</strong>
        <span className="status">
          <i className={backendOnline ? 'dot ok' : 'dot'} /> API {backendOnline === null ? '…' : backendOnline ? 'online' : 'offline'}
        </span>
        <span className="status">
          <i className={bridgeOnline ? 'dot ok' : 'dot'} /> Devices {bridgeOnline === null ? '…' : bridgeOnline ? 'online' : 'offline'}
        </span>
        <span className="spacer" />
        <a href="/customer-display" target="_blank" rel="noreferrer">Customer display</a>
        <Clock />
      </header>

      <main className="layout">
        <section className="catalog">
          <nav className="categories">
            {categories.map((c) => (
              <button key={c} className={c === category ? 'active' : ''} onClick={() => setCategory(c)}>
                {c}
              </button>
            ))}
          </nav>
          <form
            className="scanbar"
            onSubmit={(e) => {
              e.preventDefault()
              if (manualCode.trim()) void submitCode(manualCode.trim(), 'keyboard')
              setManualCode('')
            }}
          >
            <input placeholder="Scan or type barcode" value={manualCode} onChange={(e) => setManualCode(e.target.value)} />
            <button type="submit">Add</button>
            {isCameraScanSupported() && (
              <button type="button" onClick={() => setCameraOn((v) => !v)}>
                {cameraOn ? 'Stop camera' : 'Camera scan'}
              </button>
            )}
          </form>
          {cameraOn && <video ref={videoRef} className="camera" muted playsInline />}
          <div className="grid">
            {visible.map((p) => (
              <button key={p.id} className="tile" style={{ borderTopColor: p.color ?? '#4a6fa5' }} onClick={() => addProduct(p)}>
                <span className="tile-name">{p.name}</span>
                <span className="tile-price">{money(p.price)}</span>
              </button>
            ))}
          </div>
        </section>

        <aside className="cart">
          <h2>Current sale</h2>
          <ul className="lines">
            {cart.length === 0 && <li className="empty">No items</li>}
            {cart.map((l) => (
              <li key={l.key}>
                <span className="line-name">{l.name}</span>
                <span className="qty">
                  <button onClick={() => changeQty(l.key, -1)}>-</button>
                  {l.quantity}
                  <button onClick={() => changeQty(l.key, 1)}>+</button>
                </span>
                <span className="line-total">{money(l.quantity * l.unitPrice)}</span>
              </li>
            ))}
          </ul>
          <dl className="totals">
            <div><dt>Subtotal</dt><dd>{money(subtotal)}</dd></div>
            <div><dt>Tax</dt><dd>{money(tax)}</dd></div>
            <div className="grand"><dt>Total</dt><dd>{money(total)}</dd></div>
          </dl>
          <div className="payments">
            <button className="pay cash" onClick={() => void payCash()} disabled={!cart.length}>Cash</button>
            <button className="pay card" onClick={() => void payCard()} disabled={!cart.length}>Card</button>
            <button onClick={() => setCart([])} disabled={!cart.length}>Clear</button>
          </div>
        </aside>

        <aside className="devices">
          <h2>Devices</h2>
          <button onClick={() => void weigh()}>Read scale</button>
          <button onClick={() => void run('No sale drawer', () => deviceApi.openDrawer('drawer-1', 'no sale'))()}>Open drawer</button>
          <button onClick={() => void run('Test print', () => deviceApi.testPrint('receipt-1'))()}>Test print</button>
          <button
            onClick={() =>
              void run('Kitchen order', () =>
                deviceApi.sendKitchenOrder({ orderNumber: String(Date.now()).slice(-3), printTickets: true, items: cart.map((l) => ({ name: l.name, quantity: l.quantity, station: 'kitchen' })) }),
              )()
            }
            disabled={!cart.length}
          >
            Send to kitchen
          </button>
          <h3>Activity</h3>
          <ul className="log">
            {log.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        </aside>
      </main>
    </div>
  )
}

export default function App() {
  if (window.location.pathname.startsWith('/customer-display')) return <CustomerDisplay />
  return <Till />
}
