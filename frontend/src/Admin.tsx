import { useEffect, useState } from 'react'
import type { AdminImportReport, AdminSalesReport, AdminStockRow, Snapshot } from '@sleuk/shared/types.ts'
import { formatUsd } from '@sleuk/shared/money.ts'
import { api } from './api'

type Lang = 'en' | 'km'
type Tab = 'inventory' | 'stock' | 'sales' | 'imports'

const emptyReceive = { productId: '', qty: '', cost: '', expiry: '', batchCode: '' }
const emptyItem = { sku: '', nameEn: '', nameKm: '', category: 'Grocery', price: '', barcode: '', qty: '', cost: '', expiry: '', batchCode: '' }

function when(value: string): string {
  return value ? value.replace('T', ' ').slice(0, 16) : ''
}

export function AdminDashboard({
  lang,
  snap,
  onSell,
  onLang,
  onLogout
}: {
  lang: Lang
  snap: Snapshot
  onSell: () => void
  onLang: () => void
  onLogout: () => void
}) {
  const [tab, setTab] = useState<Tab>('inventory')
  const [stock, setStock] = useState<AdminStockRow[]>([])
  const [sales, setSales] = useState<AdminSalesReport | null>(null)
  const [imports, setImports] = useState<AdminImportReport | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [receive, setReceive] = useState(emptyReceive)
  const [item, setItem] = useState(emptyItem)
  const t = (en: string, km: string) => (lang === 'km' ? km : en)

  const loadStock = () => {
    void api.adminStock().then((res) => (res.ok && res.data ? setStock(res.data) : setError(res.ok ? 'No stock' : res.error)))
  }

  useEffect(() => {
    setError('')
    if (tab === 'stock' || tab === 'inventory') loadStock()
    else if (tab === 'sales') {
      void api.adminSales().then((res) => (res.ok && res.data ? setSales(res.data) : setError(res.ok ? 'No sales' : res.error)))
    } else {
      void api.adminImports().then((res) => (res.ok && res.data ? setImports(res.data) : setError(res.ok ? 'No imports' : res.error)))
    }
  }, [tab])

  return (
    <main className="shell">
      <header className="bar">
        <div className="brand">
          <img src="/logo.jpg" alt="" />
          <span>
            {snap.storeNameEn}
            <small>{snap.storeNameKm}</small>
          </span>
        </div>
        <span className="pill">{snap.user?.name} · {snap.user?.role}</span>
        <span className="spacer" />
        <button onClick={onSell}>{t('Sell', 'លក់')}</button>
        <button onClick={onLang}>{lang === 'en' ? 'ខ្មែរ' : 'EN'}</button>
        <button onClick={onLogout}>{t('Sign out', 'ចាកចេញ')}</button>
      </header>
      <section className="admin">
        <h1>{t('Admin reports', 'របាយការណ៍អ្នកគ្រប់គ្រង')}</h1>
        <div className="admin-tabs">
          <button className={tab === 'inventory' ? 'on' : ''} onClick={() => setTab('inventory')}>{t('Inventory', 'ស្តុក')}</button>
          <button className={tab === 'stock' ? 'on' : ''} onClick={() => setTab('stock')}>{t('All stock', 'ស្តុកទាំងអស់')}</button>
          <button className={tab === 'sales' ? 'on' : ''} onClick={() => setTab('sales')}>{t('Sales report', 'របាយការណ៍លក់')}</button>
          <button className={tab === 'imports' ? 'on' : ''} onClick={() => setTab('imports')}>{t('Import report', 'របាយការណ៍នាំចូល')}</button>
        </div>
        {error ? <p className="hint">{error}</p> : null}
        {notice ? <p className="hint">{notice}</p> : null}
        {tab === 'inventory' ? (
          <>
            <form
              className="admin-form"
              onSubmit={async (event) => {
                event.preventDefault()
                const result = await api.receive(receive)
                setNotice(result.ok ? result.toast || 'Stock received' : result.error)
                if (result.ok) {
                  setReceive(emptyReceive)
                  loadStock()
                }
              }}
            >
              <h2>{t('Add stock', 'បន្ថែមស្តុក')}</h2>
              <label>{t('Item', 'ទំនិញ')}
                <select value={receive.productId} onChange={(e) => setReceive({ ...receive, productId: e.target.value })} required>
                  <option value="">{t('Choose item', 'ជ្រើសទំនិញ')}</option>
                  {stock.map((row) => <option key={row.id} value={row.id}>{row.sku} · {lang === 'km' ? row.nameKm : row.nameEn}</option>)}
                </select>
              </label>
              <label>{t('Quantity', 'ចំនួន')}<input value={receive.qty} onChange={(e) => setReceive({ ...receive, qty: e.target.value })} required /></label>
              <label>{t('Unit cost', 'ថ្លៃដើម')}<input value={receive.cost} onChange={(e) => setReceive({ ...receive, cost: e.target.value })} /></label>
              <label>{t('Expiry', 'ផុតកំណត់')}<input type="date" value={receive.expiry} onChange={(e) => setReceive({ ...receive, expiry: e.target.value })} /></label>
              <label>{t('Batch', 'ឡូត៍')}<input value={receive.batchCode} onChange={(e) => setReceive({ ...receive, batchCode: e.target.value })} /></label>
              <button type="submit">{t('Add stock', 'បន្ថែមស្តុក')}</button>
            </form>
            <form
              className="admin-form"
              onSubmit={async (event) => {
                event.preventDefault()
                const result = await api.addProduct(item)
                setNotice(result.ok ? result.toast || 'Item added' : result.error)
                if (result.ok) {
                  setItem(emptyItem)
                  loadStock()
                }
              }}
            >
              <h2>{t('Add new item', 'បន្ថែមទំនិញថ្មី')}</h2>
              <label>SKU<input value={item.sku} onChange={(e) => setItem({ ...item, sku: e.target.value })} required /></label>
              <label>{t('Name', 'ឈ្មោះ')}<input value={item.nameEn} onChange={(e) => setItem({ ...item, nameEn: e.target.value })} required /></label>
              <label>{t('Khmer name', 'ឈ្មោះខ្មែរ')}<input value={item.nameKm} onChange={(e) => setItem({ ...item, nameKm: e.target.value })} /></label>
              <label>{t('Category', 'ប្រភេទ')}<input value={item.category} onChange={(e) => setItem({ ...item, category: e.target.value })} /></label>
              <label>{t('Price', 'តម្លៃ')}<input value={item.price} onChange={(e) => setItem({ ...item, price: e.target.value })} required /></label>
              <label>{t('Barcode', 'បាកូដ')}<input value={item.barcode} onChange={(e) => setItem({ ...item, barcode: e.target.value })} /></label>
              <label>{t('Opening qty', 'ចំនួនដើម')}<input value={item.qty} onChange={(e) => setItem({ ...item, qty: e.target.value })} /></label>
              <label>{t('Unit cost', 'ថ្លៃដើម')}<input value={item.cost} onChange={(e) => setItem({ ...item, cost: e.target.value })} /></label>
              <label>{t('Expiry', 'ផុតកំណត់')}<input type="date" value={item.expiry} onChange={(e) => setItem({ ...item, expiry: e.target.value })} /></label>
              <label>{t('Batch', 'ឡូត៍')}<input value={item.batchCode} onChange={(e) => setItem({ ...item, batchCode: e.target.value })} /></label>
              <button type="submit">{t('Add item', 'បន្ថែមទំនិញ')}</button>
            </form>
            <table className="table">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>{t('Item', 'ទំនិញ')}</th>
                  <th>{t('On hand', 'នៅសល់')}</th>
                  <th>{t('Write off', 'កាត់ស្តុក')}</th>
                  <th>{t('Count', 'រាប់')}</th>
                </tr>
              </thead>
              <tbody>
                {stock.map((row) => (
                  <tr key={row.id} className={row.low ? 'low' : ''}>
                    <td>{row.sku}</td>
                    <td>{lang === 'km' ? row.nameKm : row.nameEn}</td>
                    <td>{row.onHand}</td>
                    <td>
                      <button onClick={async () => {
                        const result = await api.writeOff({ productId: row.id, qty: '1', reason: 'damage' })
                        setNotice(result.ok ? 'Written off 1' : result.error)
                        if (result.ok) loadStock()
                      }}>{t('Damage 1', 'ខូច 1')}</button>
                    </td>
                    <td>
                      <button onClick={async () => {
                        const counted = window.prompt(t('Counted quantity', 'ចំនួនរាប់'), row.onHand)
                        if (counted == null) return
                        const result = await api.count(row.id, counted)
                        setNotice(result.ok ? 'Count posted' : result.error)
                        if (result.ok) loadStock()
                      }}>{t('Count', 'រាប់')}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        ) : null}
        {tab === 'stock' ? (
          <table className="table">
            <thead>
              <tr>
                <th>SKU</th>
                <th>{t('Item', 'ទំនិញ')}</th>
                <th>{t('Category', 'ប្រភេទ')}</th>
                <th>{t('Price', 'តម្លៃ')}</th>
                <th>{t('On hand', 'នៅសល់')}</th>
                <th>{t('Reorder', 'បញ្ជាទិញឡើងវិញ')}</th>
                <th>{t('Expiry', 'ផុតកំណត់')}</th>
              </tr>
            </thead>
            <tbody>
              {stock.map((row) => (
                <tr key={row.id} className={row.low ? 'low' : ''}>
                  <td>{row.sku}</td>
                  <td>{lang === 'km' ? row.nameKm : row.nameEn}</td>
                  <td>{row.category}</td>
                  <td>{formatUsd(row.priceUsd)}</td>
                  <td>{row.onHand}</td>
                  <td>{row.reorderPoint}</td>
                  <td>{row.nextExpiry || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {tab === 'sales' && sales ? (
          <>
            <div className="admin-stats">
              <span>{t('Sales', 'ការលក់')} <b>{sales.saleCount}</b></span>
              <span>{t('Gross', 'សរុប')} <b>{formatUsd(sales.grossUsd)}</b></span>
              <span>{t('Discount', 'បញ្ចុះ')} <b>{formatUsd(sales.discountUsd)}</b></span>
              <span>{t('Refunds', 'សងប្រាក់')} <b>{sales.refundCount} · {formatUsd(sales.refundUsd)}</b></span>
              <span>{t('Net', 'សុទ្ធ')} <b>{formatUsd(sales.netUsd)}</b></span>
            </div>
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
                {sales.rows.map((row) => (
                  <tr key={row.id}>
                    <td>#{row.ticketNo}</td>
                    <td>{when(row.completedAt)}</td>
                    <td>{row.cashier}</td>
                    <td>{row.kind}</td>
                    <td>{row.methods || '—'}</td>
                    <td>{formatUsd(row.discountUsd)}</td>
                    <td>{formatUsd(row.grandUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        ) : null}
        {tab === 'imports' && imports ? (
          <>
            <div className="admin-stats">
              <span>{t('Receipts', 'ការទទួល')} <b>{imports.receiptCount}</b></span>
              <span>{t('Quantity', 'បរិមាណ')} <b>{imports.qty}</b></span>
              <span>{t('Cost', 'ថ្លៃដើម')} <b>{formatUsd(imports.costUsd)}</b></span>
            </div>
            <table className="table">
              <thead>
                <tr>
                  <th>{t('Received', 'ទទួល')}</th>
                  <th>{t('Batch', 'ឡូត៍')}</th>
                  <th>SKU</th>
                  <th>{t('Item', 'ទំនិញ')}</th>
                  <th>{t('Qty', 'ចំនួន')}</th>
                  <th>{t('Unit cost', 'ថ្លៃដើម')}</th>
                  <th>{t('Cost', 'ថ្លៃ')}</th>
                  <th>{t('Expiry', 'ផុតកំណត់')}</th>
                  <th>{t('By', 'ដោយ')}</th>
                </tr>
              </thead>
              <tbody>
                {imports.rows.map((row) => (
                  <tr key={row.id}>
                    <td>{when(row.receivedAt)}</td>
                    <td>{row.batchCode}</td>
                    <td>{row.sku}</td>
                    <td>{lang === 'km' ? row.nameKm : row.nameEn}</td>
                    <td>{row.qty}</td>
                    <td>{formatUsd(row.unitCostUsd)}</td>
                    <td>{formatUsd(row.costUsd)}</td>
                    <td>{row.expiry || '—'}</td>
                    <td>{row.receivedBy || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        ) : null}
      </section>
    </main>
  )
}
