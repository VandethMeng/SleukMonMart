import { useEffect, useMemo, useState } from 'react'
import type { AdminImportReport, AdminSalesReport, AdminShiftReport, AdminStockRow, PromotionRow, RoleRow, Snapshot, StaffUserRow } from '@sleuk/shared/types.ts'
import { formatKhr, formatUsd } from '@sleuk/shared/money.ts'
import { api } from './api'
import { InventoryPanel } from './Inventory'
import { BarChart, ChartGrid, DonutChart, FilterChip, LineChart, StatCard, StatGrid } from './Charts'
import { StockAlertList, WaitingPriceSummary } from './StockAlertList'

type Lang = 'en' | 'km'
type Tab = 'prices' | 'inventory' | 'purchase' | 'stock' | 'promotions' | 'sales' | 'imports' | 'shifts' | 'users'
const emptyPromo = { id: '', sku: '', buyQty: '2', saveUsd: '', nameEn: '', nameKm: '', active: true }
const emptyUser = { id: '', username: '', name: '', pin: '', role: 'cashier', shiftNo: '1', active: true }
const emptyRole = { id: '', name: '', perms: ['sale.create'] as string[] }

function when(value: string, lang: Lang): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value.replace('T', ' ').slice(0, 16)
  return date.toLocaleString(lang === 'km' ? 'km-KH' : 'en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' })
}

function day(value: string): string {
  return value ? value.slice(0, 10) : ''
}

function hour(value: string): string {
  return value.slice(11, 13) || '00'
}

function shortDay(value: string, lang: Lang): string {
  const date = new Date(`${value}T00:00:00Z`)
  if (Number.isNaN(date.getTime())) return value.slice(5)
  return date.toLocaleDateString(lang === 'km' ? 'km-KH' : 'en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

function qtyText(value: string | number): string {
  const amount = Number(value)
  if (!Number.isFinite(amount)) return String(value)
  return Number.isInteger(amount) ? String(amount) : String(Number(amount.toFixed(3)))
}

function buyQty(onHand: string, reorder: string): string {
  const have = Number(onHand)
  const min = Number(reorder)
  if (!Number.isFinite(have) || !Number.isFinite(min) || have > min) return '0'
  const gap = min - have
  if (gap > 0) return qtyText(gap)
  return min > 0 ? qtyText(min) : '1'
}

function payLabel(methods: string, lang: Lang): string {
  const key = methods || 'other'
  const names: Record<string, [string, string]> = {
    cash: ['Cash', 'សាច់ប្រាក់'],
    aba: ['ABA', 'ABA'],
    card: ['Card', 'កាត'],
    'cash+card': ['Cash + card', 'សាច់ប្រាក់ + កាត'],
    other: ['Other', 'ផ្សេង']
  }
  const pair = names[key]
  return pair ? (lang === 'km' ? pair[1] : pair[0]) : key
}

function addMap(map: Map<string, number>, key: string, value: number) {
  map.set(key, (map.get(key) || 0) + value)
}

export function AdminDashboard({
  lang,
  snap,
  onSell,
  onLang,
  onLogout,
  toast
}: {
  lang: Lang
  snap: Snapshot
  onSell: () => void
  onLang: () => void
  onLogout: () => void
  toast?: string
}) {
  const [tab, setTab] = useState<Tab>(snap.user?.perms.includes('product.price') ? 'prices' : 'inventory')
  const [stock, setStock] = useState<AdminStockRow[]>([])
  const [sales, setSales] = useState<AdminSalesReport | null>(null)
  const [imports, setImports] = useState<AdminImportReport | null>(null)
  const [shifts, setShifts] = useState<AdminShiftReport | null>(null)
  const [shiftPick, setShiftPick] = useState('')
  const [promos, setPromos] = useState<PromotionRow[]>([])
  const [promo, setPromo] = useState(emptyPromo)
  const [staff, setStaff] = useState<StaffUserRow[]>([])
  const [roles, setRoles] = useState<RoleRow[]>([])
  const [permOptions, setPermOptions] = useState<{ id: string; labelEn: string; labelKm: string }[]>([])
  const [userForm, setUserForm] = useState(emptyUser)
  const [roleForm, setRoleForm] = useState(emptyRole)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [stockPick, setStockPick] = useState('')
  const [salePick, setSalePick] = useState('')
  const [importPick, setImportPick] = useState('')
  const [purchaseQuery, setPurchaseQuery] = useState('')
  const [stockQuery, setStockQuery] = useState('')
  const [waitingCount, setWaitingCount] = useState(0)
  const t = (en: string, km: string) => (lang === 'km' ? km : en)

  const loadStock = () => {
    void api.adminStock().then((res) => (res.ok && res.data ? setStock(res.data) : setError(res.ok ? 'No stock' : res.error)))
  }
  const loadWaiting = () => {
    void api.pendingPrices().then((res) => {
      if (res.ok && res.data) setWaitingCount(res.data.length)
    })
  }

  useEffect(() => {
    loadStock()
    loadWaiting()
  }, [])

  useEffect(() => {
    setError('')
    setStockPick('')
    setSalePick('')
    setImportPick('')
    setShiftPick('')
    if (tab === 'stock' || tab === 'inventory' || tab === 'promotions' || tab === 'purchase') loadStock()
    if (tab === 'promotions') {
      void api.promotions().then((res) => (res.ok && res.data ? setPromos(res.data) : setError(res.ok ? 'No promotions' : res.error)))
    } else if (tab === 'sales') {
      void api.adminSales().then((res) => (res.ok && res.data ? setSales(res.data) : setError(res.ok ? 'No sales' : res.error)))
    } else if (tab === 'imports') {
      void api.adminImports().then((res) => (res.ok && res.data ? setImports(res.data) : setError(res.ok ? 'No imports' : res.error)))
    } else if (tab === 'shifts') {
      void api.adminShifts().then((res) => (res.ok && res.data ? setShifts(res.data) : setError(res.ok ? 'No shifts' : res.error)))
    } else if (tab === 'users') {
      void api.adminStaff().then((res) => {
        if (res.ok && res.data) {
          setStaff(res.data.users)
          setRoles(res.data.roles)
          setPermOptions(res.data.perms)
        } else setError(res.ok ? 'No users' : res.error)
      })
    }
  }, [tab])

  const stockBars = stock.map((row) => ({
    id: row.id,
    label: lang === 'km' ? row.nameKm : row.nameEn,
    value: Number(row.onHand),
    color: row.out ? '#9d3b32' : row.low ? '#c9842a' : '#1c6b45',
    hint: row.out ? t('Out of stock', 'អស់ស្តុក') : row.low ? t('Low stock', 'ស្តុកទាប') : t('OK', 'គ្រប់')
  }))
  const stockStatus = [
    { id: 'ok', label: t('OK', 'គ្រប់'), value: stock.filter((row) => !row.low && !row.out).length, color: '#1c6b45' },
    { id: 'low', label: t('Low', 'ទាប'), value: stock.filter((row) => row.low && !row.out).length, color: '#c9842a' },
    { id: 'out', label: t('Out', 'អស់'), value: stock.filter((row) => row.out).length, color: '#9d3b32' }
  ].filter((row) => row.value > 0)

  const salesByDay = useMemo(() => {
    const map = new Map<string, number>()
    for (const row of sales?.rows || []) {
      if (row.kind !== 'sale') continue
      addMap(map, day(row.completedAt), Number(row.grandUsd))
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, value]) => ({ id, label: shortDay(id, lang), value }))
  }, [sales, lang])
  const salesByHour = useMemo(() => {
    const map = new Map<string, number>()
    for (const row of sales?.rows || []) {
      if (row.kind !== 'sale') continue
      addMap(map, hour(row.completedAt), Number(row.grandUsd))
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, value]) => ({ id, label: `${id}:00`, value }))
  }, [sales])
  const salesTrend = salesByDay.length > 1 ? salesByDay : salesByHour
  const salesByPay = useMemo(() => {
    const map = new Map<string, number>()
    for (const row of sales?.rows || []) {
      if (row.kind !== 'sale') continue
      addMap(map, row.methods || 'other', Number(row.grandUsd))
    }
    return [...map.entries()].map(([id, value]) => ({ id, label: payLabel(id, lang), value }))
  }, [sales, lang])
  const salesByCashier = useMemo(() => {
    const map = new Map<string, number>()
    for (const row of sales?.rows || []) {
      if (row.kind !== 'sale') continue
      addMap(map, row.cashier, Number(row.grandUsd))
    }
    return [...map.entries()].map(([id, value]) => ({ id, label: id, value, color: '#1c6b45' })).sort((a, b) => b.value - a.value)
  }, [sales])

  const importByDay = useMemo(() => {
    const map = new Map<string, number>()
    for (const row of imports?.rows || []) addMap(map, day(row.receivedAt), Number(row.costUsd))
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, value]) => ({ id, label: shortDay(id, lang), value }))
  }, [imports, lang])
  const importByItem = useMemo(() => {
    const map = new Map<string, { label: string; value: number }>()
    for (const row of imports?.rows || []) {
      const current = map.get(row.sku) || { label: lang === 'km' ? row.nameKm : row.nameEn, value: 0 }
      current.value += Number(row.qty)
      map.set(row.sku, current)
    }
    return [...map.entries()].map(([id, row]) => ({ id, label: row.label, value: row.value, color: '#1c6b45' })).sort((a, b) => b.value - a.value)
  }, [imports, lang])
  const importCostByItem = useMemo(() => {
    const map = new Map<string, { label: string; value: number }>()
    for (const row of imports?.rows || []) {
      const current = map.get(row.sku) || { label: lang === 'km' ? row.nameKm : row.nameEn, value: 0 }
      current.value += Number(row.costUsd)
      map.set(row.sku, current)
    }
    return [...map.entries()].map(([id, row]) => ({ id, label: row.label, value: row.value, color: '#c9842a' })).sort((a, b) => b.value - a.value)
  }, [imports, lang])

  const stockRows = stock.filter((row) => {
    if (stockPick === 'ok' && (row.low || row.out)) return false
    if (stockPick === 'low' && !(row.low && !row.out)) return false
    if (stockPick === 'out' && !row.out) return false
    if (stockPick && !['ok', 'low', 'out'].includes(stockPick) && row.id !== stockPick) return false
    const needle = stockQuery.trim().toLowerCase()
    if (!needle) return true
    return [row.nameEn, row.nameKm, row.barcode, row.sku, row.category, row.supplierName, row.supplierPhone].some((value) => (value || '').toLowerCase().includes(needle))
  })
  const saleRows = (sales?.rows || []).filter((row) => {
    if (!salePick) return true
    return day(row.completedAt) === salePick || hour(row.completedAt) === salePick || row.cashier === salePick || (row.methods || 'other') === salePick
  })
  const importRows = (imports?.rows || []).filter((row) => !importPick || row.sku === importPick || day(row.receivedAt) === importPick)
  const salePickLabel = salesTrend.find((row) => row.id === salePick)?.label
    || salesByPay.find((row) => row.id === salePick)?.label
    || salesByCashier.find((row) => row.id === salePick)?.label
    || salePick
  const stockPickLabel = stockBars.find((row) => row.id === stockPick)?.label
    || stockStatus.find((row) => row.id === stockPick)?.label
    || stockPick
  const importPickLabel = importByDay.find((row) => row.id === importPick)?.label
    || importByItem.find((row) => row.id === importPick)?.label
    || importCostByItem.find((row) => row.id === importPick)?.label
    || importPick

  return (
    <main className="shell">
      <header className="bar">
        <div className="brand">
          <img src="/logo.jpg" alt="" />
          <span>{snap.storeNameKm}</span>
        </div>
        <div className="bar-meta">
          <span className="pill">{lang === 'km' ? `សូមស្វាគមន៍ ${snap.user?.username || ''}` : `Welcome ${snap.user?.username || ''}`}</span>
        </div>
        <div className="bar-actions">
          {snap.user?.perms.includes('sale.create') ? <button onClick={onSell}>{t('Sell', 'លក់')}</button> : null}
          <button onClick={onLang}>{lang === 'en' ? 'ខ្មែរ' : 'EN'}</button>
          <button onClick={onLogout}>{t('Sign out', 'ចាកចេញ')}</button>
        </div>
      </header>
      <section className="admin mx-auto w-full max-w-[1180px]">
        <h1 className="text-[28px] font-bold tracking-tight text-ink">{snap.user?.perms.includes('admin.users') ? t('Admin dashboard', 'ផ្ទាំងអ្នកគ្រប់គ្រងប្រព័ន្ធ') : t('Manager dashboard', 'ផ្ទាំងអ្នកគ្រប់គ្រង')}</h1>
        <p className="hint mb-4">{t('Set selling prices, check stock, and export the purchase list.', 'កំណត់តម្លៃលក់ ពិនិត្យស្តុក និងនាំចេញបញ្ជីទិញ។')}</p>
        <div className="admin-tabs">
          {snap.user?.perms.includes('product.price') ? <button className={tab === 'prices' ? 'on' : ''} onClick={() => setTab('prices')}>{t('Selling price', 'តម្លៃលក់')}</button> : null}
          <button className={tab === 'inventory' ? 'on' : ''} onClick={() => setTab('inventory')}>{t('Inventory', 'ស្តុក')}</button>
          <button className={tab === 'purchase' ? 'on' : ''} onClick={() => setTab('purchase')}>{t('Purchase', 'ទិញចូល')}</button>
          <button className={tab === 'stock' ? 'on' : ''} onClick={() => setTab('stock')}>{t('All stock', 'ស្តុកទាំងអស់')}</button>
          {snap.user?.perms.includes('promo.manage') ? <button className={tab === 'promotions' ? 'on' : ''} onClick={() => setTab('promotions')}>{t('Promotions', 'ប្រូម៉ូសិន')}</button> : null}
          <button className={tab === 'sales' ? 'on' : ''} onClick={() => setTab('sales')}>{t('Sales', 'លក់')}</button>
          <button className={tab === 'imports' ? 'on' : ''} onClick={() => setTab('imports')}>{t('Imports', 'នាំចូល')}</button>
          <button className={tab === 'shifts' ? 'on' : ''} onClick={() => setTab('shifts')}>{t('Shifts', 'វេន')}</button>
          {snap.user?.perms.includes('admin.users') ? <button className={tab === 'users' ? 'on' : ''} onClick={() => setTab('users')}>{t('Users', 'អ្នកប្រើ')}</button> : null}
        </div>
        {error ? <p className="banner bad">{error}</p> : null}
        {notice ? <p className="banner ok">{notice}</p> : null}
        {tab !== 'inventory' && tab !== 'purchase' ? (
          <StockAlertList
            lang={lang}
            title={t('Out of stock', 'អស់ស្តុក')}
            rows={stock.filter((row) => row.out).map((row) => ({
              id: row.id,
              barcode: row.barcode || row.sku,
              nameEn: row.nameEn,
              nameKm: row.nameKm,
              qty: qtyText(row.onHand)
            }))}
          />
        ) : null}
        {tab !== 'prices' && tab !== 'inventory' ? <WaitingPriceSummary lang={lang} count={waitingCount} forManager onSetPrice={() => setTab('prices')} /> : null}
        {tab === 'prices' ? <InventoryPanel lang={lang} onChanged={() => { loadStock(); loadWaiting() }} perms={snap.user?.perms || []} showTitle={false} pricesOnly /> : null}
        {tab === 'inventory' ? <InventoryPanel lang={lang} onChanged={() => { loadStock(); loadWaiting() }} perms={snap.user?.perms || []} showTitle={false} /> : null}
        {tab === 'purchase' ? (
          <>
            <p className="hint">{t('Out of stock and low stock items to buy from suppliers.', 'ទំនិញអស់ស្តុក និងស្តុកទាប សម្រាប់ទិញពីអ្នកផ្គត់ផ្គង់។')}</p>
            {snap.user?.perms.includes('report.export') ? (
              <div className="export-bar">
                <button type="button" onClick={async () => {
                  const result = await api.exportFile('purchase', 'xls')
                  if (!result.ok) setError(result.error)
                }}>{t('Purchase list Excel', 'បញ្ជីទិញ Excel')}</button>
                <button type="button" onClick={async () => {
                  const result = await api.exportFile('purchase', 'csv')
                  if (!result.ok) setError(result.error)
                }}>{t('Purchase list CSV', 'បញ្ជីទិញ CSV')}</button>
                <button type="button" onClick={async () => {
                  const result = await api.exportFile('outofstock', 'xls')
                  if (!result.ok) setError(result.error)
                }}>{t('Out of stock Excel', 'អស់ស្តុក Excel')}</button>
                <button type="button" onClick={async () => {
                  const result = await api.exportFile('outofstock', 'csv')
                  if (!result.ok) setError(result.error)
                }}>{t('Out of stock CSV', 'អស់ស្តុក CSV')}</button>
              </div>
            ) : null}
            <StatGrid>
              <StatCard label={t('Out of stock', 'អស់ស្តុក')} value={String(stock.filter((row) => row.out).length)} tone={stock.some((row) => row.out) ? 'warn' : 'plain'} />
              <StatCard label={t('Low stock', 'ស្តុកទាប')} value={String(stock.filter((row) => row.low && !row.out).length)} tone={stock.some((row) => row.low && !row.out) ? 'warn' : 'plain'} />
              <StatCard label={t('To buy', 'ត្រូវទិញ')} value={String(stock.filter((row) => row.low).length)} tone="net" />
            </StatGrid>
            <input
              className="list-search"
              type="search"
              value={purchaseQuery}
              onChange={(e) => setPurchaseQuery(e.target.value)}
              placeholder={t('Search item or supplier', 'ស្វែងរកទំនិញ ឬអ្នកផ្គត់ផ្គង់')}
            />
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('Supplier', 'អ្នកផ្គត់ផ្គង់')}</th>
                    <th>{t('Phone', 'ទូរស័ព្ទ')}</th>
                    <th>{t('Item', 'ទំនិញ')}</th>
                    <th>{t('Barcode', 'បាកូដ')}</th>
                    <th>{t('On hand', 'នៅសល់')}</th>
                    <th>{t('Reorder', 'បញ្ជាទិញឡើងវិញ')}</th>
                    <th>{t('Buy qty', 'ចំនួនទិញ')}</th>
                    <th>{t('Status', 'ស្ថានភាព')}</th>
                  </tr>
                </thead>
                <tbody>
                  {stock
                    .filter((row) => row.low)
                    .filter((row) => {
                      const needle = purchaseQuery.trim().toLowerCase()
                      if (!needle) return true
                      return [row.nameEn, row.nameKm, row.barcode, row.sku, row.supplierName, row.supplierPhone].some((value) => value.toLowerCase().includes(needle))
                    })
                    .sort((a, b) => (a.supplierName || 'No supplier').localeCompare(b.supplierName || 'No supplier') || a.nameEn.localeCompare(b.nameEn))
                    .map((row) => (
                      <tr key={row.id} className={row.out ? 'out' : 'low'}>
                        <td data-label={t('Supplier', 'អ្នកផ្គត់ផ្គង់')}>{row.supplierName || t('No supplier', 'គ្មានអ្នកផ្គត់ផ្គង់')}</td>
                        <td data-label={t('Phone', 'ទូរស័ព្ទ')}>{row.supplierPhone || '—'}</td>
                        <td data-label={t('Item', 'ទំនិញ')}>{lang === 'km' ? row.nameKm : row.nameEn}</td>
                        <td data-label={t('Barcode', 'បាកូដ')}>{row.barcode || row.sku}</td>
                        <td className="num" data-label={t('On hand', 'នៅសល់')}>{qtyText(row.onHand)}</td>
                        <td className="num" data-label={t('Reorder', 'បញ្ជាទិញឡើងវិញ')}>{qtyText(row.reorderPoint)}</td>
                        <td className="num" data-label={t('Buy qty', 'ចំនួនទិញ')}>{buyQty(row.onHand, row.reorderPoint)}</td>
                        <td data-label={t('Status', 'ស្ថានភាព')}>{row.out ? t('Out of stock', 'អស់ស្តុក') : t('Low stock', 'ស្តុកទាប')}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
        {tab === 'promotions' ? (
          <>
            <form
              className="admin-form"
              onSubmit={async (event) => {
                event.preventDefault()
                const result = await api.savePromotion(promo)
                setNotice(result.ok ? result.toast || 'Promotion saved' : '')
                setError(result.ok ? '' : result.error)
                if (result.ok) {
                  setPromo(emptyPromo)
                  const next = await api.promotions()
                  if (next.ok && next.data) setPromos(next.data)
                }
              }}
            >
              <h2>{promo.id ? t('Edit promotion', 'កែប្រូម៉ូសិន') : t('Add promotion', 'បន្ថែមប្រូម៉ូសិន')}</h2>
              <label>{t('Item', 'ទំនិញ')}
                <select value={promo.sku} onChange={(e) => setPromo({ ...promo, sku: e.target.value })} required>
                  <option value="">{t('Choose item', 'ជ្រើសទំនិញ')}</option>
                  {stock.map((row) => <option key={row.id} value={row.barcode || row.sku}>{row.barcode || row.sku} · {lang === 'km' ? row.nameKm : row.nameEn}</option>)}
                </select>
              </label>
              <label>{t('Buy qty', 'ចំនួនទិញ')}<input value={promo.buyQty} onChange={(e) => setPromo({ ...promo, buyQty: e.target.value })} required /></label>
              <label>{t('Save USD', 'បញ្ចុះដុល្លារ')}<input value={promo.saveUsd} onChange={(e) => setPromo({ ...promo, saveUsd: e.target.value })} required /></label>
              <label>{t('English note', 'កំណត់អង់គ្លេស')}<input value={promo.nameEn} onChange={(e) => setPromo({ ...promo, nameEn: e.target.value })} placeholder={t('Auto if empty', 'ស្វ័យប្រវត្តិបើទទេ')} /></label>
              <label>{t('Khmer note', 'កំណត់ខ្មែរ')}<input value={promo.nameKm} onChange={(e) => setPromo({ ...promo, nameKm: e.target.value })} placeholder={t('Auto if empty', 'ស្វ័យប្រវត្តិបើទទេ')} /></label>
              <div className="form-actions">
                <button type="submit">{promo.id ? t('Save promotion', 'រក្សាទុកប្រូម៉ូសិន') : t('Add promotion', 'បន្ថែមប្រូម៉ូសិន')}</button>
                {promo.id ? <button type="button" className="ghost" onClick={() => setPromo(emptyPromo)}>{t('Cancel', 'បោះបង់')}</button> : null}
              </div>
            </form>
            <p className="hint">{t('On = shown on the customer screen.', 'បើក = បង្ហាញលើអេក្រង់អតិថិជន។')}</p>
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('Item', 'ទំនិញ')}</th>
                    <th>{t('Buy qty', 'ចំនួនទិញ')}</th>
                    <th>{t('Save', 'បញ្ចុះ')}</th>
                    <th>{t('Customer note', 'កំណត់អតិថិជន')}</th>
                    <th>{t('Status', 'ស្ថានភាព')}</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {promos.map((row) => (
                    <tr key={row.id}>
                      <td data-label={t('Item', 'ទំនិញ')}>{stock.find((item) => item.sku === row.sku || item.barcode === row.sku)?.[lang === 'km' ? 'nameKm' : 'nameEn'] || row.sku}</td>
                      <td data-label={t('Buy qty', 'ចំនួនទិញ')}>{row.buyQty}</td>
                      <td data-label={t('Save', 'បញ្ចុះ')}>{formatUsd(row.saveUsd)}</td>
                      <td data-label={t('Customer note', 'កំណត់អតិថិជន')}>{lang === 'km' ? row.nameKm : row.nameEn}</td>
                      <td data-label={t('Status', 'ស្ថានភាព')}>{row.active ? t('On', 'បើក') : t('Off', 'បិទ')}</td>
                      <td data-label="">
                        <button type="button" onClick={() => setPromo({ id: row.id, sku: stock.find((item) => item.sku === row.sku || item.barcode === row.sku)?.barcode || row.sku, buyQty: row.buyQty, saveUsd: row.saveUsd, nameEn: row.nameEn, nameKm: row.nameKm, active: row.active })}>{t('Edit', 'កែ')}</button>
                        <button type="button" onClick={async () => {
                          const result = await api.setPromotionActive(row.id, !row.active)
                          setNotice(result.ok ? result.toast || '' : '')
                          setError(result.ok ? '' : result.error)
                          const next = await api.promotions()
                          if (next.ok && next.data) setPromos(next.data)
                        }}>{row.active ? t('Turn off', 'បិទ') : t('Turn on', 'បើក')}</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
        {tab === 'stock' ? (
          <>
            {snap.user?.perms.includes('report.export') ? (
              <div className="export-bar">
                <button type="button" onClick={async () => {
                  const result = await api.exportFile('products', 'csv')
                  if (!result.ok) setError(result.error)
                }}>{t('Products CSV', 'ទំនិញ CSV')}</button>
                <button type="button" onClick={async () => {
                  const result = await api.exportFile('products', 'xls')
                  if (!result.ok) setError(result.error)
                }}>{t('Products Excel', 'ទំនិញ Excel')}</button>
                <button type="button" onClick={async () => {
                  const result = await api.exportFile('outofstock', 'csv')
                  if (!result.ok) setError(result.error)
                }}>{t('Out of stock CSV', 'អស់ស្តុក CSV')}</button>
                <button type="button" onClick={async () => {
                  const result = await api.exportFile('outofstock', 'xls')
                  if (!result.ok) setError(result.error)
                }}>{t('Out of stock Excel', 'អស់ស្តុក Excel')}</button>
                <button type="button" onClick={async () => {
                  const result = await api.exportFile('purchase', 'xls')
                  if (!result.ok) setError(result.error)
                }}>{t('Purchase list Excel', 'បញ្ជីទិញ Excel')}</button>
              </div>
            ) : null}
            {stockPick ? <FilterChip label={`${t('Showing', 'បង្ហាញ')}: ${stockPickLabel}`} clearLabel={t('Clear', 'លុប')} onClear={() => setStockPick('')} /> : null}
            <input
              className="list-search"
              type="search"
              value={stockQuery}
              onChange={(e) => setStockQuery(e.target.value)}
              placeholder={t('Search item or barcode', 'ស្វែងរកទំនិញ ឬបាកូដ')}
            />
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('Barcode', 'បាកូដ')}</th>
                    <th>{t('Item', 'ទំនិញ')}</th>
                    <th>{t('Category', 'ប្រភេទ')}</th>
                    <th>{t('Price', 'តម្លៃ')}</th>
                    <th>{t('On hand', 'នៅសល់')}</th>
                    <th>{t('Reorder', 'បញ្ជាទិញឡើងវិញ')}</th>
                    <th>{t('Expiry', 'ផុតកំណត់')}</th>
                    <th>{t('Supplier', 'អ្នកផ្គត់ផ្គង់')}</th>
                    <th>{t('Phone', 'ទូរស័ព្ទ')}</th>
                  </tr>
                </thead>
                <tbody>
                  {stockRows.map((row) => (
                    <tr key={row.id} className={row.out ? 'out' : row.low ? 'low' : ''}>
                      <td data-label={t('Barcode', 'បាកូដ')}>{row.barcode || row.sku}</td>
                      <td data-label={t('Item', 'ទំនិញ')}>{lang === 'km' ? row.nameKm : row.nameEn}</td>
                      <td data-label={t('Category', 'ប្រភេទ')}>{row.category}</td>
                      <td className="num" data-label={t('Price', 'តម្លៃ')}>{formatUsd(row.priceUsd)}</td>
                      <td className="num" data-label={t('On hand', 'នៅសល់')}>{qtyText(row.onHand)}</td>
                      <td className="num" data-label={t('Reorder', 'បញ្ជាទិញឡើងវិញ')}>{qtyText(row.reorderPoint)}</td>
                      <td data-label={t('Expiry', 'ផុតកំណត់')}>{row.nextExpiry || '—'}</td>
                      <td data-label={t('Supplier', 'អ្នកផ្គត់ផ្គង់')}>{row.supplierName || '—'}</td>
                      <td data-label={t('Phone', 'ទូរស័ព្ទ')}>{row.supplierPhone || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ChartGrid>
              <BarChart title={t('On hand by item', 'ស្តុកតាមទំនិញ')} points={stockBars} selected={stockPick} onSelect={setStockPick} empty={t('No stock', 'គ្មានស្តុក')} hoverHint={t('Tap to filter', 'ចុចដើម្បីត្រង')} />
              <DonutChart title={t('Stock status', 'ស្ថានភាពស្តុក')} points={stockStatus} selected={stockPick} onSelect={setStockPick} empty={t('No stock', 'គ្មានស្តុក')} hoverHint={t('Tap to filter', 'ចុចដើម្បីត្រង')} totalLabel={t('Items', 'ទំនិញ')} />
            </ChartGrid>
          </>
        ) : null}
        {tab === 'sales' && sales ? (
          <>
            <StatGrid>
              <StatCard label={t('Sales', 'ការលក់')} value={String(sales.saleCount)} />
              <StatCard label={t('Gross', 'សរុប')} value={formatUsd(sales.grossUsd)} />
              <StatCard label={t('Discount', 'បញ្ចុះ')} value={formatUsd(sales.discountUsd)} />
              <StatCard label={t('Refunds', 'សងប្រាក់')} value={`${sales.refundCount} · ${formatUsd(sales.refundUsd)}`} tone={sales.refundCount ? 'warn' : 'plain'} />
              <StatCard label={t('Net', 'សុទ្ធ')} value={formatUsd(sales.netUsd)} tone="net" />
            </StatGrid>
            {salePick ? <FilterChip label={`${t('Showing', 'បង្ហាញ')}: ${salePickLabel}`} clearLabel={t('Clear', 'លុប')} onClear={() => setSalePick('')} /> : null}
            <ChartGrid columns={1}>
              <LineChart title={salesByDay.length > 1 ? t('Sales by day', 'ការលក់តាមថ្ងៃ') : t('Sales by hour', 'ការលក់តាមម៉ោង')} points={salesTrend} money selected={salePick} onSelect={setSalePick} empty={t('No sales yet', 'មិនទាន់មានការលក់')} hoverHint={t('Tap to filter', 'ចុចដើម្បីត្រង')} />
            </ChartGrid>
            <ChartGrid>
              <DonutChart title={t('Paid by', 'បង់ដោយ')} points={salesByPay} money selected={salePick} onSelect={setSalePick} empty={t('No sales yet', 'មិនទាន់មានការលក់')} hoverHint={t('Tap to filter', 'ចុចដើម្បីត្រង')} totalLabel={t('Total', 'សរុប')} />
              <BarChart title={t('Sales by cashier', 'ការលក់តាមអ្នកគិតលុយ')} points={salesByCashier} money selected={salePick} onSelect={setSalePick} empty={t('No sales yet', 'មិនទាន់មានការលក់')} hoverHint={t('Tap to filter', 'ចុចដើម្បីត្រង')} />
            </ChartGrid>
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('Ticket', 'វិក្កយបត្រ')}</th>
                    <th>{t('When', 'ពេល')}</th>
                    <th>{t('Cashier', 'អ្នកគិតលុយ')}</th>
                    <th>{t('Type', 'ប្រភេទ')}</th>
                    <th>{t('Paid by', 'បង់ដោយ')}</th>
                    <th>{t('Discount', 'បញ្ចុះ')}</th>
                    <th>{t('Total', 'សរុប')}</th>
                  </tr>
                </thead>
                <tbody>
                  {saleRows.map((row) => (
                    <tr key={row.id}>
                      <td data-label={t('Ticket', 'វិក្កយបត្រ')}>#{row.ticketNo}</td>
                      <td data-label={t('When', 'ពេល')}>{when(row.completedAt, lang)}</td>
                      <td data-label={t('Cashier', 'អ្នកគិតលុយ')}>{row.cashier}</td>
                      <td data-label={t('Type', 'ប្រភេទ')}><span className={`kind-pill${row.kind === 'refund' ? ' refund' : ''}`}>{row.kind === 'refund' ? t('Refund', 'សងប្រាក់') : t('Sale', 'លក់')}</span></td>
                      <td data-label={t('Paid by', 'បង់ដោយ')}>{payLabel(row.methods || 'other', lang)}</td>
                      <td className="num" data-label={t('Discount', 'បញ្ចុះ')}>{formatUsd(row.discountUsd)}</td>
                      <td className="num" data-label={t('Total', 'សរុប')}>{formatUsd(row.grandUsd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
        {tab === 'imports' && imports ? (
          <>
            <StatGrid>
              <StatCard label={t('Receipts', 'ការទទួល')} value={String(imports.receiptCount)} />
              <StatCard label={t('Quantity', 'បរិមាណ')} value={qtyText(imports.qty)} />
              <StatCard label={t('Cost', 'ថ្លៃដើម')} value={formatUsd(imports.costUsd)} tone="net" />
            </StatGrid>
            {importPick ? <FilterChip label={`${t('Showing', 'បង្ហាញ')}: ${importPickLabel}`} clearLabel={t('Clear', 'លុប')} onClear={() => setImportPick('')} /> : null}
            <ChartGrid columns={1}>
              <LineChart title={t('Import cost by day', 'ថ្លៃនាំចូលតាមថ្ងៃ')} points={importByDay} money selected={importPick} onSelect={setImportPick} empty={t('No imports', 'គ្មានការនាំចូល')} hoverHint={t('Tap to filter', 'ចុចដើម្បីត្រង')} />
            </ChartGrid>
            <ChartGrid>
              <BarChart title={t('Imported quantity by item', 'បរិមាណនាំចូលតាមទំនិញ')} points={importByItem} selected={importPick} onSelect={setImportPick} empty={t('No imports', 'គ្មានការនាំចូល')} hoverHint={t('Tap to filter', 'ចុចដើម្បីត្រង')} />
              <BarChart title={t('Import cost by item', 'ថ្លៃនាំចូលតាមទំនិញ')} points={importCostByItem} money selected={importPick} onSelect={setImportPick} empty={t('No imports', 'គ្មានការនាំចូល')} hoverHint={t('Tap to filter', 'ចុចដើម្បីត្រង')} />
            </ChartGrid>
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('Received', 'ទទួល')}</th>
                    <th>{t('Lot #', 'លេខឡូត៍')}</th>
                    <th>{t('Barcode', 'បាកូដ')}</th>
                    <th>{t('Item', 'ទំនិញ')}</th>
                    <th>{t('Qty', 'ចំនួន')}</th>
                    <th>{t('Unit cost', 'ថ្លៃដើម')}</th>
                    <th>{t('Selling price', 'តម្លៃលក់')}</th>
                    <th>{t('Cost', 'ថ្លៃ')}</th>
                    <th>{t('Expiry', 'ផុតកំណត់')}</th>
                    <th>{t('Supplier', 'អ្នកផ្គត់ផ្គង់')}</th>
                    <th>{t('Phone', 'ទូរស័ព្ទ')}</th>
                    <th>{t('By', 'ដោយ')}</th>
                  </tr>
                </thead>
                <tbody>
                  {importRows.map((row) => (
                    <tr key={row.id}>
                      <td data-label={t('Received', 'ទទួល')}>{when(row.receivedAt, lang)}</td>
                      <td data-label={t('Lot #', 'លេខឡូត៍')}>{row.batchCode}</td>
                      <td data-label={t('Barcode', 'បាកូដ')}>{row.barcode || row.sku}</td>
                      <td data-label={t('Item', 'ទំនិញ')}>{lang === 'km' ? row.nameKm : row.nameEn}</td>
                      <td className="num" data-label={t('Qty', 'ចំនួន')}>{qtyText(row.qty)}</td>
                      <td className="num" data-label={t('Unit cost', 'ថ្លៃដើម')}>{formatUsd(row.unitCostUsd)}</td>
                      <td className="num" data-label={t('Selling price', 'តម្លៃលក់')}>{formatUsd(row.sellPriceUsd)}</td>
                      <td className="num" data-label={t('Cost', 'ថ្លៃ')}>{formatUsd(row.costUsd)}</td>
                      <td data-label={t('Expiry', 'ផុតកំណត់')}>{row.expiry || '—'}</td>
                      <td data-label={t('Supplier', 'អ្នកផ្គត់ផ្គង់')}>{row.supplierName || '—'}</td>
                      <td data-label={t('Phone', 'ទូរស័ព្ទ')}>{row.supplierPhone || '—'}</td>
                      <td data-label={t('By', 'ដោយ')}>{row.receivedBy || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
        {tab === 'shifts' && shifts ? (
          <>
            <StatGrid>
              <StatCard label={t('Open', 'បើក')} value={String(shifts.openCount)} tone={shifts.openCount ? 'warn' : 'plain'} />
              <StatCard label={t('Closed', 'បិទ')} value={String(shifts.closedCount)} tone="net" />
            </StatGrid>
            {shiftPick ? <FilterChip label={`${t('Showing', 'បង្ហាញ')}: ${shiftPick}`} clearLabel={t('Clear', 'លុប')} onClear={() => setShiftPick('')} /> : null}
            <ChartGrid>
              <BarChart
                title={t('Variance by shift', 'លម្អៀងតាមវេន')}
                points={shifts.rows.filter((row) => row.status === 'closed').map((row) => ({
                  id: row.id,
                  label: `${row.cashier}${row.shiftNo ? ` ${row.shiftNo}` : ''}`,
                  value: Math.abs(Number(row.varianceUsd || 0)),
                  color: Number(row.varianceUsd || 0) === 0 ? '#1c6b45' : '#c9842a',
                  hint: formatUsd(row.varianceUsd || '0')
                }))}
                money
                selected={shiftPick}
                onSelect={setShiftPick}
                empty={t('No closed shifts', 'មិនទាន់មានវេនបិទ')}
                hoverHint={t('Tap to filter', 'ចុចដើម្បីត្រង')}
              />
              <DonutChart
                title={t('Closes by cashier', 'ការបិទតាមអ្នកគិតលុយ')}
                points={[...shifts.rows.filter((row) => row.status === 'closed').reduce((map, row) => {
                  map.set(row.cashier, (map.get(row.cashier) || 0) + 1)
                  return map
                }, new Map<string, number>()).entries()].map(([id, value]) => ({ id, label: id, value }))}
                selected={shiftPick}
                onSelect={setShiftPick}
                empty={t('No closed shifts', 'មិនទាន់មានវេនបិទ')}
                hoverHint={t('Tap to filter', 'ចុចដើម្បីត្រង')}
                totalLabel={t('Closes', 'ការបិទ')}
              />
            </ChartGrid>
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('Cashier', 'អ្នកគិតលុយ')}</th>
                    <th>{t('Shift', 'វេន')}</th>
                    <th>{t('Status', 'ស្ថានភាព')}</th>
                    <th>{t('Opened', 'បើក')}</th>
                    <th>{t('Closed', 'បិទ')}</th>
                    <th>{t('Counted', 'បានរាប់')}</th>
                    <th>{t('Expected', 'ត្រូវមាន')}</th>
                    <th>{t('Variance', 'លម្អៀង')}</th>
                  </tr>
                </thead>
                <tbody>
                  {shifts.rows.filter((row) => !shiftPick || row.id === shiftPick || row.cashier === shiftPick).map((row) => (
                    <tr key={row.id} className={row.status === 'open' ? 'low' : ''}>
                      <td data-label={t('Cashier', 'អ្នកគិតលុយ')}>{row.cashier}</td>
                      <td data-label={t('Shift', 'វេន')}>{row.shiftNo || '—'}</td>
                      <td data-label={t('Status', 'ស្ថានភាព')}>{row.status === 'open' ? t('Open', 'បើក') : t('Closed', 'បិទ')}</td>
                      <td data-label={t('Opened', 'បើក')}>{when(row.openedAt, lang)}</td>
                      <td data-label={t('Closed', 'បិទ')}>{row.closedAt ? when(row.closedAt, lang) : '—'}</td>
                      <td className="num" data-label={t('Counted', 'បានរាប់')}>{row.countedUsd ? `${formatUsd(row.countedUsd)} · ${formatKhr(row.countedKhr || '0')}` : '—'}</td>
                      <td className="num" data-label={t('Expected', 'ត្រូវមាន')}>{row.expectedUsd ? `${formatUsd(row.expectedUsd)} · ${formatKhr(row.expectedKhr || '0')}` : '—'}</td>
                      <td className="num" data-label={t('Variance', 'លម្អៀង')}>{row.varianceUsd ? `${formatUsd(row.varianceUsd)} · ${formatKhr(row.varianceKhr || '0')}` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
        {tab === 'users' ? (
          <>
            <form
              className="admin-form"
              onSubmit={async (event) => {
                event.preventDefault()
                const result = await api.saveUser({
                  id: userForm.id || undefined,
                  username: userForm.username,
                  name: userForm.name,
                  pin: userForm.pin || undefined,
                  role: userForm.role,
                  shiftNo: userForm.shiftNo,
                  active: userForm.active
                })
                setNotice(result.ok ? result.toast || 'User saved' : '')
                setError(result.ok ? '' : result.error)
                if (result.ok) {
                  setUserForm(emptyUser)
                  const next = await api.adminStaff()
                  if (next.ok && next.data) {
                    setStaff(next.data.users)
                    setRoles(next.data.roles)
                    setPermOptions(next.data.perms)
                  }
                }
              }}
            >
              <h2>{userForm.id ? t('Edit user', 'កែអ្នកប្រើ') : t('Add user', 'បន្ថែមអ្នកប្រើ')}</h2>
              <label>{t('Username', 'ឈ្មោះអ្នកប្រើ')}<input value={userForm.username} onChange={(e) => setUserForm({ ...userForm, username: e.target.value.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 24) })} autoCapitalize="none" required /></label>
              <label>{t('Name', 'ឈ្មោះ')}<input value={userForm.name} onChange={(e) => setUserForm({ ...userForm, name: e.target.value })} required /></label>
              <label>{t('PIN', 'លេខសម្ងាត់')}<input value={userForm.pin} onChange={(e) => setUserForm({ ...userForm, pin: e.target.value.replace(/\D/g, '').slice(0, 6) })} inputMode="numeric" placeholder={userForm.id ? t('Leave blank to keep', 'ទុកទទេដើម្បីរក្សា') : '4-6 digits'} required={!userForm.id} /></label>
              <label>{t('Role', 'តួនាទី')}
                <select value={userForm.role} onChange={(e) => setUserForm({ ...userForm, role: e.target.value, shiftNo: e.target.value === 'cashier' && !userForm.shiftNo ? '1' : userForm.shiftNo })} required>
                  {roles.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
                </select>
              </label>
              <label>{t('Shift', 'វេន')}<input value={userForm.shiftNo} onChange={(e) => setUserForm({ ...userForm, shiftNo: e.target.value.replace(/\D/g, '').slice(0, 1) })} inputMode="numeric" placeholder={t('1-9 if needed', '១-៩ បើត្រូវ')} /></label>
              {userForm.id ? (
                <label>{t('Status', 'ស្ថានភាព')}
                  <select value={userForm.active ? 'on' : 'off'} onChange={(e) => setUserForm({ ...userForm, active: e.target.value === 'on' })}>
                    <option value="on">{t('On', 'បើក')}</option>
                    <option value="off">{t('Off', 'បិទ')}</option>
                  </select>
                </label>
              ) : null}
              <div className="form-actions">
                <button type="submit">{userForm.id ? t('Save user', 'រក្សាទុកអ្នកប្រើ') : t('Add user', 'បន្ថែមអ្នកប្រើ')}</button>
                {userForm.id ? <button type="button" className="ghost" onClick={() => setUserForm(emptyUser)}>{t('Cancel', 'បោះបង់')}</button> : null}
              </div>
            </form>
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('Username', 'ឈ្មោះអ្នកប្រើ')}</th>
                    <th>{t('Name', 'ឈ្មោះ')}</th>
                    <th>{t('Role', 'តួនាទី')}</th>
                    <th>{t('Shift', 'វេន')}</th>
                    <th>{t('Status', 'ស្ថានភាព')}</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {staff.map((row) => (
                    <tr key={row.id} className={row.active ? '' : 'low'}>
                      <td data-label={t('Username', 'ឈ្មោះអ្នកប្រើ')}>{row.username}</td>
                      <td data-label={t('Name', 'ឈ្មោះ')}>{row.name}</td>
                      <td data-label={t('Role', 'តួនាទី')}>{row.roleName}</td>
                      <td data-label={t('Shift', 'វេន')}>{row.shiftNo || '—'}</td>
                      <td data-label={t('Status', 'ស្ថានភាព')}>{row.active ? t('On', 'បើក') : t('Off', 'បិទ')}</td>
                      <td data-label="">
                        <button type="button" onClick={() => setUserForm({ id: row.id, username: row.username, name: row.name, pin: '', role: row.role, shiftNo: row.shiftNo ? String(row.shiftNo) : '', active: row.active })}>{t('Edit', 'កែ')}</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <form
              className="admin-form"
              onSubmit={async (event) => {
                event.preventDefault()
                const result = await api.saveRole({ id: roleForm.id || undefined, name: roleForm.name, perms: roleForm.perms })
                setNotice(result.ok ? result.toast || 'Role saved' : '')
                setError(result.ok ? '' : result.error)
                if (result.ok) {
                  setRoleForm(emptyRole)
                  const next = await api.adminStaff()
                  if (next.ok && next.data) {
                    setStaff(next.data.users)
                    setRoles(next.data.roles)
                    setPermOptions(next.data.perms)
                  }
                }
              }}
            >
              <h2>{roleForm.id ? t('Edit role', 'កែតួនាទី') : t('Add role', 'បន្ថែមតួនាទី')}</h2>
              <label>{t('Role name', 'ឈ្មោះតួនាទី')}<input value={roleForm.name} onChange={(e) => setRoleForm({ ...roleForm, name: e.target.value })} required /></label>
              <div className="perm-grid">
                {permOptions.map((perm) => (
                  <label key={perm.id} className="perm-item">
                    <input
                      type="checkbox"
                      checked={roleForm.perms.includes(perm.id)}
                      onChange={(e) => setRoleForm({
                        ...roleForm,
                        perms: e.target.checked ? [...roleForm.perms, perm.id] : roleForm.perms.filter((id) => id !== perm.id)
                      })}
                    />
                    {lang === 'km' ? perm.labelKm : perm.labelEn}
                  </label>
                ))}
              </div>
              <p className="hint">{t('Built-in roles stay locked. New roles use the ticks above.', 'តួនាទីដើមនៅថេរ។ តួនាទីថ្មីប្រើសិទ្ធិខាងលើ។')}</p>
              <div className="form-actions">
                <button type="submit">{roleForm.id ? t('Save role', 'រក្សាទុកតួនាទី') : t('Add role', 'បន្ថែមតួនាទី')}</button>
                {roleForm.id ? <button type="button" className="ghost" onClick={() => setRoleForm(emptyRole)}>{t('Cancel', 'បោះបង់')}</button> : null}
              </div>
            </form>
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('Role', 'តួនាទី')}</th>
                    <th>{t('Type', 'ប្រភេទ')}</th>
                    <th>{t('Permissions', 'សិទ្ធិ')}</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {roles.map((row) => (
                    <tr key={row.id}>
                      <td data-label={t('Role', 'តួនាទី')}>{row.name}</td>
                      <td data-label={t('Type', 'ប្រភេទ')}>{row.builtin ? t('Built-in', 'ដើម') : t('Custom', 'ថ្មី')}</td>
                      <td data-label={t('Permissions', 'សិទ្ធិ')}>{row.perms.map((id) => permOptions.find((perm) => perm.id === id)?.[lang === 'km' ? 'labelKm' : 'labelEn'] || id).join(', ')}</td>
                      <td data-label="">
                        {row.builtin ? '—' : <button type="button" onClick={() => setRoleForm({ id: row.id, name: row.name, perms: row.perms })}>{t('Edit', 'កែ')}</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
      </section>
      {toast ? <div className="toast">{toast}</div> : null}
    </main>
  )
}
