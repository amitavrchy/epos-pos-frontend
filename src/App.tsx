import { useCallback, useEffect, useState } from 'react'
import './App.css'
import { be, BackendError, sessions, type Row, type StaffSession } from './lib/backend'
import { cachedBundle, pullBundle, type Bundle } from './lib/store'
import { CustomerDisplay } from './CustomerDisplay'
import { Activate, PinLogin } from './screens/Login'
import { FloatPrompt } from './screens/CashScreen'
import { Till } from './screens/Till'

/** Till app flow: licence activation → catalogue sync → staff PIN → opening float → till (S001-S003). */
function TillApp() {
  const [activated, setActivated] = useState(() => !!sessions.device())
  const [bundle, setBundle] = useState<Bundle | null>(cachedBundle)
  const [staff, setStaff] = useState<StaffSession | null>(sessions.staff)
  const [tillOpen, setTillOpen] = useState<boolean | null>(null)
  const [error, setError] = useState('')

  const deactivate = useCallback(() => {
    sessions.setDevice(null)
    sessions.setStaff(null)
    localStorage.removeItem('pos.bundle')
    setBundle(null)
    setStaff(null)
    setActivated(false)
  }, [])

  // Sync catalogue + settings whenever the till starts (cloud sync on open, BL077).
  useEffect(() => {
    if (!activated) return
    pullBundle()
      .then((b) => {
        setBundle(b)
        setError('')
      })
      .catch((e: BackendError) => {
        if (e.status === 401 || e.status === 403) deactivate()
        else setError(e.message)
      })
  }, [activated, deactivate])

  // Opening float check (F038).
  useEffect(() => {
    if (!staff || !bundle) return
    be.get<Row>('/v1/end-of-day/' + bundle.device.id + '/current')
      .then((c) => setTillOpen(!c.needsFloat))
      .catch((e: BackendError) => {
        if (e.status === 401) {
          sessions.setStaff(null)
          setStaff(null)
        } else setTillOpen(true) // offline: allow trading on the open day
      })
  }, [staff, bundle])

  const logout = () => {
    sessions.setStaff(null)
    setStaff(null)
    setTillOpen(null)
  }

  if (!activated) return <Activate onActivated={() => setActivated(true)} />
  if (!bundle)
    return (
      <div className="login-screen">
        <div className="login-card">
          <h1>Connecting…</h1>
          {error && (
            <>
              <p className="notice error">{error}</p>
              <button className="primary big" onClick={() => window.location.reload()}>
                Retry
              </button>
              <button className="link" onClick={deactivate}>
                Deactivate this terminal
              </button>
            </>
          )}
        </div>
      </div>
    )
  if (!staff) return <PinLogin bundle={bundle} onLogin={setStaff} onDeactivate={deactivate} />
  if (tillOpen === null) return <div className="login-screen"><div className="login-card"><h1>Loading…</h1></div></div>
  if (!tillOpen) return <FloatPrompt bundle={bundle} onOpened={() => setTillOpen(true)} onLogout={logout} />
  return <Till bundle={bundle} staff={staff} onBundle={setBundle} onLogout={logout} onDayClosed={() => setTillOpen(false)} />
}

export default function App() {
  if (window.location.pathname.startsWith('/customer-display')) return <CustomerDisplay />
  return <TillApp />
}
