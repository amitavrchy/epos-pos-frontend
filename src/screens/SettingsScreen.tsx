import {SystemSettings} from './Camera'
import { useEffect, useState } from 'react'
import { be, type Row, type StaffSession } from '../lib/backend'
import { deviceApi, type BridgeDeviceConfig } from '../lib/api'
import { hardware, saveHardware, type HardwareSettings } from '../lib/hardware'
import { offlineQueue, pullBundle, pushQueue, type Bundle } from '../lib/store'
import { Modal, Notice } from '../components/ui'

/** Till settings: hardware assignment + test print (F168/F169), order printer wizard (F175), cloud sync (F142). */
export function SettingsScreen({ bundle, staff, onClose, onBundle }: { bundle: Bundle; staff: StaffSession; onClose: () => void; onBundle: (b: Bundle) => void }) {
  const [tab, setTab] = useState<'hardware' | 'printers' | 'sync' | 'system'>('hardware')
  return (
    <Modal title="Till settings" onClose={onClose} wide>
      <div className="segmented full">
        <button className={tab === 'hardware' ? 'on' : ''} onClick={() => setTab('hardware')}>
          Hardware
        </button>
        <button className={tab === 'printers' ? 'on' : ''} onClick={() => setTab('printers')}>
          Order printers
        </button>
        <button className={tab==='system'?'on':''} onClick={()=>setTab('system')}>System</button>
        <button className={tab === 'sync' ? 'on' : ''} onClick={() => setTab('sync')}>
          Cloud sync
        </button>
      </div>
      {tab==='system'&&<SystemSettings id={bundle.device.id}/>}
      {tab === 'hardware' && <HardwareTab admin={!!(staff.permissions?.canAccessTillAdminOptions||staff.permissions?.isAdminOnTill)} />}
      {tab === 'printers' && <OrderPrinters bundle={bundle} staff={staff} onBundle={onBundle} />}
      {tab === 'sync' && <SyncTab bundle={bundle} onBundle={onBundle} />}
    </Modal>
  )
}

function HardwareTab({admin}:{admin:boolean}) {
  const [h, setH] = useState<HardwareSettings>(hardware)
  const [devices, setDevices] = useState<BridgeDeviceConfig[] | null>(null)
  const [msg, setMsg] = useState<{ ok?: string; error?: string }>({})
  useEffect(() => {
    deviceApi
      .devices()
      .then((d) => setDevices(d as unknown as BridgeDeviceConfig[]))
      .catch(() => setMsg({ error: 'Device bridge not reachable. Start epos-device-integration on this machine.' }))
  }, [])
  const pick = (key: keyof HardwareSettings, type: string, label: string) => (
    <label>
      {label}
      <select value={String(h[key])} onChange={(e) => setH({ ...h, [key]: e.target.value })}>
        {(devices ?? []).filter((d) => d.type === type).map((d) => (
          <option key={d.id} value={d.id}>
            {d.name} ({d.status ?? 'unknown'})
          </option>
        ))}
        {!devices?.some((d) => d.id === h[key]) && <option value={String(h[key])}>{String(h[key])}</option>}
      </select>
    </label>
  )
  const save = async () => {
    try{
      if(!admin)throw Error('Till administrator required')
      const settings=await be.put<HardwareSettings>('/v1/sync/settings',h)
      saveHardware(settings)
      setMsg({ok:'Saved on this till and in the cloud'})
    }catch(e){setMsg({error:(e as Error).message})}
  }
  return (
    <div>
      <Notice {...msg} />
      <div className="form-grid">
        {pick('receiptPrinterId', 'receipt-printer', 'Receipt printer')}
        {pick('drawerId', 'cash-drawer', 'Cash drawer')}
        {pick('terminalId', 'payment-terminal', 'Card terminal (integrated payments)')}
        {pick('scaleId','scale','Weigh scales')}
        {pick('poleId','pole-display','Customer display pole')}
        {pick('customerDisplayId', 'customer-display', 'Customer display')}
      </div>
      {admin && <ConfigureDevice done={(device,key)=>{
        setDevices([...(devices??[]),device])
        if(key)setH({...h,[key]:device.id})
        setMsg({ok:'Device added. Save the assignment.'})
      }}/>}
      {([['storeForward','Store and forward · merchant bears decline risk (10 payments, 20 each)'],['eodTotals','End of day · sales totals'],['eodCash','End of day · float and repayments'],['eodTenders','End of day · tender breakdown'],['displayEnabled','Customer display'],['poleEnabled','Customer display pole'],['darkDisplay','Dark mode'],['clock24','24-hour clock'],['tipScreen','Ask for tip when tipping is enabled'],['receiptScreen','Offer receipt options when automatic printing is enabled']] as const).map(([key,label])=><label key={key} className="check"><input type="checkbox" checked={h[key]} onChange={e=>setH({...h,[key]:e.target.checked})}/>{label}</label>)}
      <label className="check">
        <input type="checkbox" checked={h.autoPrintReceipt} onChange={(e) => setH({ ...h, autoPrintReceipt: e.target.checked })} /> Print a receipt automatically after each sale
      </label>
      <div className="row">
        <button className="primary big" onClick={save}>
          Save
        </button>
        <button
          className="secondary big"
          onClick={() =>
            deviceApi
              .testPrint(h.receiptPrinterId)
              .then(() => setMsg({ ok: 'Test page sent to ' + h.receiptPrinterId }))
              .catch((e: Error) => setMsg({ error: 'Test print failed: ' + e.message }))
          }
        >
          Test receipt printer
        </button>
        <button
          className="secondary big"
          onClick={() =>
            deviceApi
              .openDrawer(h.drawerId, 'test')
              .then(() => setMsg({ ok: 'Drawer kick sent' }))
              .catch((e: Error) => setMsg({ error: e.message }))
          }
        >
          Test drawer
        </button>
        <a className="secondary big as-button" href="/customer-display" target="_blank" rel="noreferrer">
          Open customer display
        </a>
      </div>
      <p className="muted small">Devices are provided by the local device bridge. Only its simulators and virtual devices have been tested.</p>
    </div>
  )
}

const BRANDS = [
  { id: 'impact', label: 'Kitchen impact printer (Bixolon-compatible)', driver: 'bixolon-srp275', chars: 40 },
  { id: 'thermal', label: 'Thermal 80mm printer (ESC/POS)', driver: 'escpos-pos80', chars: 48 },
  { id: 'star', label: 'Star-compatible thermal printer', driver: 'star-escpos', chars: 48 },
]

/** Order printer setup wizard (F175): brand → connection → order channels & copies → print orders from this till. */
function OrderPrinters({ bundle, staff, onBundle }: { bundle: Bundle; staff: StaffSession; onBundle: (b: Bundle) => void }) {
  const mine = bundle.printers.filter((p) => p.role === 'order')
  const [step, setStep] = useState(0)
  const [brand, setBrand] = useState(BRANDS[0])
  const [conn, setConn] = useState<{ kind: 'tcp' | 'virtual'; host: string; port: string }>({ kind: 'tcp', host: '', port: '9100' })
  const [name, setName] = useState('Kitchen printer')
  const [channels, setChannels] = useState<Record<string, number>>({})
  const [msg, setMsg] = useState<{ ok?: string; error?: string }>({})
  const [discovered, setDiscovered] = useState<string>('')
  const allowed = staff.permissions?.isAdminOnTill === true || staff.permissions?.canAccessBackOffice === true

  const detect = async () => {
    try {
      const d = await deviceApi.discover()
      setDiscovered(String(d.note ?? '') + ' Configured: ' + ((d.configured as Row[]) ?? []).filter((x) => String(x.type).includes('printer')).map((x) => x.name + ' [' + x.id + ']').join(', '))
    } catch (e) {
      setMsg({ error: 'Bridge discovery failed: ' + (e as Error).message })
    }
  }

  const finish = async () => {
    setMsg({})
    try {
      const bridgeId = 'order-' + crypto.randomUUID().slice(0, 8)
      await deviceApi.saveDevice({
        id: bridgeId,
        name,
        type: 'kitchen-printer',
        driver: brand.driver,
        enabled: true,
        connection: conn.kind === 'tcp' ? { kind: 'tcp', host: conn.host.trim(), port: Number(conn.port) || 9100 } : { kind: 'virtual' },
        settings: { charsPerLine: brand.chars, stations: [], categories: [], beep: true },
      })
      await be.post('/v1/Printer', {
        name,
        locationId: bundle.location.id,
        deviceId: bundle.device.id,
        brand: brand.label,
        role: 'order',
        connectionType: conn.kind === 'tcp' ? 'ethernet' : 'virtual',
        ipAddress: conn.kind === 'tcp' ? conn.host.trim() : undefined,
        port: conn.kind === 'tcp' ? Number(conn.port) || 9100 : undefined,
        bridgeDeviceId: bridgeId,
        channels: Object.entries(channels)
          .filter(([, c]) => c > 0)
          .map(([channelId, copies]) => ({ channelId, copies })),
      })
      await deviceApi.printKitchenTicket({ orderId: 'test', orderNumber: 'TEST', type: 'reprint', items: [{ name: 'Printer set up', quantity: 1 }] }, bridgeId).catch(() => undefined)
      onBundle(await pullBundle())
      setStep(0)
      setMsg({ ok: name + ' added. A test ticket was sent.' })
    } catch (e) {
      setMsg({ error: (e as Error).message })
    }
  }

  const remove = async (p: Row) => {
    if (!confirm('Remove ' + p.name + '?')) return
    try {
      await be.del('/v1/Printer/' + p.id)
      onBundle(await pullBundle())
    } catch (e) {
      setMsg({ error: (e as Error).message })
    }
  }

  return (
    <div>
      <Notice {...msg} />
      {step === 0 && (
        <>
          <table className="count-table">
            <tbody>
              {mine.map((p) => (
                <tr key={p.id}>
                  <td>
                    <strong>{p.name}</strong>
                    <br />
                    <small className="muted">
                      {p.connectionType}
                      {p.ipAddress ? ' ' + p.ipAddress + ':' + (p.port ?? 9100) : ''} ·{' '}
                      {((p.channels as Row[]) ?? []).map((c) => (bundle.orderChannels.find((o) => o.id === c.channelId)?.name ?? '?') + ' ×' + c.copies).join(', ') || 'no channels'}
                    </small>
                  </td>
                  <td className="right">
                    <button className="secondary" onClick={() => void deviceApi.printKitchenTicket({ orderId: 'test', orderNumber: 'TEST', type: 'reprint', items: [{ name: 'Test ticket', quantity: 1 }] }, p.bridgeDeviceId || undefined).then(() => setMsg({ ok: 'Test sent' })).catch((e: Error) => setMsg({ error: e.message }))}>
                      Test
                    </button>{' '}
                    {allowed && (
                      <button className="danger-outline" onClick={() => void remove(p)}>
                        Remove
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {!mine.length && (
                <tr>
                  <td className="muted">No order printers yet. Orders are routed by station to the bridge's default kitchen printer.</td>
                </tr>
              )}
            </tbody>
          </table>
          <button className="primary big" disabled={!allowed} onClick={() => setStep(1)}>
            + Add order printer
          </button>
          {!allowed && <p className="muted small">Needs the "Admin on till" permission.</p>}
          <p className="muted small">Print order tickets from this till: {bundle.device.printOrderTickets === false ? 'off' : 'on'} (Back Office › Devices).</p>
        </>
      )}
      {step === 1 && (
        <div className="wizard">
          <h3>1. Printer type</h3>
          <div className="reason-list">
            {BRANDS.map((b) => (
              <button key={b.id} className={brand.id === b.id ? 'on' : ''} onClick={() => setBrand(b)}>
                {b.label}
              </button>
            ))}
          </div>
          <label>
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
          </label>
          <WizardNav onBack={() => setStep(0)} onNext={() => setStep(2)} nextDisabled={!name.trim()} />
        </div>
      )}
      {step === 2 && (
        <div className="wizard">
          <h3>2. Connection</h3>
          <div className="segmented full">
            <button className={conn.kind === 'tcp' ? 'on' : ''} onClick={() => setConn({ ...conn, kind: 'tcp' })}>
              Ethernet / Wi-Fi (IP)
            </button>
            <button className={conn.kind === 'virtual' ? 'on' : ''} onClick={() => setConn({ ...conn, kind: 'virtual' })}>
              Virtual (testing)
            </button>
          </div>
          {conn.kind === 'tcp' && (
            <div className="form-grid">
              <label>
                IP address
                <input value={conn.host} placeholder="192.168.1.50" onChange={(e) => setConn({ ...conn, host: e.target.value })} />
              </label>
              <label>
                Port
                <input value={conn.port} onChange={(e) => setConn({ ...conn, port: e.target.value })} />
              </label>
            </div>
          )}
          <button className="secondary" onClick={() => void detect()}>
            Detect devices
          </button>
          {discovered && <p className="muted small">{discovered}</p>}
          <WizardNav onBack={() => setStep(1)} onNext={() => setStep(3)} nextDisabled={conn.kind === 'tcp' && !/^[\w.-]+$/.test(conn.host.trim())} />
        </div>
      )}
      {step === 3 && (
        <div className="wizard">
          <h3>3. Order channels and copies</h3>
          <table className="count-table">
            <tbody>
              {bundle.orderChannels.map((c) => (
                <tr key={c.id}>
                  <td>{c.name}</td>
                  <td className="qty-stepper">
                    <button onClick={() => setChannels({ ...channels, [c.id]: Math.max(0, (channels[c.id] ?? 0) - 1) })}>−</button>
                    <span>{channels[c.id] ?? 0}</span>
                    <button onClick={() => setChannels({ ...channels, [c.id]: Math.min(5, (channels[c.id] ?? 0) + 1) })}>+</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">Categories are linked to order channels in Back Office. Each channel prints its own ticket.</p>
          <WizardNav onBack={() => setStep(2)} onNext={() => void finish()} nextLabel="Finish & test" nextDisabled={!Object.values(channels).some((c) => c > 0)} />
        </div>
      )}
    </div>
  )
}

function WizardNav({ onBack, onNext, nextDisabled, nextLabel = 'Next' }: { onBack: () => void; onNext: () => void; nextDisabled?: boolean; nextLabel?: string }) {
  return (
    <div className="row">
      <button className="secondary big" onClick={onBack}>
        Back
      </button>
      <button className="primary big" disabled={nextDisabled} onClick={onNext}>
        {nextLabel}
      </button>
    </div>
  )
}

function SyncTab({ bundle, onBundle }: { bundle: Bundle; onBundle: (b: Bundle) => void }) {
  const [queue, setQueue] = useState(offlineQueue)
  const [msg, setMsg] = useState<{ ok?: string; error?: string }>({})
  const sync = async () => {
    setMsg({})
    try {
      const r = await pushQueue()
      onBundle(await pullBundle())
      setQueue(offlineQueue())
      setMsg({ ok: 'Synced. ' + r.synced + ' offline sale(s) sent' + (r.failed ? ', ' + r.failed + ' failed' : '') + '.' })
    } catch (e) {
      setMsg({ error: (e as Error).message })
    }
  }
  const syncCards = async () => {
    const terminal = hardware().terminalId
    if (!terminal) return setMsg({ error: 'Assign a card terminal under Hardware first' })
    try {
      const r = await deviceApi.syncOffline(terminal)
      const results = r.items
        .filter((i) => i.state !== 'queued' && i.result)
        .map((i) => ({ queueId: i.queueId, status: i.state === 'synced' ? 'synced' : 'declined', providerRef: i.result?.processorTransactionId }))
        .slice(-100)
      if (results.length) await be.post('/v1/payments/offline-results', { results })
      setMsg({ ok: r.synced + ' approved, ' + results.filter((x) => x.status === 'declined').length + ' declined, ' + r.remaining + ' still waiting for the processor.' })
    } catch (e) {
      setMsg({ error: (e as Error).message })
    }
  }
  return (
    <div>
      <Notice {...msg} />
      <p>Last catalogue sync: {new Date(bundle.serverTime).toLocaleString()}</p>
      <p>
        {bundle.products.length} products · {bundle.categories.length} categories · {bundle.tenderTypes.length} tender types
      </p>
      <h3>Offline sales waiting to sync ({queue.length})</h3>
      <ul className="queue">
        {queue.map((q) => (
          <li key={q.clientRef}>
            {new Date(q.createdAt).toLocaleString()} · {q.staffName} · {(q.total / 100).toFixed(2)}
            {q.error && <span className="neg"> · {q.error}</span>}
          </li>
        ))}
      </ul>
      <button className="primary big" onClick={() => void sync()}>
        Sync now
      </button>
      <h3>Offline card payments (store and forward)</h3>
      <p className="muted">Card payments stored on the terminal while it was offline. Declined payments are the merchant's loss and appear on the Offline card payments report.</p>
      <button className="secondary" onClick={() => void syncCards()}>
        Sync offline card payments
      </button>
    </div>
  )
}

const profiles=[
 ['scale','avery-berkel-fx120','FX120 · serial adapter','scaleId'],
 ['scale','brecknell-6710u','6710U · COM2 / USB serial','scaleId'],
 ['pole-display','cd5220','A15 / C15 display pole','poleId'],
 ['receipt-printer','star-escpos','TSP100 / 143 · ESC/POS mode','receiptPrinterId'],
 ['receipt-printer','escpos-pos80','Duo · Built in Printer (SPI) simulation','receiptPrinterId'],
 ...(['Z series','P series','QD series'] as const).map(model=>['payment-terminal','dejavoo','Dejavoo '+model+' · simulator','terminalId',{adapter:'dejavoo',model,simulate:true}] as const),
 ...([['global-payments','Global Payments'],['worldpay','Worldpay'],['tyro','Tyro'],['westpac','Westpac'],['lloyds','Lloyds Cardnet'],['teya','Teya'],['optomany','Optomany'],['evo','EVO Payments'],['international-bancard','International Bancard'],['ryft','Ryft']] as const).map(([provider,label])=>['payment-terminal','provider',label+' · simulator','terminalId',{adapter:'provider',provider,simulate:true}] as const),
 ['caller-id','cid-modem','Caller ID unit · USB serial (blank port for simulator)',''],
 ['payment-terminal','mock','Air · Wi-Fi simulator','terminalId'],
 ['payment-terminal','mock','Pro+ · portable till simulator','terminalId'],
 ['payment-terminal','mock','Link · wired / Wi-Fi simulator','terminalId'],
 ['scanner','hid-keyboard-wedge','2D wireless · Bluetooth / USB dongle',''],
 ['scanner','hid-keyboard-wedge','Pro wireless · USB RF receiver',''],
]
function ConfigureDevice({done}:{done:(device:BridgeDeviceConfig,key:string)=>void}){
 const [choice,choose]=useState(0)
 const [port,setPort]=useState('COM2')
 const [host,setHost]=useState('')
 const [error,setError]=useState('')
 const [type,driver,name,key]=profiles[choice]
 const extra:Record<string,unknown>=(profiles[choice] as readonly unknown[])[4] as Record<string,unknown>|undefined??{}
 const serial=type==='scale'||type==='pole-display'||type==='caller-id'
 const network=driver==='star-escpos'
 async function configure(){
   try{
     const connection=serial&&port?{kind:'serial',path:port.toUpperCase(),baudRate:type==='caller-id'?1200:9600}:network&&host?{kind:'tcp',host,port:9100}:type==='payment-terminal'?{kind:'adapter'}:type==='scanner'?{kind:'hid-keyboard'}:{kind:'virtual'}
     if(serial&&port&&!/^COM[1-9]\d*$/i.test(port))throw Error('Enter COM port or leave empty for simulation')
     const device=await deviceApi.saveDevice({id:type+'-'+crypto.randomUUID().slice(0,8),type,driver,name,enabled:true,connection,settings:{...(type==='payment-terminal'?{adapter:'mock',...extra}:{}),...(serial&&type!=='caller-id'?{protocol:driver}:{})}})
     done(device,key)
     setError('')
   }catch(e){setError((e as Error).message)}
 }
 return <details><summary>Configure scales, scanners, printers and terminals</summary>
 <p>Use a dedicated POS network. Keep the till, network printers and terminals on the same subnet and Wi-Fi network. For Countertop 2 use an external printer. For Duo select a bridge printer. Native SPI and direct USB drivers are unavailable in the browser.</p>
 <select value={choice} onChange={e=>choose(Number(e.target.value))}>{profiles.map((p,i)=><option key={p[2]} value={i}>{p[2]}</option>)}</select>
 {serial&&<label>Serial port at 9600 baud (blank for simulator)<input value={port} onChange={e=>setPort(e.target.value)}/></label>}
 {network&&<label>Printer address from self-test (blank for simulator). Assign a static IP and connect the cash drawer to DK.<input value={host} onChange={e=>setHost(e.target.value)}/></label>}
 {type==='scanner'&&<p>Connect the receiver or pair over Bluetooth. Scan the manufacturer pairing barcode. Select keyboard output with Enter suffix. Turn off batch mode for live sales.</p>}
 <p>Test with a virtual device before connecting hardware. Payment profiles simulate transactions only: live provider connections need the provider's SDK, merchant credentials and certification.</p>
 <button className="secondary" onClick={()=>void configure()}>Add device</button><Notice error={error}/></details>
}
