import { useState } from 'react'
import { be, sessions, staffSessionFrom, terminalFingerprint, type Row, type StaffSession } from '../lib/backend'
import { Keypad, Notice } from '../components/ui'
import { useKeyboardWedgeScanner } from '../lib/scanner'
import type { Bundle } from '../lib/store'

/** First-run: sign in with the Back Office account, pick a till licence and bind it to this terminal (F140). */
export function Activate({ onActivated }: { onActivated: () => void }) {
  const [code,setCode]=useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [userToken, setUserToken] = useState('')
  const [devices, setDevices] = useState<Row[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const login = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const s = await be.post<Row>('/v1/auth/login', { email, password,code }, 'none')
      setUserToken(s.accessToken)
      const list = await be.get<Row[]>('/v1/Device', { bearer: s.accessToken })
      setDevices(list.filter((d) => d.isEnabled !== false && d.deviceType !== 'kitchen_display'))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const activate = async (d: Row) => {
    setBusy(true)
    setError('')
    try {
      const fingerprint = terminalFingerprint()
      const r = await be.post<Row>('/v1/auth/devices/' + d.id + '/activate', { fingerprint }, { bearer: userToken })
      sessions.setDevice({ deviceToken: r.deviceToken, device: r.device, fingerprint })
      onActivated()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="login-screen">
      <div className="login-card">
        <div className="logo-mark">POS</div>
        <h1>Set up this till</h1>
        <Notice error={error} />
        {!userToken ? (
          <form onSubmit={(e) => void login(e)}>
            <input placeholder="Authenticator code (if enabled)" inputMode="numeric" value={code} onChange={e=>setCode(e.target.value)}/>
            <p className="muted">Sign in with your Back Office account to assign a till licence to this terminal.</p>
            <label>
              Email
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="username" />
            </label>
            <label>
              Password
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
            </label>
            <button className="primary big" disabled={busy}>
              {busy ? 'Signing in…' : 'Continue'}
            </button>
          </form>
        ) : (
          <>
            <p className="muted">Choose the till licence for this terminal.</p>
            <div className="device-list">
              {devices.map((d) => (
                <button key={d.id} className="device-choice" disabled={busy} onClick={() => void activate(d)}>
                  <strong>{d.name}</strong>
                  <small>{d.licenceStatus === 'bound' ? 'Licence in use (only this terminal can re-use it)' : 'Available'}</small>
                </button>
              ))}
              {!devices.length && <p className="muted">No devices. Add one in Back Office › Setup › Devices.</p>}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

/** Staff PIN login (S001). */
export function PinLogin({ bundle, onLogin, onDeactivate }: { bundle: Bundle; onLogin: (s: StaffSession) => void; onDeactivate: () => void }) {
  const [staff, setStaff] = useState<Row | null>(bundle.staff.length === 1 ? bundle.staff[0] : null)
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const [action,setAction]=useState('')
  const [typeId,setType]=useState('')
  const [result,setResult]=useState('')
  async function proceed(s:StaffSession){
    if(action){
      await be.post('/v1/Clocking',{action,typeId:typeId||undefined},{bearer:s.accessToken})
      setResult(s.staff.name+' clocked '+action)
      setPin('');setAction('');setType('');setStaff(null)
      return
    }
    sessions.setStaff(s)
    onLogin(s)
  }
  const submit = async (value = pin) => {
    if (!staff || value.length < 4) return
    setBusy(true)
    setError('')
    try {
      const r = await be.post<Row>('/v1/auth/staff-pin', { staffId: staff.id, pin: value }, 'device')
      const s = staffSessionFrom(r)
      await proceed(s)
    } catch (err) {
      setError((err as Error).message)
      setPin('')
    } finally {
      setBusy(false)
    }
  }

  // Swipe card login (F185): magstripe/RFID readers type the card number like a keyboard wedge.
  const cardLogin = async (cardNumber: string) => {
    if (!cardNumber.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      const s = staffSessionFrom(await be.post<Row>('/v1/auth/staff-card', { cardNumber: cardNumber.trim() }, 'device'))
      await proceed(s)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  useKeyboardWedgeScanner((scan) => void cardLogin(scan.code), { enabled: !busy })

  return (
    <div className="login-screen">
      <div className="login-card pin">
        <div className="pin-head">
          <div>
            <h1>{bundle.device.name}</h1>
            <span className="muted">{bundle.company.name} · {bundle.location.name}</span>
          </div>
        </div>
        <Notice error={error} />
        <Notice ok={result}/>
        <div className="segmented full">{['','in','out'].map(a=><button key={a} className={action===a?'on':''} onClick={()=>{setAction(a);setResult('');setPin('')}}>{a?'Clock '+a:'Log in'}</button>)}</div>
        {action==='in'&&<select value={typeId} onChange={e=>setType(e.target.value)}><option value="">Regular hours</option>{bundle.clockTypes?.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select>}
        {!staff ? (
          <div className="staff-grid">
            {bundle.staff.map((s) => (
              <button key={s.id} onClick={() => setStaff(s)}>
                <span className="avatar">{String(s.name).slice(0, 1).toUpperCase()}</span>
                {s.name}
              </button>
            ))}
            {!bundle.staff.length && <p className="muted">No staff are assigned to this location.</p>}
          </div>
        ) : (
          <>
            <button className="link" onClick={() => { setStaff(null); setPin('') }}>
              ← {staff.name}
            </button>
            <div className="pin-dots" aria-label="PIN">
              {Array.from({ length: Math.max(4, pin.length) }).map((_, i) => (
                <span key={i} className={i < pin.length ? 'on' : ''} />
              ))}
            </div>
            <Keypad
              value={pin}
              maxLength={8}
              onChange={(v) => {
                setPin(v)
              }}
              onEnter={() => void submit()}
            />
            {busy && <p className="muted">Checking…</p>}
          </>
        )}
        <button
          className="link small"
          onClick={() => {
            const c = prompt('Swipe card number (for readers that are not set up as a keyboard)')
            if (c) void cardLogin(c)
          }}
        >
          Log in with a swipe card
        </button>
        <button className="link small" onClick={() => confirm('Remove this till licence from this terminal? You will need a Back Office login to set it up again.') && onDeactivate()}>
          Deactivate this terminal
        </button>
      </div>
    </div>
  )
}
