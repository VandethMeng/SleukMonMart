import { useEffect, useMemo, useState } from 'react'
import type { ActionResult, ProductView, Snapshot } from '@sleuk/shared/types.ts'
import { formatKhr, formatUsd } from '@sleuk/shared/money.ts'
import { api, getToken, setToken, type ExtensionCatalog, type TenderCatalog } from './api'
import { Customer } from './Customer'
import { AdminDashboard } from './Admin'
import { frontendExtensions } from '../extensions/registry'

type Lang = 'en' | 'km'

export function App() {
  if (window.location.pathname.startsWith('/customer')) return <Customer />
  return <Cashier />
}

function Cashier() {
  const [lang, setLang] = useState<Lang>('en')
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const [products, setProducts] = useState<ProductView[]>([])
  const [catalog, setCatalog] = useState<ExtensionCatalog | null>(null)
  const [pin, setPin] = useState('')
  const [toast, setToast] = useState('')
  const [query, setQuery] = useState('')
  const [qty, setQty] = useState('1')
  const [view, setView] = useState<'sell' | 'stock' | 'report'>('sell')
  const [desk, setDesk] = useState<'admin' | 'till'>('till')
  const [tender, setTender] = useState<TenderCatalog | null>(null)
  const [age, setAge] = useState<{ id: string; nameEn: string; nameKm: string; minAge: number } | null>(null)
  const [matches, setMatches] = useState<ProductView[]>([])
  const t = (en: string, km: string) => (lang === 'km' ? km : en)

  const show = (text: string) => {
    setToast(text)
    window.setTimeout(() => setToast(''), 2400)
  }

  const apply = (result: ActionResult) => {
    if (result.snapshot) setSnap(result.snapshot)
    if (!result.ok) {
      if (result.code === 'AGE' && result.product) setAge(result.product)
      else if (result.code === 'MATCHES' && result.matches) setMatches(result.matches)
      else show(result.error)
      return false
    }
    if (result.toast) show(result.toast)
    return true
  }

  useEffect(() => {
    void api.extensions().then(setCatalog).catch(() => undefined)
    if (!getToken()) return
    void api.snapshot().then((res) => {
      if (res.ok) setSnap(res.snapshot)
      else setToken(null)
    })
  }, [])

  useEffect(() => {
    if (!snap?.user) return
    if (snap.user.perms.includes('report.admin')) setDesk('admin')
    void api.products().then((res) => res.ok && setProducts(res.products))
    const timer = setInterval(() => {
      void api.snapshot().then((res) => res.ok && setSnap(res.snapshot))
    }, 1200)
    return () => clearInterval(timer)
  }, [snap?.user?.id])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!snap?.shift || tender || age) return
      if (e.key === 'F1') document.getElementById('tender-cash')?.click()
      if (e.key === 'F2') document.getElementById('tender-card-edc')?.click()
      if (e.key === 'F3') document.getElementById('tender-khqr')?.click()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [snap?.shift, tender, age])

  const tenders = useMemo(() => {
    const perms = snap?.user?.perms || []
    return (catalog?.tenders || []).filter((item) => perms.includes(item.permission))
  }, [catalog, snap?.user])

  if (!snap?.user) {
    return (
      <main className="shell">
        <header className="bar">
          <div className="brand"><img src="/logo.jpg" alt="Sleuk Morn Coffee" /><span>Sleuk Mon Mart<small>ស្លឹកមន ម៉ាត</small></span></div>
          <span className="spacer" />
          <button className="lang" onClick={() => setLang(lang === 'en' ? 'km' : 'en')}>{lang === 'en' ? 'ខ្មែរ' : 'EN'}</button>
        </header>
        <section className="pin-wrap">
          <div className="card">
            <img className="login-logo" src="/logo.jpg" alt="Sleuk Morn Coffee" />
            <h1>{t('Cashier PIN', 'លេខសម្ងាត់')}</h1>
            <p className="hint">{t('Training: Dara 1234, Sokha 2468, Vanna 1357, Pisey 3579', 'សាកល្បង៖ Dara 1234, Sokha 2468, Vanna 1357, Pisey 3579')}</p>
            <div className="pin-display">{'•'.repeat(pin.length)}</div>
            <div className="keys">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', 'OK'].map((key) => (
                <button
                  key={key}
                  className={key === 'C' ? 'alt' : ''}
                  onClick={async () => {
                    if (key === 'C') return setPin('')
                    if (key === 'OK') {
                      const result = await api.login(pin)
                      setPin('')
                      if (result.ok && result.token) {
                        setToken(result.token)
                        if (result.snapshot) setSnap(result.snapshot)
                        if (result.toast) show(result.toast)
                      } else show(result.ok ? 'Login failed' : result.error)
                      return
                    }
                    setPin((prev) => (prev + key).slice(0, 6))
                  }}
                >
                  {key}
                </button>
              ))}
            </div>
          </div>
        </section>
        {toast ? <div className="toast">{toast}</div> : null}
      </main>
    )
  }

  if (snap.user.perms.includes('report.admin') && desk === 'admin') {
    return (
      <AdminDashboard
        lang={lang}
        snap={snap}
        onSell={() => setDesk('till')}
        onLang={() => setLang(lang === 'en' ? 'km' : 'en')}
        onLogout={async () => { await api.logout(); setToken(null); setSnap(null); setDesk('till') }}
      />
    )
  }

  if (!snap.shift && snap.user.perms.includes('shift.open')) {
    return <ShiftOpen lang={lang} onDone={(next) => setSnap(next)} onToast={show} toast={toast} />
  }

  if (!snap.user.perms.includes('sale.create')) {
    return <StockOnly lang={lang} snap={snap} onLogout={() => { setToken(null); setSnap(null) }} />
  }

  return (
    <main className="shell">
      <header className="bar">
        <div className="brand"><img src="/logo.jpg" alt="" /><span>{snap.storeNameEn}<small>{snap.storeNameKm}</small></span></div>
        <span className="pill">{snap.user.name} · {snap.user.role}</span>
        <span className="pill">1 USD = {formatKhr(snap.fxRate)}</span>
        <span className={`pill ${snap.hardware.printer === 'ready' ? '' : 'warn'}`}>Printer {snap.hardware.printer}</span>
        <span className="pill">EDC {snap.hardware.edc}</span>
        <span className="pill">Sync {snap.syncPending}</span>
        {catalog?.uiSlots.map((slot) => <span className="ext-chip" key={slot.id}>{lang === 'km' ? slot.labelKm : slot.labelEn}</span>)}
        {frontendExtensions.filter((ext) => ext.slot === 'status').map((ext) => <span key={ext.id}>{ext.render(lang)}</span>)}
        <span className="spacer" />
        {snap.user.perms.includes('report.admin') ? <button onClick={() => setDesk('admin')}>{t('Reports', 'របាយការណ៍')}</button> : null}
        {snap.user.perms.includes('stock.read') ? <button onClick={() => setView(view === 'stock' ? 'sell' : 'stock')}>{t('Stock', 'ស្តុក')}</button> : null}
        {snap.user.perms.includes('report.z') ? <button onClick={() => setView(view === 'report' ? 'sell' : 'report')}>{t('X report', 'របាយការណ៍')}</button> : null}
        <button onClick={() => window.open('/customer', 'customer', 'popup=yes,width=1024,height=768')}>{t('Customer', 'អតិថិជន')}</button>
        <button onClick={() => setLang(lang === 'en' ? 'km' : 'en')}>{lang === 'en' ? 'ខ្មែរ' : 'EN'}</button>
        <button onClick={async () => { await api.logout(); setToken(null); setSnap(null) }}>{t('Sign out', 'ចាកចេញ')}</button>
      </header>

      {snap.recovery ? <Recovery snap={snap} onDone={apply} /> : null}
      {snap.lowStock.length ? <div className="bar"><span className="pill warn">{t('Low stock', 'ស្តុកទាប')}: {snap.lowStock.map((s) => s.nameEn).join(', ')}</span></div> : null}

      {view === 'stock' ? <StockPanel lang={lang} onToast={show} canModify={snap.user.perms.includes('stock.grn')} /> : null}
      {view === 'report' ? <ReportPanel lang={lang} /> : null}
      {view === 'sell' ? (
        <section className="sale">
          <div className="ticket">
            <div className="parked">
              {snap.parked.map((item) => (
                <button key={item.id} onClick={async () => apply(await api.recall(item.id))}>{item.label} · {formatUsd(item.grandUsd)}</button>
              ))}
            </div>
            {(snap.order?.lines || []).map((line) => (
              <div className="line" key={line.id}>
                <div>
                  <b>{lang === 'km' ? line.nameKm : line.nameEn}</b>
                  <small>{line.sku} · {formatUsd(line.unitPrice)}</small>
                </div>
                <div className="qtybtns">
                  <button onClick={async () => apply(await api.qty(line.id, String(Number(line.qty) - 1)))}>−</button>
                  <span>{line.qty}</span>
                  <button onClick={async () => apply(await api.qty(line.id, String(Number(line.qty) + 1)))}>+</button>
                </div>
                <b>{formatUsd(line.extendedUsd)}</b>
              </div>
            ))}
            <div className="totals">
              <div>{t('Subtotal', 'សរុបរង')} {formatUsd(snap.order?.subtotalUsd || '0')}</div>
              <div>{t('Discount', 'បញ្ចុះ')} {formatUsd(snap.order?.discountUsd || '0')} {lang === 'km' ? snap.order?.promoNoteKm : snap.order?.promoNoteEn}</div>
              <div>{t('Tax included', 'ពន្ធរួម')} {formatUsd(snap.order?.taxUsd || '0')}</div>
              <div className="grand">{formatUsd(snap.order?.dueUsd || snap.order?.grandUsd || '0')}</div>
              <div>{t('Cash due', 'ត្រូវបង់')} {formatKhr(snap.order?.dueKhrCash || '0')}</div>
            </div>
            <div className="quick">
              {products.slice(0, 8).map((product) => (
                <button key={product.id} onClick={async () => apply(await api.add(product.id, qty))}>
                  <b>{lang === 'km' ? product.nameKm : product.nameEn}</b>
                  <small>{formatUsd(product.unitPrice)} · {product.barcode}</small>
                </button>
              ))}
            </div>
          </div>
          <div className="pad">
            <input
              autoFocus
              value={query}
              placeholder={t('Scan barcode or type SKU', 'ស្កេន ឬវាយ SKU')}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={async (e) => {
                if (e.key !== 'Enter') return
                const code = query.trim()
                setQuery('')
                if (code) apply(await api.scan(code, qty))
                setQty('1')
              }}
            />
            <div className="keys" style={{ marginTop: 8 }}>
              {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Qty', '0', '⌫'].map((key) => (
                <button
                  key={key}
                  className={key === 'Qty' || key === '⌫' ? 'alt' : ''}
                  onClick={() => {
                    if (key === '⌫') return setQuery((q) => q.slice(0, -1))
                    if (key === 'Qty') return setQty(query || '1')
                    setQuery((q) => q + key)
                  }}
                >
                  {key}
                </button>
              ))}
            </div>
            <p className="hint">{t('Quantity', 'ចំនួន')}: {qty}</p>
            <div className="tenders">
              {tenders.map((item) => (
                <button
                  id={`tender-${item.id}`}
                  key={item.id}
                  onClick={async () => {
                    if (item.id === 'khqr') {
                      apply(await api.tender('khqr', {}))
                      return
                    }
                    setTender(item)
                  }}
                >
                  {lang === 'km' ? item.labelKm : item.labelEn}
                </button>
              ))}
            </div>
            <div className="actions">
              <button className="ghost" onClick={async () => apply(await api.park(t('Held', 'ផ្អាក')))}>{t('Park', 'ផ្អាក')}</button>
              <button className="ghost" onClick={async () => apply(await api.voidSale())}>{t('Clear', 'លុប')}</button>
              <span />
            </div>
            <CloseShift lang={lang} onClosed={(next) => { setSnap(next); setView('sell') }} />
          </div>
        </section>
      ) : null}

      {tender ? <TenderModal lang={lang} tender={tender} due={snap.order?.dueUsd || '0'} onClose={() => setTender(null)} onDone={(result) => { if (apply(result)) setTender(null) }} /> : null}
      {age ? (
        <div className="modal-back">
          <div className="modal">
            <h2>{t(`Check ID, ${age.minAge}+`, `ពិនិត្យអត្តសញ្ញាណ ${age.minAge}+`)}</h2>
            <p>{lang === 'km' ? age.nameKm : age.nameEn}</p>
            <button className="wide" onClick={async () => { apply(await api.age(age.id, qty)); setAge(null); setQty('1') }}>{t('ID checked', 'បានពិនិត្យ')}</button>
            <button className="wide" onClick={() => setAge(null)}>{t('Cancel', 'បោះបង់')}</button>
          </div>
        </div>
      ) : null}
      {matches.length ? (
        <div className="modal-back">
          <div className="modal">
            <h2>{t('Choose item', 'ជ្រើសទំនិញ')}</h2>
            {matches.map((product) => (
              <button key={product.id} className="wide" onClick={async () => { apply(await api.add(product.id, qty)); setMatches([]) }}>{product.nameEn}</button>
            ))}
            <button className="wide" onClick={() => setMatches([])}>{t('Cancel', 'បោះបង់')}</button>
          </div>
        </div>
      ) : null}
      {toast ? <div className="toast">{toast}</div> : null}
    </main>
  )
}

function ShiftOpen({ lang, onDone, onToast, toast }: { lang: Lang; onDone: (s: Snapshot) => void; onToast: (s: string) => void; toast: string }) {
  const [usd, setUsd] = useState('50')
  const [khr, setKhr] = useState('200000')
  return (
    <main className="shell">
      <section className="shift-wrap">
        <div className="card">
          <h1>{lang === 'km' ? 'បើកវេន' : 'Open shift'}</h1>
          <label>USD float<input value={usd} onChange={(e) => setUsd(e.target.value)} /></label>
          <label>KHR float<input value={khr} onChange={(e) => setKhr(e.target.value)} /></label>
          <button className="wide" onClick={async () => {
            const result = await api.openShift(usd, khr)
            if (result.ok && result.snapshot) onDone(result.snapshot)
            else if (!result.ok) onToast(result.error)
          }}>{lang === 'km' ? 'បើក' : 'Open'}</button>
        </div>
      </section>
      {toast ? <div className="toast">{toast}</div> : null}
    </main>
  )
}

function CloseShift({ lang, onClosed }: { lang: Lang; onClosed: (s: Snapshot) => void }) {
  const [open, setOpen] = useState(false)
  const [usd, setUsd] = useState('')
  const [khr, setKhr] = useState('')
  const [reveal, setReveal] = useState('')
  if (!open) return <button className="wide" onClick={() => setOpen(true)}>{lang === 'km' ? 'រាប់ថតប្រាក់' : 'Blind close'}</button>
  return (
    <div className="modal-back">
      <div className="modal">
        <h2>{lang === 'km' ? 'រាប់ប្រាក់ដោយមិនមើលប្រព័ន្ធ' : 'Count the drawer'}</h2>
        <p>{lang === 'km' ? 'ប្រព័ន្ធមិនបង្ហាញចំនួនរំពឹងទុកមុនពេលបញ្ជូន' : 'Expected cash stays hidden until you submit.'}</p>
        <input placeholder="Counted USD" value={usd} onChange={(e) => setUsd(e.target.value)} />
        <input placeholder="Counted KHR" value={khr} onChange={(e) => setKhr(e.target.value)} />
        {reveal ? <p>{reveal}</p> : null}
        <button className="wide" onClick={async () => {
          const result = await api.closeShift(usd || '0', khr || '0')
          if (!result.ok) return setReveal(result.error)
          if (result.data) setReveal(`Expected ${formatUsd(result.data.expectedUsd)} / ${formatKhr(result.data.expectedKhr)}. Variance ${formatUsd(result.data.varianceUsd)} / ${formatKhr(result.data.varianceKhr)}`)
          if (result.snapshot) window.setTimeout(() => onClosed(result.snapshot!), 1800)
        }}>{lang === 'km' ? 'បញ្ជូន' : 'Submit count'}</button>
        <button className="wide" onClick={() => setOpen(false)}>{lang === 'km' ? 'បោះបង់' : 'Cancel'}</button>
      </div>
    </div>
  )
}

function TenderModal({ lang, tender, due, onClose, onDone }: { lang: Lang; tender: TenderCatalog; due: string; onClose: () => void; onDone: (r: ActionResult) => void }) {
  const [form, setForm] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = { amount: Number(due).toFixed(2), currency: 'USD', brand: 'VISA' }
    return init
  })
  const [quote, setQuote] = useState('')
  useEffect(() => {
    if (tender.id !== 'cash') return
    void api.quote(form.amount || '0', form.currency === 'KHR' ? 'KHR' : 'USD').then((res) => {
      if (res.ok && res.data) {
        setQuote(res.data.changeCurrency === 'KHR' ? `Change ${formatKhr(res.data.change)} · variance ${res.data.roundingVarianceKhr}` : `Change ${formatUsd(res.data.change)}`)
      }
    })
  }, [form.amount, form.currency, tender.id])

  return (
    <div className="modal-back">
      <div className="modal">
        <h2>{lang === 'km' ? tender.labelKm : tender.labelEn}</h2>
        {tender.fields.map((field) => (
          <label key={field.name}>
            {lang === 'km' ? field.labelKm : field.labelEn}
            {field.type === 'select' ? (
              <select value={form[field.name] || field.options?.[0] || ''} onChange={(e) => setForm({ ...form, [field.name]: e.target.value })}>
                {(field.options || []).map((opt) => <option key={opt}>{opt}</option>)}
              </select>
            ) : (
              <input value={form[field.name] || ''} onChange={(e) => setForm({ ...form, [field.name]: e.target.value })} />
            )}
          </label>
        ))}
        {tender.id === 'cash' ? (
          <div className="denoms">
            {(form.currency === 'KHR' ? ['5000', '10000', '20000', '50000', '100000'] : ['1', '5', '10', '20', '50', '100']).map((d) => (
              <button key={d} onClick={() => setForm({ ...form, amount: String(Number(form.amount || 0) + Number(d)) })}>{d}</button>
            ))}
            <button onClick={() => setForm({ ...form, amount: form.currency === 'KHR' ? '' : Number(due).toFixed(2) })}>Exact</button>
          </div>
        ) : null}
        {quote ? <p>{quote}</p> : null}
        <button className="wide" onClick={async () => onDone(await api.tender(tender.id, form))}>{lang === 'km' ? 'បញ្ជាក់' : 'Confirm'}</button>
        <button className="wide" onClick={onClose}>{lang === 'km' ? 'បោះបង់' : 'Cancel'}</button>
      </div>
    </div>
  )
}

function Recovery({ snap, onDone }: { snap: Snapshot; onDone: (r: ActionResult) => void }) {
  const [rrn, setRrn] = useState('')
  const [auth, setAuth] = useState('')
  if (!snap.recovery) return null
  return (
    <div className="bar">
      <span className="pill warn">Card result unknown · {formatUsd(snap.recovery.amountUsd)}</span>
      {snap.user?.perms.includes('tender.card_edc') ? <button onClick={async () => onDone(await api.inquiry(snap.recovery!.paymentId))}>Inquire</button> : null}
      <input placeholder="RRN" value={rrn} onChange={(e) => setRrn(e.target.value)} />
      <input placeholder="Auth" value={auth} onChange={(e) => setAuth(e.target.value)} />
      <button onClick={async () => onDone(await api.resolve({ paymentId: snap.recovery!.paymentId, rrn, auth, brand: 'CARD' }))}>Resolve slip</button>
      <select onChange={(e) => void api.sim(e.target.value)} defaultValue={snap.hardware.sim}>
        {['approve', 'decline', 'timeout', 'inquiry_found', 'inquiry_absent'].map((s) => <option key={s}>{s}</option>)}
      </select>
    </div>
  )
}

function StockPanel({ lang, onToast, canModify }: { lang: Lang; onToast: (s: string) => void; canModify: boolean }) {
  const [rows, setRows] = useState<Record<string, string | number | null>[]>([])
  const load = () => void api.stock().then((res) => res.rows && setRows(res.rows))
  useEffect(() => { load() }, [])
  return (
    <section className="stock">
      <h2>{lang === 'km' ? 'ស្តុក' : 'Stock ledger'}</h2>
      <table className="table">
        <thead><tr><th>SKU</th><th>Item</th><th>On hand</th><th>Expiry</th><th></th></tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={String(row.id)}>
              <td>{row.sku}</td>
              <td>{lang === 'km' ? row.name_km : row.name_en}</td>
              <td>{row.on_hand}</td>
              <td>{row.next_expiry}</td>
              <td>
                {canModify ? (
                  <>
                    <button onClick={async () => { const r = await api.receive({ productId: String(row.id), qty: '6', cost: '0.20', expiry: '', batchCode: 'GRN' }); onToast(r.ok ? r.toast || 'Received' : r.error); load() }}>+6</button>
                    <button onClick={async () => { const r = await api.writeOff({ productId: String(row.id), qty: '1', reason: 'damage' }); onToast(r.ok ? 'Written off' : r.error); load() }}>Damage 1</button>
                    <button onClick={async () => { const r = await api.count(String(row.id), String(row.on_hand)); onToast(r.ok ? 'Counted' : r.error); load() }}>Count</button>
                  </>
                ) : null}
                <button onClick={async () => { const r = await api.label(String(row.id)); onToast(r.ok ? r.toast || 'Label' : r.error) }}>Label</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

function StockOnly({ lang, snap, onLogout }: { lang: Lang; snap: Snapshot; onLogout: () => void }) {
  return (
    <main className="shell">
      <header className="bar">
        <div className="brand"><img src="/logo.jpg" alt="" /><span>{snap.storeNameEn}<small>{snap.user?.name}</small></span></div>
        <span className="spacer" />
        <button onClick={onLogout}>{lang === 'km' ? 'ចាកចេញ' : 'Sign out'}</button>
      </header>
      <StockPanel lang={lang} onToast={() => undefined} canModify={Boolean(snap.user?.perms.includes('stock.grn'))} />
    </main>
  )
}

function ReportPanel({ lang }: { lang: Lang }) {
  const [text, setText] = useState('')
  const [orders, setOrders] = useState<{ id: string; ticketNo: number; grandUsd: string; methods: string }[]>([])
  useEffect(() => {
    void api.report().then((res) => {
      if (res.ok && res.data) setText(`Tickets ${res.data.ticketCount} · Gross ${formatUsd(res.data.grossUsd)} · Rounding ${formatKhr(res.data.roundingKhr)} · Expected ${formatUsd(res.data.expectedUsd)} / ${formatKhr(res.data.expectedKhr)}`)
      else if (!res.ok) setText(res.error)
    })
    void api.recent().then((res) => res.ok && setOrders(res.orders))
  }, [])
  return (
    <section className="stock">
      <h2>{lang === 'km' ? 'របាយការណ៍វេន' : 'Shift report'}</h2>
      <p>{text}</p>
      {orders.map((order) => (
        <div className="line" key={order.id}>
          <span>#{order.ticketNo} · {order.methods}</span>
          <b>{formatUsd(order.grandUsd)}</b>
          <button onClick={async () => { const r = await api.refund(order.id); setText(r.ok ? r.toast || 'Refunded' : r.error) }}>Refund</button>
        </div>
      ))}
    </section>
  )
}
