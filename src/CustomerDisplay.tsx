import { useEffect, useState } from 'react'
import { config } from './config'
import { deviceApi, subscribeBridge, type BridgeEvent } from './lib/api'

interface ScreenState {
  mode: 'idle' | 'cart' | 'tip' | 'payment' | 'receipt-options' | 'thank-you'
  items: { name: string; quantity: number; unitPrice: number; total?: number }[]
  subtotal?: number
  tax?: number
  total: number
  tip?: number
  currency?: string
  idleMessage?: string
}

const DISPLAY_ID = 'customer-screen-1'
const TIP_PRESETS = [10, 15, 20]

/** Customer-facing screen: live cart, totals, tip selection, receipt options, idle screen. */
export function CustomerDisplay() {
  const [state, setState] = useState<ScreenState>({ mode: 'idle', items: [], total: 0 })
  const [connected, setConnected] = useState(false)
  const [chosenTip, setChosenTip] = useState<number | null>(null)

  useEffect(() => {
    deviceApi
      .health()
      .then(() => fetch(config.deviceServiceUrl + '/api/customer-display/' + DISPLAY_ID))
      .then((r) => r && r.json())
      .then((s) => s && setState(s as ScreenState))
      .catch(() => undefined)
    return subscribeBridge(
      ['customer-display'],
      (evt: BridgeEvent) => {
        if (evt.type === 'customer-display.state' && (!evt.deviceId || evt.deviceId === DISPLAY_ID)) setState(evt.data as ScreenState)
      },
      setConnected,
    )
  }, [])

  const send = (body: Record<string, unknown>) =>
    fetch(config.deviceServiceUrl + '/api/customer-display/' + DISPLAY_ID + '/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => undefined)

  const cur = state.currency ?? ''

  return (
    <div className={'customer mode-' + state.mode}>
      <div className="customer-status">{connected ? '' : 'Waiting for device bridge…'}</div>
      {state.mode === 'idle' && (
        <div className="idle">
          <h1>{state.idleMessage ?? 'Welcome'}</h1>
        </div>
      )}
      {(state.mode === 'cart' || state.mode === 'payment') && (
        <div className="customer-cart">
          <ul>
            {state.items.map((i, idx) => (
              <li key={idx}>
                <span>{i.quantity} x {i.name}</span>
                <span>{(i.total ?? i.quantity * i.unitPrice).toFixed(2)}</span>
              </li>
            ))}
          </ul>
          <div className="customer-total">Total {cur} {state.total.toFixed(2)}</div>
        </div>
      )}
      {state.mode === 'tip' && (
        <div className="tips">
          <h2>Add a tip?</h2>
          <div className="tip-buttons">
            {TIP_PRESETS.map((p) => (
              <button
                key={p}
                className={chosenTip === p ? 'active' : ''}
                onClick={() => {
                  setChosenTip(p)
                  void send({ action: 'tip-selected', tip: Math.round(state.total * p) / 100 })
                }}
              >
                {p}%
              </button>
            ))}
            <button onClick={() => void send({ action: 'tip-selected', tip: 0 })}>No tip</button>
          </div>
        </div>
      )}
      {state.mode === 'receipt-options' && (
        <div className="receipt-options">
          <h2>How would you like your receipt?</h2>
          {(['print', 'email', 'sms', 'none'] as const).map((o) => (
            <button key={o} onClick={() => void send({ action: 'receipt-option', option: o })}>
              {o === 'none' ? 'No receipt' : o}
            </button>
          ))}
        </div>
      )}
      {state.mode === 'thank-you' && <div className="idle"><h1>Thank you!</h1></div>}
    </div>
  )
}
