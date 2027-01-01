import { useEffect, useMemo, useRef, useState } from 'react'
import type { ActionResult, LineView, ProductView, Snapshot, XReport } from '@sleuk/shared/types.ts'
import { formatKhr, formatUsd, khrCashFromUsd } from '@sleuk/shared/money.ts'
import { api, getToken, setToken, type ExtensionCatalog, type TenderCatalog } from './api'
import { Customer } from './Customer'
import { AdminDashboard } from './Admin'
import { StaffDashboard } from './StaffDashboard'
import { InventoryPanel } from './Inventory'
import { frontendExtensions } from '../extensions/registry'
import { BarChart, ChartGrid, DonutChart, FilterChip, LineChart, StatCard, StatGrid } from './Charts'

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
  const [username, setUsername] = useState('')
  const [pin, setPin] = useState('')
  const [toast, setToast] = useState('')
  const [query, setQuery] = useState('')
  const [qty, setQty] = useState('1')
  const [qtyFresh, setQtyFresh] = useState(true)
  const [padTarget, setPadTarget] = useState<'qty' | 'code'>('code')
  const [selectedLineId, setSelectedLineId] = useState<string | null>(null)
  const qtyRef = useRef<HTMLInputElement>(null)
  const skuRef = useRef<HTMLInputElement>(null)
  const [view, setView] = useState<'sell' | 'stock' | 'report' | 'inventory'>('sell')
  const [desk, setDesk] = useState<'home' | 'till'>('home')
  const [tender, setTender] = useState<TenderCatalog | null>(null)
  const [age, setAge] = useState<{ id: string; nameEn: string; nameKm: string; minAge: number } | null>(null)
  const [matches, setMatches] = useState<ProductView[]>([])
  const [printAsk, setPrintAsk] = useState<{ orderId: string; ticketNo: number } | null>(null)
  const [photos, setPhotos] = useState<Record<string, string>>({})
  const photoIds = useRef(new Set<string>())
  const t = (en: string, km: string) => (lang === 'km' ? km : en)
  const welcomeUser = (name: string) => t(`Welcome ${name}`, `សូមស្វាគមន៍ ${name}`)

  const show = (text: string) => {
    setToast(text)
    window.setTimeout(() => setToast(''), 2400)
  }

  const submitLogin = async () => {
    const result = await api.login(username, pin)
    setPin('')
    if (result.ok && result.token) {
      setToken(result.token)
      setView('sell')
      setDesk('home')
      if (result.snapshot) setSnap(result.snapshot)
      show(welcomeUser(result.snapshot?.user?.username || username))
    } else show(result.ok ? 'Login failed' : result.error)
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
    if (result.printAsk) setPrintAsk(result.printAsk)
    void api.products().then((res) => res.ok && setProducts(res.products))
    return true
  }

  useEffect(() => {
    void api.extensions().then(setCatalog).catch(() => undefined)
    if (!getToken()) return
    void api.snapshot().then((res) => {
      if (res.ok) {
        setSnap(res.snapshot)
        if (res.snapshot.printAsk) setPrintAsk(res.snapshot.printAsk)
      } else setToken(null)
    })
  }, [])

  useEffect(() => {
    if (!snap?.user) return
    setDesk('home')
    setView((current) => {
      if (current === 'report' && !snap.user?.perms.includes('report.z')) return 'sell'
      if (current === 'inventory' && !snap.user?.perms.includes('stock.grn')) return 'sell'
      if (current === 'stock' && !snap.user?.perms.includes('stock.read')) return 'sell'
      return current
    })
    void api.products().then((res) => res.ok && setProducts(res.products))
    const timer = setInterval(() => {
      void api.snapshot().then((res) => {
        if (!res.ok) return
        setSnap(res.snapshot)
        if (res.snapshot.printAsk) setPrintAsk(res.snapshot.printAsk)
      })
      void api.products().then((res) => res.ok && setProducts(res.products))
    }, 1200)
    return () => clearInterval(timer)
  }, [snap?.user?.id])

  useEffect(() => {
    const needed = products.filter((product) => product.hasPhoto && !photoIds.current.has(product.id))
    if (!needed.length) return
    let cancelled = false
    for (const product of needed) photoIds.current.add(product.id)
    void Promise.all(needed.map(async (product) => [product.id, await api.photoBlob(product.id)] as const)).then((pairs) => {
      if (cancelled) {
        for (const [id, url] of pairs) {
          photoIds.current.delete(id)
          if (url) URL.revokeObjectURL(url)
        }
        return
      }
      setPhotos((prev) => {
        const next = { ...prev }
        for (const [id, url] of pairs) {
          if (url) next[id] = url
          else photoIds.current.delete(id)
        }
        return next
      })
    })
    return () => {
      cancelled = true
    }
  }, [products])

  const photosRef = useRef(photos)
  photosRef.current = photos
  useEffect(() => () => {
    for (const url of Object.values(photosRef.current)) URL.revokeObjectURL(url)
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!snap?.shift || tender || age) return
      if (e.key === 'F1') document.getElementById('tender-cash')?.click()
      if (e.key === 'F2') document.getElementById('tender-card-edc')?.click()
      if (e.key === 'F3') document.getElementById('tender-aba')?.click()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [snap?.shift, tender, age])

  const tenders = useMemo(() => {
    const perms = snap?.user?.perms || []
    return (catalog?.tenders || []).filter((item) => perms.includes(item.permission))
  }, [catalog, snap?.user])

  const lines = snap?.order?.lines || []
  const selectedLine = lines.find((line) => line.id === selectedLineId) || null
  const cleanQty = () => {
    const next = Number(qty)
    if (!Number.isFinite(next) || next <= 0) return ''
    return String(next)
  }
  const nextAddQty = selectedLine ? '1' : (cleanQty() || '1')

  useEffect(() => {
    if (!lines.length) {
      setSelectedLineId(null)
      return
    }
    if (!selectedLineId || !lines.some((line) => line.id === selectedLineId)) {
      const last = lines[lines.length - 1]
      setSelectedLineId(last.id)
      setQty(String(Number(last.qty)))
      setQtyFresh(true)
    }
  }, [lines, selectedLineId])

  const focusSku = () => {
    setPadTarget('code')
    window.setTimeout(() => skuRef.current?.focus(), 0)
  }

  const selectLine = (line: LineView) => {
    setSelectedLineId(line.id)
    setQty(String(Number(line.qty)))
    setQtyFresh(true)
    setPadTarget('qty')
    window.setTimeout(() => qtyRef.current?.focus(), 0)
  }

  const afterAdd = (result: ActionResult, productId?: string) => {
    if (!apply(result)) return false
    const added = productId
      ? result.snapshot?.order?.lines.find((line) => line.productId === productId)
      : result.snapshot?.order?.lines.at(-1)
    if (added) {
      setSelectedLineId(added.id)
      setQty(String(Number(added.qty)))
      setQtyFresh(true)
    } else {
      setQty('1')
      setQtyFresh(true)
    }
    focusSku()
    return true
  }

  const applyBuyQty = async () => {
    const next = cleanQty()
    if (!next) {
      show(t('Qty must be above 0', 'ចំនួនត្រូវធំជាង ០'))
      return
    }
    if (selectedLineId) {
      const result = await api.qty(selectedLineId, next)
      if (apply(result)) {
        setQty(next)
        setQtyFresh(true)
        show(t(`Qty ${next}`, `ចំនួន ${next}`))
      }
      return
    }
    setQty(next)
    setQtyFresh(true)
    show(t(`Next qty ${next}`, `ចំនួនបន្ទាប់ ${next}`))
  }

  const changeLineQty = async (line: LineView, next: string) => {
    const result = await api.qty(line.id, next)
    if (!apply(result)) return
    if (Number(next) <= 0) {
      setSelectedLineId(null)
      setQty('1')
      setQtyFresh(true)
      focusSku()
      return
    }
    setSelectedLineId(line.id)
    setQty(String(Number(next)))
    setQtyFresh(true)
  }

  if (!snap?.user) {
    return (
      <main className="shell">
        <header className="bar">
          <div className="brand"><img src="/logo.jpg" alt="ស្លឹកមន ម៉ាត" /><span>ស្លឹកមន ម៉ាត</span></div>
          <div className="bar-actions">
            <button className="lang" onClick={() => setLang(lang === 'en' ? 'km' : 'en')}>{lang === 'en' ? 'ខ្មែរ' : 'EN'}</button>
          </div>
        </header>
        <section className="pin-wrap">
          <div className="card text-center">
            <img className="login-logo" src="/logo.jpg" alt="Sleuk Morn Coffee" />
            <h1 className="text-[28px] font-bold tracking-tight">{t('Welcome', 'សូមស្វាគមន៍')}</h1>
            <label className="login-user">{t('Username', 'ឈ្មោះអ្នកប្រើ')}
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 24))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') document.getElementById('login-pin')?.focus()
                }}
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
              />
            </label>
            <label className="login-user">{t('PIN', 'លេខសម្ងាត់')}
              <input
                id="login-pin"
                type="password"
                inputMode="numeric"
                autoComplete="current-password"
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submitLogin()
                }}
              />
            </label>
            <div className="keys">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', 'OK'].map((key) => (
                <button
                  key={key}
                  className={key === 'C' ? 'alt' : ''}
                  onClick={async () => {
                    if (key === 'C') return setPin('')
                    if (key === 'OK') {
                      await submitLogin()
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

  if (desk === 'home') {
    const closeHome = async () => {
      const result = await api.logout()
      if (!result.ok) return show(result.error)
      setToken(null)
      setSnap(null)
      setDesk('home')
      setView('sell')
    }
    if (snap.user.perms.includes('report.admin')) {
      return (
        <AdminDashboard
          lang={lang}
          snap={snap}
          onSell={() => setDesk('till')}
          onLang={() => setLang(lang === 'en' ? 'km' : 'en')}
          onLogout={() => void closeHome()}
          toast={toast}
        />
      )
    }
    return (
      <StaffDashboard
        lang={lang}
        snap={snap}
        onSell={() => setDesk('till')}
        onLang={() => setLang(lang === 'en' ? 'km' : 'en')}
        onLogout={() => void closeHome()}
        toast={toast}
      />
    )
  }

  if (snap.blockedShift && snap.user.perms.includes('shift.open') && !snap.user.perms.includes('shift.view_variance')) {
    return (
      <ShiftBusy
        lang={lang}
        name={snap.user.username}
        blocked={snap.blockedShift}
        onLogout={async () => {
          const result = await api.logout()
          if (!result.ok) return show(result.error)
          setToken(null)
          setSnap(null)
        }}
        toast={toast}
      />
    )
  }

  if (!snap.shift && snap.user.perms.includes('shift.open')) {
    return <ShiftOpen lang={lang} userName={snap.user.username} canReport onReports={() => setDesk('home')} onDone={(next) => setSnap(next)} onToast={show} toast={toast} />
  }

  if (!snap.user.perms.includes('sale.create')) {
    return <StockOnly lang={lang} snap={snap} onLogout={async () => { await api.logout(); setToken(null); setSnap(null); setView('sell') }} />
  }

  return (
    <main className="shell">
      <header className="bar">
        <div className="brand"><img src="/logo.jpg" alt="" /><span>{snap.storeNameKm}</span></div>
        <div className="bar-meta">
          <span className="pill">{welcomeUser(snap.user.username)}</span>
          {snap.shift ? <span className="pill">{t('On duty', 'កំពុងវេន')}: {snap.shift.cashierName}</span> : null}
          <span className="pill">1 USD = {formatKhr(snap.fxRate)}</span>
          <span className={`pill ${snap.hardware.printer === 'ready' ? '' : 'warn'}`}>Printer {snap.hardware.printer}</span>
          <span className="pill">EDC {snap.hardware.edc}</span>
          <span className="pill">Sync {snap.syncPending}</span>
          {catalog?.uiSlots.map((slot) => <span className="ext-chip" key={slot.id}>{lang === 'km' ? slot.labelKm : slot.labelEn}</span>)}
          {frontendExtensions.filter((ext) => ext.slot === 'status').map((ext) => <span key={ext.id}>{ext.render(lang)}</span>)}
        </div>
        <div className="bar-actions">
          <button onClick={() => setDesk('home')}>{t('Dashboard', 'ផ្ទាំងគ្រប់គ្រង')}</button>
          {snap.user.perms.includes('stock.grn') ? <button onClick={() => setView(view === 'inventory' ? 'sell' : 'inventory')}>{t('Inventory', 'ស្តុក')}</button> : snap.user.perms.includes('stock.read') ? <button onClick={() => setView(view === 'stock' ? 'sell' : 'stock')}>{t('Stock', 'ស្តុក')}</button> : null}
          {view !== 'sell' ? <button onClick={() => setView('sell')}>{t('Sell', 'លក់')}</button> : null}
          {snap.user.perms.includes('report.z') ? <button onClick={() => setView(view === 'report' ? 'sell' : 'report')}>{t('X report', 'របាយការណ៍')}</button> : null}
          <button onClick={() => window.open('/customer', 'customer', 'popup=yes,width=1024,height=768')}>{t('Customer', 'អតិថិជន')}</button>
          <button onClick={() => setLang(lang === 'en' ? 'km' : 'en')}>{lang === 'en' ? 'ខ្មែរ' : 'EN'}</button>
          <button onClick={async () => {
            const result = await api.logout()
            if (!result.ok) return show(result.error)
            setToken(null)
            setSnap(null)
            setView('sell')
            setDesk('home')
          }}>{t('Sign out', 'ចាកចេញ')}</button>
        </div>
      </header>

      {snap.recovery ? <Recovery snap={snap} onDone={apply} /> : null}
      {snap.lowStock.length ? <div className="alert-strip">{t('Low stock', 'ស្តុកទាប')}: {snap.lowStock.map((s) => s.nameEn).join(', ')}</div> : null}

      {view === 'stock' ? <StockPanel lang={lang} onToast={show} /> : null}
      {view === 'inventory' ? <InventoryPanel lang={lang} padded perms={snap.user.perms} /> : null}
      {view === 'report' ? <ReportPanel lang={lang} canRefund={snap.user.perms.includes('refund.create')} /> : null}
      {view === 'sell' ? (
        <section className="sale">
          <div className="ticket">
            <div className="ticket-head">
              <h2>{t('Cart', 'កន្ត្រក')}</h2>
              <p className="hint">{t('Qty is the − / + number.', 'ចំនួនគឺលេខ − / +។')}</p>
            </div>
            <ParkedSales lang={lang} parked={snap.parked} onRecall={async (id) => apply(await api.recall(id))} />
            {lines.length ? (
              <div className="ticket-lines">
                {lines.map((line) => (
                  <div className={`line ${line.id === selectedLineId ? 'on' : ''}`} key={line.id} onClick={() => selectLine(line)}>
                    <ProductPhoto src={photos[line.productId]} />
                    <div>
                      <b>{lang === 'km' ? line.nameKm : line.nameEn}</b>
                      <small>{formatUsd(line.unitPrice)}</small>
                    </div>
                    <div className="qtybtns" onClick={(event) => event.stopPropagation()}>
                      <small>{t('Qty', 'ចំនួន')}</small>
                      <button onClick={async () => changeLineQty(line, String(Number(line.qty) - 1))}>−</button>
                      <span>{Number(line.qty)}</span>
                      <button onClick={async () => changeLineQty(line, String(Number(line.qty) + 1))}>+</button>
                    </div>
                    <b>{formatUsd(line.extendedUsd)}</b>
                  </div>
                ))}
              </div>
            ) : <p className="hint">{t('Scan, type barcode, or tap an item.', 'ស្កេន វាយបាកូដ ឬចុចទំនិញ។')}</p>}
            <div className="totals">
              <div>{t('Subtotal', 'សរុបរង')} {formatUsd(snap.order?.subtotalUsd || '0')}</div>
              <div>{t('Discount', 'បញ្ចុះ')} {formatUsd(snap.order?.discountUsd || '0')} {lang === 'km' ? snap.order?.promoNoteKm : snap.order?.promoNoteEn}</div>
              <div>{t('Tax included', 'ពន្ធរួម')} {formatUsd(snap.order?.taxUsd || '0')}</div>
              <div className="grand">{formatUsd(snap.order?.grandUsd || '0')}</div>
              <div>{t('Cash due', 'ត្រូវបង់')} {formatKhr(snap.order ? khrCashFromUsd(snap.order.grandUsd, snap.fxRate) : '0')}</div>
            </div>
            <div className="quick">
              {products.map((product) => (
                <button key={product.id} disabled={Number(product.onHand) <= 0} onClick={async () => afterAdd(await api.add(product.id, nextAddQty), product.id)}>
                  <ProductPhoto src={photos[product.id]} />
                  <span>
                    <b>{lang === 'km' ? product.nameKm : product.nameEn}</b>
                    <small>{formatUsd(product.salePrice || product.unitPrice)} · {Number(product.onHand) <= 0 ? t('Out of stock', 'អស់ស្តុក') : `${product.onHand} ${t('left', 'នៅសល់')}`}</small>
                    {product.discountKind && product.discountKind !== 'none' ? <small>{product.discountKind === 'percent' ? `${Number(product.discountValue)}% ${t('off', 'បញ្ចុះ')}` : `${formatUsd(product.discountValue)} ${t('off', 'បញ្ចុះ')}`}</small> : null}
                    {!selectedLine && Number(nextAddQty) !== 1 ? <small>{t(`Add ${nextAddQty}`, `បន្ថែម ${nextAddQty}`)}</small> : null}
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="pad">
            <label className="pad-label">
              {selectedLine
                ? t(`Qty · ${selectedLine.nameEn}`, `ចំនួន · ${selectedLine.nameKm}`)
                : t('Next qty', 'ចំនួនបន្ទាប់')}
              <input
                ref={qtyRef}
                inputMode="decimal"
                value={qty}
                onFocus={() => setPadTarget('qty')}
                onClick={() => setPadTarget('qty')}
                onChange={(e) => { setQty(e.target.value.replace(/[^\d.]/g, '')); setQtyFresh(false) }}
                onKeyDown={async (e) => {
                  if (e.key !== 'Enter') return
                  e.preventDefault()
                  await applyBuyQty()
                }}
              />
            </label>
            <p className="hint">
              {selectedLine
                ? t('Type qty, then tap Set.', 'វាយចំនួន រួចចុច កំណត់។')
                : t('Set qty, then add an item.', 'កំណត់ចំនួន រួចបន្ថែមទំនិញ។')}
            </p>
            <button className="wide set-qty" onClick={() => void applyBuyQty()}>
              {t('Set qty', 'កំណត់ចំនួន')}
            </button>
            <label className="pad-label">
              {t('Barcode', 'បាកូដ')}
              <input
                ref={skuRef}
                autoFocus
                value={query}
                placeholder={t('Scan or type barcode', 'ស្កេន ឬវាយបាកូដ')}
                onFocus={() => setPadTarget('code')}
                onClick={() => setPadTarget('code')}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={async (e) => {
                  if (e.key !== 'Enter') return
                  const code = query.trim()
                  setQuery('')
                  if (code) afterAdd(await api.scan(code, nextAddQty))
                }}
              />
            </label>
            <p className="hint">{padTarget === 'qty' ? t('Pad: qty', 'បន្ទះ៖ ចំនួន') : t('Pad: barcode', 'បន្ទះ៖ បាកូដ')}</p>
            <div className="keys pad-keys">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0'].map((key) => (
                <button
                  key={key}
                  className={key === '⌫' ? 'alt' : ''}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    const typingQty = padTarget === 'qty' || document.activeElement === qtyRef.current
                    if (typingQty) {
                      setPadTarget('qty')
                      if (key === '⌫') {
                        setQty((current) => current.slice(0, -1))
                        setQtyFresh(false)
                      } else {
                        setQty((current) => (qtyFresh ? key : `${current}${key}`).slice(0, 6))
                        setQtyFresh(false)
                      }
                      qtyRef.current?.focus()
                      return
                    }
                    if (key === '⌫') setQuery((q) => q.slice(0, -1))
                    else setQuery((q) => q + key)
                    skuRef.current?.focus()
                  }}
                >
                  {key}
                </button>
              ))}
            </div>
            <div className="tenders">
              {tenders.map((item) => (
                <button
                  id={`tender-${item.id}`}
                  key={item.id}
                  onClick={async () => {
                    if (item.id === 'aba') {
                      apply(await api.tender('aba', {}))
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
              <button className="ghost" onClick={async () => { if (apply(await api.park(t('Held', 'ផ្អាក')))) { setSelectedLineId(null); setQty('1'); setQtyFresh(true); focusSku() } }}>{t('Park', 'ផ្អាក')}</button>
              <button className="ghost" onClick={async () => { if (apply(await api.voidSale())) { setSelectedLineId(null); setQty('1'); setQtyFresh(true); focusSku() } }}>{t('Clear', 'លុប')}</button>
              <span />
            </div>
            <ParkedSales lang={lang} parked={snap.parked} onRecall={async (id) => apply(await api.recall(id))} />
            <CloseShift lang={lang} canSeeVariance={snap.user.perms.includes('shift.view_variance')} onClosed={async (next) => {
              setSnap(next)
              setView('sell')
              if (snap.user && !snap.user.perms.includes('shift.view_variance')) {
                await api.logout()
                setToken(null)
                setSnap(null)
              }
            }} />
          </div>
        </section>
      ) : null}

      {tender ? <TenderModal lang={lang} tender={tender} due={snap.order?.dueUsd || '0'} onClose={() => setTender(null)} onDone={(result) => { if (apply(result)) setTender(null) }} /> : null}
      {snap.abaWait ? (
        <div className="modal-back">
          <div className="modal">
            <h2>ABA</h2>
            <p>{t('Customer scans the QR on the desk.', 'អតិថិជនស្កេន QR នៅលើតុ។')}</p>
            <p className="grand">{formatUsd(snap.abaWait.amountUsd)}</p>
            <button className="wide" onClick={async () => apply(await api.abaConfirm())}>{t('Payment received', 'បានទទួលប្រាក់')}</button>
            <button className="wide ghost" onClick={async () => apply(await api.abaCancel())}>{t('Cancel', 'បោះបង់')}</button>
          </div>
        </div>
      ) : null}
      {age ? (
        <div className="modal-back">
          <div className="modal">
            <h2>{t(`Check ID, ${age.minAge}+`, `ពិនិត្យអត្តសញ្ញាណ ${age.minAge}+`)}</h2>
            <p>{lang === 'km' ? age.nameKm : age.nameEn}</p>
            <button className="wide" onClick={async () => { afterAdd(await api.age(age.id, nextAddQty), age.id); setAge(null) }}>{t('ID checked', 'បានពិនិត្យ')}</button>
            <button className="wide ghost" onClick={() => setAge(null)}>{t('Cancel', 'បោះបង់')}</button>
          </div>
        </div>
      ) : null}
      {matches.length ? (
        <div className="modal-back">
          <div className="modal">
            <h2>{t('Choose item', 'ជ្រើសទំនិញ')}</h2>
            {matches.map((product) => (
              <button key={product.id} className="wide match-item" onClick={async () => { afterAdd(await api.add(product.id, nextAddQty), product.id); setMatches([]) }}>
                <ProductPhoto src={photos[product.id]} />
                <span>{lang === 'km' ? product.nameKm : product.nameEn}</span>
              </button>
            ))}
            <button className="wide ghost" onClick={() => setMatches([])}>{t('Cancel', 'បោះបង់')}</button>
          </div>
        </div>
      ) : null}
      {printAsk ? (
        <div className="modal-back">
          <div className="modal">
            <h2>{t('Print receipt?', 'បោះពុម្ពបង្កាន់ដៃ?')}</h2>
            <p>{t(`Print ticket #${printAsk.ticketNo}?`, `បោះពុម្ពបង្កាន់ដៃ #${printAsk.ticketNo}?`)}</p>
            <button className="wide" onClick={async () => {
              const result = await api.printReceipt(printAsk.orderId)
              setPrintAsk(null)
              if (result.ok) show(result.toast || 'Receipt printed')
              else show(result.error)
            }}>{t('Print receipt', 'បោះពុម្ពបង្កាន់ដៃ')}</button>
            <button className="wide ghost" onClick={() => setPrintAsk(null)}>{t('No receipt', 'មិនបោះពុម្ព')}</button>
          </div>
        </div>
      ) : null}
      {toast ? <div className="toast">{toast}</div> : null}
    </main>
  )
}

function ParkedSales({ lang, parked, onRecall }: { lang: Lang; parked: Snapshot['parked']; onRecall: (id: string) => void }) {
  if (!parked.length) return null
  return (
    <div className="parked">
      <strong>{lang === 'km' ? 'ផ្អាក — ចុចដើម្បីបើក' : 'Parked — tap to open'}</strong>
      {parked.map((item) => (
        <button key={item.id} onClick={() => onRecall(item.id)}>
          <b>{lang === 'km' ? item.namesKm || item.label : item.namesEn || item.label}</b>
          <small>{item.lines} {item.lines === 1 ? 'item' : 'items'} · {formatUsd(item.grandUsd)}</small>
        </button>
      ))}
    </div>
  )
}

function ShiftBusy({ lang, name, blocked, onLogout, toast }: { lang: Lang; name: string; blocked: NonNullable<Snapshot['blockedShift']>; onLogout: () => void; toast: string }) {
  const who = blocked.shiftNo ? `${blocked.cashierName} · ${lang === 'km' ? 'វេន' : 'Shift'} ${blocked.shiftNo}` : blocked.cashierName
  return (
    <main className="shell">
      <section className="shift-wrap">
        <div className="card">
          <h1>{lang === 'km' ? 'វេនមិនទាន់បិទ' : 'Shift still open'}</h1>
          <p>{lang === 'km' ? `${who} ត្រូវបិទសមតុល្យជាមុន។` : `${who} must close the balance first.`}</p>
          <p className="hint">{lang === 'km' ? `សូមស្វាគមន៍ ${name}` : `Welcome ${name}`}</p>
          <button className="wide" onClick={onLogout}>{lang === 'km' ? 'ចាកចេញ' : 'Sign out'}</button>
        </div>
      </section>
      {toast ? <div className="toast">{toast}</div> : null}
    </main>
  )
}

function ShiftOpen({ lang, userName, canReport, onReports, onDone, onToast, toast }: { lang: Lang; userName: string; canReport?: boolean; onReports?: () => void; onDone: (s: Snapshot) => void; onToast: (s: string) => void; toast: string }) {
  const [usd, setUsd] = useState('50')
  const [khr, setKhr] = useState('200000')
  return (
    <main className="shell">
      <section className="shift-wrap">
        <div className="card">
          <h1>{lang === 'km' ? 'បើកវេន' : 'Open shift'}</h1>
          <p className="hint">{lang === 'km' ? `សូមស្វាគមន៍ ${userName}` : `Welcome ${userName}`}</p>
          <label>{lang === 'km' ? 'ប្រាក់ដើម USD' : 'USD float'}<input value={usd} onChange={(e) => setUsd(e.target.value)} /></label>
          <label>{lang === 'km' ? 'ប្រាក់ដើម KHR' : 'KHR float'}<input value={khr} onChange={(e) => setKhr(e.target.value)} /></label>
          <button className="wide" onClick={async () => {
            const result = await api.openShift(usd, khr)
            if (result.snapshot?.shift) onDone(result.snapshot)
            else if (!result.ok) onToast(result.error)
          }}>{lang === 'km' ? 'បើក' : 'Open'}</button>
          {canReport ? <button className="wide" onClick={onReports}>{lang === 'km' ? 'ផ្ទាំងគ្រប់គ្រង' : 'Dashboard'}</button> : null}
        </div>
      </section>
      {toast ? <div className="toast">{toast}</div> : null}
    </main>
  )
}

function CloseShift({ lang, canSeeVariance, onClosed }: { lang: Lang; canSeeVariance: boolean; onClosed: (s: Snapshot) => void }) {
  const [open, setOpen] = useState(false)
  const [usd, setUsd] = useState('')
  const [khr, setKhr] = useState('')
  const [reveal, setReveal] = useState('')
  if (!open) return <button className="wide" onClick={() => setOpen(true)}>{lang === 'km' ? 'បិទវេន' : 'Close shift'}</button>
  return (
    <div className="modal-back">
      <div className="modal">
        <h2>{lang === 'km' ? 'បិទសមតុល្យ' : 'Close balance'}</h2>
        <p>{lang === 'km' ? 'រាប់ប្រាក់ក្នុងថត។ ចំនួនរំពឹងទុកនៅលាក់។' : 'Count the drawer. Expected cash stays hidden.'}</p>
        <input placeholder={lang === 'km' ? 'រាប់ USD' : 'Counted USD'} value={usd} onChange={(e) => setUsd(e.target.value)} />
        <input placeholder={lang === 'km' ? 'រាប់ KHR' : 'Counted KHR'} value={khr} onChange={(e) => setKhr(e.target.value)} />
        {reveal ? <p>{reveal}</p> : null}
        <button className="wide" onClick={async () => {
          const result = await api.closeShift(usd || '0', khr || '0')
          if (!result.ok) return setReveal(result.error)
          if (canSeeVariance && result.data) setReveal(`Expected ${formatUsd(result.data.expectedUsd)} / ${formatKhr(result.data.expectedKhr)}. Variance ${formatUsd(result.data.varianceUsd)} / ${formatKhr(result.data.varianceKhr)}`)
          else setReveal(lang === 'km' ? 'បានបិទវេន' : 'Shift closed')
          if (result.snapshot) window.setTimeout(() => onClosed(result.snapshot!), 1800)
        }}>{lang === 'km' ? 'បិទវេន' : 'Close shift'}</button>
        <button className="wide ghost" onClick={() => setOpen(false)}>{lang === 'km' ? 'បោះបង់' : 'Cancel'}</button>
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
        <button className="wide ghost" onClick={onClose}>{lang === 'km' ? 'បោះបង់' : 'Cancel'}</button>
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

function StockPanel({ lang, onToast }: { lang: Lang; onToast: (s: string) => void }) {
  const [rows, setRows] = useState<Record<string, string | number | null>[]>([])
  useEffect(() => { void api.stock().then((res) => res.rows && setRows(res.rows)) }, [])
  return (
    <section className="stock">
      <h2>{lang === 'km' ? 'ស្តុក' : 'Stock ledger'}</h2>
      <BarChart
        title={lang === 'km' ? 'ស្តុកតាមទំនិញ' : 'On hand by item'}
        points={rows.map((row) => ({
          id: String(row.id),
          label: String(lang === 'km' ? row.name_km : row.name_en),
          value: Number(row.on_hand || 0)
        }))}
        empty={lang === 'km' ? 'គ្មានស្តុក' : 'No stock'}
      />
      <div className="table-scroll">
        <table className="table">
          <thead><tr><th>{lang === 'km' ? 'បាកូដ' : 'Barcode'}</th><th>Item</th><th>On hand</th><th>Expiry</th><th></th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={String(row.id)}>
                <td data-label={lang === 'km' ? 'បាកូដ' : 'Barcode'}>{row.barcode || row.sku}</td>
                <td data-label={lang === 'km' ? 'ទំនិញ' : 'Item'}>{lang === 'km' ? row.name_km : row.name_en}</td>
                <td data-label={lang === 'km' ? 'នៅសល់' : 'On hand'}>{row.on_hand}</td>
                <td data-label={lang === 'km' ? 'ផុតកំណត់' : 'Expiry'}>{row.next_expiry}</td>
                <td data-label="">
                  <button onClick={async () => { const r = await api.label(String(row.id)); onToast(r.ok ? r.toast || 'Label' : r.error) }}>{lang === 'km' ? 'បោះពុម្ពស្លាក' : 'Print label'}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function StockOnly({ lang, snap, onLogout }: { lang: Lang; snap: Snapshot; onLogout: () => void }) {
  return (
    <main className="shell">
      <header className="bar">
        <div className="brand"><img src="/logo.jpg" alt="" /><span>{snap.storeNameKm}<small>{lang === 'km' ? `សូមស្វាគមន៍ ${snap.user?.username || ''}` : `Welcome ${snap.user?.username || ''}`}</small></span></div>
        <div className="bar-actions">
          <button onClick={onLogout}>{lang === 'km' ? 'ចាកចេញ' : 'Sign out'}</button>
        </div>
      </header>
      {snap.user?.perms.includes('stock.grn') ? <InventoryPanel lang={lang} padded perms={snap.user.perms} /> : <StockPanel lang={lang} onToast={() => undefined} />}
    </main>
  )
}

function ReportPanel({ lang, canRefund }: { lang: Lang; canRefund: boolean }) {
  const [text, setText] = useState('')
  const [report, setReport] = useState<XReport | null>(null)
  const [pick, setPick] = useState('')
  const [orders, setOrders] = useState<{ id: string; ticketNo: number; grandUsd: string; methods: string }[]>([])
  const t = (en: string, km: string) => (lang === 'km' ? km : en)
  useEffect(() => {
    void api.report().then((res) => {
      if (res.ok && res.data) {
        setReport(res.data)
        setText(`Tickets ${res.data.ticketCount} · Gross ${formatUsd(res.data.grossUsd)} · Rounding ${formatKhr(res.data.roundingKhr)} · Expected ${formatUsd(res.data.expectedUsd)} / ${formatKhr(res.data.expectedKhr)}`)
      } else if (!res.ok) setText(res.error)
    })
    void api.recent().then((res) => res.ok && setOrders(res.orders))
  }, [])
  const visibleOrders = orders.filter((order) => !pick || order.methods === pick || order.methods.includes(pick))
  return (
    <section className="stock">
      <h2>{t('Shift report', 'របាយការណ៍វេន')}</h2>
      {report ? (
        <StatGrid>
          <StatCard label={t('Tickets', 'វិក្កយបត្រ')} value={String(report.ticketCount)} />
          <StatCard label={t('Gross', 'សរុប')} value={formatUsd(report.grossUsd)} />
          <StatCard label={t('Discount', 'បញ្ចុះ')} value={formatUsd(report.discountUsd)} />
          <StatCard label={t('Expected', 'ត្រូវមាន')} value={`${formatUsd(report.expectedUsd)} · ${formatKhr(report.expectedKhr)}`} tone="net" />
        </StatGrid>
      ) : <p>{text}</p>}
      {report ? (
        <>
          {pick ? <FilterChip label={`${t('Showing', 'បង្ហាញ')}: ${pick}`} clearLabel={t('Clear', 'លុប')} onClear={() => setPick('')} /> : null}
          <ChartGrid columns={1}>
            <LineChart
              title={t('Sales by hour', 'ការលក់តាមម៉ោង')}
              points={report.byHour.map((row) => ({ id: row.hour, label: `${row.hour}:00`, value: Number(row.totalUsd) }))}
              money
              empty={t('No sales this shift', 'វេននេះមិនទាន់មានការលក់')}
              hoverHint={t('Tap to filter', 'ចុចដើម្បីត្រង')}
            />
          </ChartGrid>
          <ChartGrid>
            <BarChart
              title={t('Sales by category', 'ការលក់តាមប្រភេទ')}
              points={report.byCategory.map((row) => ({ id: row.category, label: row.category, value: Number(row.totalUsd) }))}
              money
              empty={t('No sales this shift', 'វេននេះមិនទាន់មានការលក់')}
              hoverHint={t('Tap to filter', 'ចុចដើម្បីត្រង')}
            />
            <DonutChart
              title={t('Paid by', 'បង់ដោយ')}
              points={report.byMethod.filter((row) => row.direction === 'in').map((row) => ({ id: row.method, label: `${row.method.toUpperCase()} ${row.currency}`, value: Number(row.appliedUsd) }))}
              money
              selected={pick}
              onSelect={setPick}
              empty={t('No payments this shift', 'វេននេះមិនទាន់មានការបង់')}
              hoverHint={t('Tap to filter', 'ចុចដើម្បីត្រង')}
              totalLabel={t('Total', 'សរុប')}
            />
          </ChartGrid>
        </>
      ) : null}
      {visibleOrders.map((order) => (
        <div className="line" key={order.id}>
          <span>#{order.ticketNo} · {order.methods}</span>
          <b>{formatUsd(order.grandUsd)}</b>
          {canRefund ? <button onClick={async () => { const r = await api.refund(order.id); setText(r.ok ? r.toast || 'Refunded' : r.error) }}>Refund</button> : null}
        </div>
      ))}
    </section>
  )
}

function ProductPhoto({ src }: { src?: string }) {
  return src ? <img className="item-photo" src={src} alt="" /> : <span className="item-photo empty" aria-hidden="true" />
}
