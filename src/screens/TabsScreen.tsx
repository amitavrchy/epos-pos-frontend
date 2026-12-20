import { useEffect, useState } from 'react'
import { be, money, type Row } from '../lib/backend'
import type { Bundle } from '../lib/store'
import { Notice } from '../components/ui'

export type TabPick = { kind: 'tab'; number: number; transactionId?: string } | { kind: 'table'; id: string; name: string; transactionId?: string }

const minutesSince = (iso: string) => Math.round((Date.now() - new Date(iso).getTime()) / 60000)

const since = (iso: string) => {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000))
  if (mins < 60) return mins + 'm'
  const h = Math.floor(mins / 60)
  return h < 24 ? h + 'h ' + (mins % 60) + 'm' : Math.floor(h / 24) + 'd ' + (h % 24) + 'h'
}

/** Tabs and table plan on the till (F106, F107, S004/S005). Free cards are white; occupied cards are blue with timer and amount. */
export function TabsScreen({ bundle, onPick, onClose, title }: { bundle: Bundle; onPick: (p: TabPick) => void; onClose: () => void; title?: string }) {
  const currency = bundle.company.currency ?? 'GBP'
  // Service stage badge (F112): stage colour, minutes since the stage was set, alert when overdue.
  const stageBadge = (t: Row) => {
    const st = (bundle.serviceStages ?? []).find((x) => x.id === t.serviceStageId)
    if (!st || !t.serviceStageAt) return null
    const late = st.alertMinutes && minutesSince(t.serviceStageAt) >= st.alertMinutes
    return (
      <span className={'stage-badge' + (late ? ' late' : '')} style={{ background: st.colour || undefined }}>
        {st.name} · {since(t.serviceStageAt)}
      </span>
    )
  }
  const [,tick]=useState(0)
  useEffect(()=>{const timer=setInterval(()=>tick(n=>n+1),30000);return ()=>clearInterval(timer)},[])
  const showTabs = bundle.location.showTabs !== false && (bundle.location.numberOfTabs ?? 0) > 0
  const [view, setView] = useState<string>(showTabs ? 'tabs' : '')
  const [assigned, setAssigned] = useState<Row[]>([])
  const [plan, setPlan] = useState<Row | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    be.get<Row[]>('/v1/Transaction/AssignedTabs')
      .then(setAssigned)
      .catch((e: Error) => setError(e.message))
    be.get<Row>('/v1/TablePlan')
      .then((p) => {
        setPlan(p)
        setView((v) => v || p.seatingAreas[0]?.id || 'tabs')
      })
      .catch(() => setPlan(null))
  }, [])

  const tabs = Array.from({ length: showTabs ? Math.min(999, bundle.location.numberOfTabs) : 0 }, (_, i) => i + 1)
  const area: Row | undefined = plan?.seatingAreas.find((a: Row) => a.id === view)
  return (
    <div className="tabs-screen">
      <header className="tabs-head">
        <div className="segmented">
          {showTabs && (
            <button className={view === 'tabs' ? 'on' : ''} onClick={() => setView('tabs')}>
              TABS
            </button>
          )}
          {plan?.seatingAreas.map((a: Row) => (
            <button key={a.id} className={view === a.id ? 'on' : ''} onClick={() => setView(a.id)}>
              {String(a.name).toUpperCase()}
            </button>
          ))}
        </div>
        <span className="spacer" />
        {title && <strong className="tabs-title">{title}</strong>}
        <button className="secondary big" onClick={onClose}>
          Back to till
        </button>
      </header>
      <Notice error={error} />
      {view === 'tabs' && (
        <div className="tab-grid">
          {tabs.map((n) => {
            const t = assigned.find((a) => a.tabNumber === n)
            return (
              <button key={n} className={'tab-card' + (t ? ' occupied' : '')} onClick={() => onPick({ kind: 'tab', number: n, transactionId: t?.id })}>
                <span className="tab-number">{n}</span>
                {t ? (
                  <>
                    <span>{t.tabName || t.staffName}</span>
                    <span className="tab-meta">
                      {since(t.createdAt)} · {money(t.total, currency)}
                    </span>
                    {stageBadge(t)}
                  </>
                ) : (
                  <span className="tab-meta">Available</span>
                )}
              </button>
            )
          })}
        </div>
      )}
      {area && (
        <div className="table-floor">
          {(area.tables as Row[]).map((t) => (
            <button
              key={t.id}
              className={'floor-table ' + (t.shape ?? 'square') + (t.status === 'occupied' ? ' occupied' : '')}
              style={{ left: t.posX ?? 0, top: t.posY ?? 0, width: t.width ?? 80, height: t.height ?? 80 }}
              onClick={() => onPick({ kind: 'table', id: t.id, name: t.name, transactionId: t.transactionId ?? undefined })}
            >
              <strong>{t.name}</strong>
              {t.status === 'occupied' ? (
                <>
                  <small>
                    {since(t.openedAt)} · {money(t.total, currency)}
                    {t.covers ? ' · ' + t.covers + ' cov' : ''}
                  </small>
                  {stageBadge(t)}
                </>
              ) : (
                <small>{t.seats ?? ''} seats</small>
              )}
            </button>
          ))}
          {!area.tables.length && <p className="muted">No tables in this area. Build the table plan in Back Office.</p>}
        </div>
      )}
      {!showTabs && !plan?.seatingAreas.length && <p className="muted center">Tabs are disabled and there is no table plan for this location.</p>}
    </div>
  )
}
