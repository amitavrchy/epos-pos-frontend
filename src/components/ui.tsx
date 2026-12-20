import { useEffect, type ReactNode } from 'react'

export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={'modal' + (wide ? ' wide' : '')} role="dialog" aria-label={title}>
        <header>
          <h2>{title}</h2>
          <button className="icon" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>
  )
}

export function Notice({ error, ok }: { error?: string; ok?: string }) {
  if (error) return <div className="notice error">{error}</div>
  if (ok) return <div className="notice ok">{ok}</div>
  return null
}

/** On-screen numeric keypad (tender, quantities, PIN). Value is a digit string. */
export function Keypad({ value, onChange, decimal, onEnter, maxLength = 9 }: { value: string; onChange: (v: string) => void; decimal?: boolean; onEnter?: () => void; maxLength?: number }) {
  const press = (k: string) => {
    if (k === 'C') return onChange('')
    if (k === '⌫') return onChange(value.slice(0, -1))
    if (k === '.') {
      if (!decimal || value.includes('.')) return
      return onChange((value || '0') + '.')
    }
    if (value.length >= maxLength) return
    if (decimal && value.includes('.') && value.split('.')[1].length >= 3) return
    onChange(value + k)
  }
  const keys = ['7', '8', '9', '4', '5', '6', '1', '2', '3', decimal ? '.' : 'C', '0', '⌫']
  return (
    <div className="keypad">
      {keys.map((k) => (
        <button key={k} type="button" onClick={() => press(k)}>
          {k}
        </button>
      ))}
      {onEnter && (
        <button type="button" className="enter" onClick={onEnter}>
          Enter
        </button>
      )}
    </div>
  )
}

/** Keypad entry in "pence" style: digits shift in from the right (1234 -> 12.34). Returns minor units. */
export function MoneyPad({ minor, onChange, onEnter }: { minor: number; onChange: (v: number) => void; onEnter?: () => void }) {
  const digits = minor ? String(minor) : ''
  return <Keypad value={digits} onChange={(v) => onChange(Number(v.replace(/\D/g, '') || 0))} onEnter={onEnter} maxLength={8} />
}
