import { useEffect, useState } from 'react'
import type { DashboardItem, RoleDashboardData, Snapshot } from '@sleuk/shared/types.ts'
import { formatUsd } from '@sleuk/shared/money.ts'
import { api } from './api'
import { InventoryPanel } from './Inventory'
import { StatCard, StatGrid } from './Charts'
import { StockAlertList } from './StockAlertList'

type Lang = 'en' | 'km'
type Tab = 'overview' | 'available' | 'out' | 'low' | 'waiting' | 'stock'

function roleName(role: string, lang: Lang): string {
  const names: Record<string, [string, string]> = {
    cashier: ['Cashier', 'អ្នកគិតលុយ'],
    inventory: ['Inventory', 'ស្តុក'],
    manager: ['Manager', 'អ្នកគ្រប់គ្រង'],
    admin: ['Admin', 'អ្នកគ្រប់គ្រងប្រព័ន្ធ']
  }
  const pair = names[role]
  return pair ? (lang === 'km' ? pair[1] : pair[0]) : role
}

function qtyText(value: string): string {
  const amount = Number(value)
  if (!Number.isFinite(amount)) return value
  return Number.isInteger(amount) ? String(amount) : String(Number(amount.toFixed(3)))
}

export function StaffDashboard({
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
  const [tab, setTab] = useState<Tab>('overview')
  const [data, setData] = useState<RoleDashboardData | null>(null)
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const t = (en: string, km: string) => (lang === 'km' ? km : en)
  const canSell = Boolean(snap.user?.perms.includes('sale.create'))
  const canStock = Boolean(snap.user?.perms.includes('stock.grn'))
  const canSeeWaiting = Boolean(snap.user?.perms.includes('stock.read'))
  const role = snap.user?.role || data?.role || ''

  const load = () => {
    void api.dashboard().then((res) => {
      if (res.ok && res.data) {
        setData(res.data)
        setError('')
      } else setError(res.ok ? 'No dashboard' : res.error)
    })
  }

  useEffect(() => {
    load()
    const timer = window.setInterval(load, 4000)
    return () => window.clearInterval(timer)
  }, [])

  const match = (row: DashboardItem) => {
    const needle = query.trim().toLowerCase()
    return !needle || [row.barcode, row.nameEn, row.nameKm].some((value) => value.toLowerCase().includes(needle))
  }
  const rows = (tab === 'available' ? data?.availableRows : tab === 'out' ? data?.outRows : tab === 'low' ? data?.lowRows : tab === 'waiting' ? data?.waitingRows : [])?.filter(match) || []

  return (
    <main className="shell">
      <header className="bar">
        <div className="brand">
          <img src="/logo.jpg" alt="" />
          <span>{snap.storeNameKm}</span>
        </div>
        <div className="bar-meta">
          <span className="pill">{lang === 'km' ? `សូមស្វាគមន៍ ${snap.user?.username || ''}` : `Welcome ${snap.user?.username || ''}`}</span>
          <span className="pill">{roleName(role, lang)}</span>
        </div>
        <div className="bar-actions">
          {canSell ? <button onClick={onSell}>{t('Sell', 'លក់')}</button> : null}
          {canStock ? <button onClick={() => setTab(tab === 'stock' ? 'overview' : 'stock')}>{t('Add stock', 'បន្ថែមស្តុក')}</button> : null}
          <button onClick={onLang}>{lang === 'en' ? 'ខ្មែរ' : 'EN'}</button>
          <button onClick={onLogout}>{t('Sign out', 'ចាកចេញ')}</button>
        </div>
      </header>
      <section className="admin mx-auto w-full max-w-[1180px]">
        <h1 className="text-[28px] font-bold tracking-tight text-ink">{t(`${roleName(role, 'en')} dashboard`, `ផ្ទាំង${roleName(role, 'km')}`)}</h1>
        <p className="hint mb-4">{canSell
          ? t('See what you can sell, then tap Sell.', 'មើលទំនិញដែលអាចលក់ រួចចុច លក់។')
          : t('See stock, waiting prices, and items to add.', 'មើលស្តុក តម្លៃរង់ចាំ និងទំនិញត្រូវបន្ថែម។')}</p>
        <div className="admin-tabs">
          <button className={tab === 'overview' ? 'on' : ''} onClick={() => setTab('overview')}>{t('Overview', 'សង្ខេប')}</button>
          <button className={tab === 'available' ? 'on' : ''} onClick={() => setTab('available')}>{t('Available', 'អាចលក់')}</button>
          <button className={tab === 'out' ? 'on' : ''} onClick={() => setTab('out')}>{t('Out of stock', 'អស់ស្តុក')}</button>
          <button className={tab === 'low' ? 'on' : ''} onClick={() => setTab('low')}>{t('Low stock', 'ស្តុកទាប')}</button>
          {canSeeWaiting ? <button className={tab === 'waiting' ? 'on' : ''} onClick={() => setTab('waiting')}>{t('Waiting price', 'រង់ចាំតម្លៃ')}</button> : null}
          {canStock ? <button className={tab === 'stock' ? 'on' : ''} onClick={() => setTab('stock')}>{t('Add stock', 'បន្ថែមស្តុក')}</button> : null}
        </div>
        {error ? <p className="banner bad">{error}</p> : null}
        {tab === 'stock' && canStock ? <InventoryPanel lang={lang} onChanged={load} perms={snap.user?.perms || []} showTitle={false} /> : null}
        {tab !== 'stock' && data ? (
          <>
            <StatGrid>
              <StatCard label={t('Items', 'ទំនិញ')} value={String(data.items)} />
              <StatCard label={t('Available to sell', 'អាចលក់')} value={String(data.available)} tone="net" />
              <StatCard label={t('Low stock', 'ស្តុកទាប')} value={String(data.low)} tone={data.low ? 'warn' : 'plain'} />
              <StatCard label={t('Out of stock', 'អស់ស្តុក')} value={String(data.out)} tone={data.out ? 'warn' : 'plain'} />
              {canSeeWaiting ? <StatCard label={t('Waiting price', 'រង់ចាំតម្លៃ')} value={String(data.waitingPrice)} tone={data.waitingPrice ? 'warn' : 'plain'} /> : null}
            </StatGrid>
            {tab === 'overview' ? (
              <>
                <StockAlertList
                  lang={lang}
                  title={t('Out of stock', 'អស់ស្តុក')}
                  rows={data.outRows.map((row) => ({
                    id: row.id,
                    barcode: row.barcode,
                    nameEn: row.nameEn,
                    nameKm: row.nameKm,
                    qty: qtyText(canSeeWaiting ? row.onHand : row.sellable)
                  }))}
                />
                {canSeeWaiting ? (
                  <StockAlertList
                    lang={lang}
                    title={t('Waiting for manager selling price', 'រង់ចាំអ្នកគ្រប់គ្រងកំណត់តម្លៃលក់')}
                    rows={data.waitingRows.map((row) => ({
                      id: row.id,
                      barcode: row.barcode,
                      nameEn: row.nameEn,
                      nameKm: row.nameKm,
                      qty: qtyText(row.onHand)
                    }))}
                  />
                ) : null}
              </>
            ) : (
              <>
                <input
                  className="list-search"
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('Search item or barcode', 'ស្វែងរកទំនិញ ឬបាកូដ')}
                />
                <div className="table-scroll">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>{t('Item', 'ទំនិញ')}</th>
                        <th>{t('Barcode', 'បាកូដ')}</th>
                        <th>{t('Available', 'អាចលក់')}</th>
                        <th>{t('On hand', 'នៅសល់')}</th>
                        {canSell ? <th>{t('Price', 'តម្លៃ')}</th> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={row.id} className={row.status === 'out' || row.status === 'waiting' ? 'out' : row.status === 'low' ? 'low' : ''}>
                          <td data-label={t('Item', 'ទំនិញ')}>{lang === 'km' ? row.nameKm : row.nameEn}</td>
                          <td data-label={t('Barcode', 'បាកូដ')}>{row.barcode}</td>
                          <td className="num" data-label={t('Available', 'អាចលក់')}>{qtyText(row.sellable)}</td>
                          <td className="num" data-label={t('On hand', 'នៅសល់')}>{qtyText(row.onHand)}</td>
                          {canSell ? <td className="num" data-label={t('Price', 'តម្លៃ')}>{Number(row.priceUsd) > 0 ? formatUsd(row.priceUsd) : t('Waiting', 'រង់ចាំ')}</td> : null}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        ) : null}
      </section>
      {toast ? <div className="toast">{toast}</div> : null}
    </main>
  )
}
