import { useEffect, useRef, useState } from 'react'
import { formatUsd } from '@sleuk/shared/money.ts'
import type { PendingPriceRow, StockChangeRow, SupplierRow } from '@sleuk/shared/types.ts'
import { api } from './api'
import { BarChart } from './Charts'
import { StockAlertList } from './StockAlertList'

type Lang = 'en' | 'km'
type StockRow = {
  id: string
  sku: string
  barcode: string
  nameEn: string
  nameKm: string
  onHand: string
  reorderPoint: string
  price: string
  discountKind: string
  discountValue: string
  supplierId: string
  supplierName: string
  supplierPhone: string
  hasPhoto: boolean
  pendingQty: string
  sellableQty: string
}

function readPhoto(file: File): Promise<{ mime: string; dataBase64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve({ mime: file.type || 'image/jpeg', dataBase64: String(reader.result || '') })
    reader.onerror = () => reject(new Error('Could not read photo'))
    reader.readAsDataURL(file)
  })
}

function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('Could not read file'))
    reader.readAsDataURL(file)
  })
}

const emptyReceive = { productId: '', qty: '', cost: '', price: '', expiry: '', supplierId: '' }
const emptyItem = { nameEn: '', nameKm: '', category: 'Grocery', price: '', barcode: '', qty: '', cost: '', expiry: '', supplierId: '' }
const emptySupplier = { id: '', name: '', contactName: '', phone: '', email: '', address: '', notes: '' }

function when(value: string): string {
  return value ? value.replace('T', ' ').slice(0, 16) : ''
}

function kindLabel(kind: string, lang: Lang): string {
  const labels: Record<string, [string, string]> = {
    grn: ['Added', 'បន្ថែម'],
    damage: ['Damage', 'ខូច'],
    shrink: ['Shrink', 'បាត់'],
    expiry_writeoff: ['Expired', 'ផុតកំណត់'],
    cycle_count_adj: ['Count adjust', 'កែចំនួនរាប់']
  }
  const pair = labels[kind] || [kind, kind]
  return lang === 'km' ? pair[1] : pair[0]
}

export function InventoryPanel({ lang, padded = false, onChanged, perms = [], showTitle = true, pricesOnly = false }: { lang: Lang; padded?: boolean; onChanged?: () => void; perms?: string[]; showTitle?: boolean; pricesOnly?: boolean }) {
  const [stock, setStock] = useState<StockRow[]>([])
  const [changes, setChanges] = useState<StockChangeRow[]>([])
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [receive, setReceive] = useState(emptyReceive)
  const [item, setItem] = useState(emptyItem)
  const [supplier, setSupplier] = useState(emptySupplier)
  const [discounts, setDiscounts] = useState<Record<string, { kind: string; value: string }>>({})
  const [photos, setPhotos] = useState<Record<string, string>>({})
  const [newPhoto, setNewPhoto] = useState<File | null>(null)
  const [importFile, setImportFile] = useState<File | null>(null)
  const [pending, setPending] = useState<PendingPriceRow[]>([])
  const [prices, setPrices] = useState<Record<string, string>>({})
  const [priceQuery, setPriceQuery] = useState('')
  const [stockQuery, setStockQuery] = useState('')
  const [scan, setScan] = useState('')
  const scanRef = useRef<HTMLInputElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const lastScan = useRef({ code: '', at: 0 })
  const t = (en: string, km: string) => (lang === 'km' ? km : en)
  const canPrice = perms.includes('product.price')
  const focusScan = () => window.setTimeout(() => scanRef.current?.focus(), 0)
  const matchText = (query: string, ...values: string[]) => {
    const needle = query.trim().toLowerCase()
    return !needle || values.some((value) => value.toLowerCase().includes(needle))
  }
  const pendingShown = pending.filter((row) => matchText(priceQuery, row.barcode, row.nameEn, row.nameKm))
  const stockShown = stock.filter((row) => matchText(stockQuery, row.barcode, row.sku, row.nameEn, row.nameKm, row.supplierName))
  const savePrice = async (productId: string) => {
    const result = await api.setSellingPrice(productId, prices[productId] || '')
    setNotice(result.ok ? result.toast || 'Selling price saved' : '')
    setError(result.ok ? '' : result.error)
    if (result.ok) load()
  }

  const load = () => {
    void api.stock().then((res) => {
      if (!res.ok || !res.rows) {
        setError(res.error || 'No stock')
        return
      }
      const next = res.rows.map((row) => ({
        id: String(row.id),
        sku: String(row.sku),
        barcode: String(row.barcode ?? ''),
        nameEn: String(row.name_en),
        nameKm: String(row.name_km),
        onHand: String(row.on_hand),
        reorderPoint: String(row.reorder_point ?? '0'),
        price: String(row.list_price ?? ''),
        discountKind: String(row.discount_kind || 'none'),
        discountValue: String(row.discount_value || '0'),
        supplierId: String(row.supplier_id ?? ''),
        supplierName: String(row.supplier_name ?? ''),
        supplierPhone: String(row.supplier_phone ?? ''),
        hasPhoto: Boolean(row.photo_file),
        pendingQty: String(row.pending_qty ?? '0'),
        sellableQty: String(row.sellable_qty ?? row.on_hand ?? '0')
      }))
      setStock(next)
      setDiscounts(Object.fromEntries(next.map((row) => [row.id, { kind: row.discountKind, value: row.discountKind === 'none' ? '' : String(Number(row.discountValue)) }])))
      void Promise.all(next.filter((row) => row.hasPhoto).map(async (row) => [row.id, await api.photoBlob(row.id)] as const)).then((pairs) => {
        setPhotos(Object.fromEntries(pairs.filter((pair) => pair[1]).map((pair) => [pair[0], pair[1] as string])))
      })
      onChanged?.()
    })
    void api.stockChanges().then((res) => {
      if (res.ok && res.data) setChanges(res.data)
      else if (!res.ok) setError(res.error)
    })
    void api.suppliers().then((res) => {
      if (res.ok && res.data) setSuppliers(res.data)
      else if (!res.ok) setError(res.error)
    })
    void api.pendingPrices().then((res) => {
      if (res.ok && res.data) {
        setPending(res.data)
        setPrices((prev) => Object.fromEntries(res.data!.map((row) => [row.id, prev[row.id] || (Number(row.currentPrice) > 0 ? row.currentPrice : '')])))
      }
    })
  }

  useEffect(() => { load() }, [])
  useEffect(() => { if (!pricesOnly) focusScan() }, [pricesOnly])

  const applyScan = async (raw: string) => {
    const code = raw.trim()
    setScan('')
    if (!code) return
    const now = Date.now()
    if (lastScan.current.code === code && now - lastScan.current.at < 250) {
      focusScan()
      return
    }
    lastScan.current = { code, at: now }
    const result = await api.lookupStock(code)
    if (!result.ok || !result.data) {
      setError(result.ok ? 'Scan failed' : result.error)
      focusScan()
      return
    }
    setError('')
    if (result.data.found && result.data.product) {
      const product = result.data.product
      setReceive((prev) => {
        if (prev.productId === product.id) {
          const nextQty = String((Number(prev.qty) || 0) + 1)
          return { ...prev, qty: nextQty }
        }
        return {
          productId: product.id,
          qty: '1',
          cost: '',
          price: canPrice ? product.price : '',
          expiry: '',
          supplierId: product.supplierId
        }
      })
      setNotice(t(`Scanned ${product.nameEn}. Check quantity, then Add stock.`, `បានស្កេន ${product.nameKm}។ ពិនិត្យចំនួន រួចបន្ថែមស្តុក។`))
      focusScan()
      return
    }
    setItem({ ...emptyItem, barcode: code })
    setNotice(t('New barcode. Fill the item details, then Add item.', 'បាកូដថ្មី។ បំពេញព័ត៌មានទំនិញ រួចបន្ថែមទំនិញ។'))
    window.setTimeout(() => nameRef.current?.focus(), 0)
  }

  return (
    <section className={padded ? 'admin' : undefined}>
      {showTitle ? <h1>{t('Inventory', 'ស្តុក')}</h1> : null}
      {error ? <p className="banner bad">{error}</p> : null}
      {notice ? <p className="banner ok">{notice}</p> : null}
      {pending.length && !canPrice ? (
        <StockAlertList
          lang={lang}
          title={t('Waiting for manager selling price', 'រង់ចាំអ្នកគ្រប់គ្រងកំណត់តម្លៃលក់')}
          qtyLabelEn="Waiting qty"
          qtyLabelKm="ចំនួនរង់ចាំ"
          rows={pending.map((row) => ({
            id: row.id,
            barcode: row.barcode,
            nameEn: row.nameEn,
            nameKm: row.nameKm,
            qty: row.pendingQty
          }))}
        />
      ) : null}
      {canPrice && (pending.length || pricesOnly) ? (
        <div className="price-panel" id="set-selling-price">
          <h2 className="text-xl font-bold tracking-tight">{t('Set selling price', 'កំណត់តម្លៃលក់')}</h2>
          <p className="hint">{t('Stock cannot be sold until a manager sets the selling price. Search, then save each price.', 'ស្តុកមិនអាចលក់បានទេ រហូតដល់អ្នកគ្រប់គ្រងកំណត់តម្លៃលក់។ ស្វែងរក រួចរក្សាទុកតម្លៃនីមួយៗ។')}</p>
          {pending.length ? (
            <>
              <input
                type="search"
                value={priceQuery}
                onChange={(e) => setPriceQuery(e.target.value)}
                placeholder={t('Search item or barcode', 'ស្វែងរកទំនិញ ឬបាកូដ')}
              />
              <div className="table-scroll">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{t('Barcode', 'បាកូដ')}</th>
                      <th>{t('Item', 'ទំនិញ')}</th>
                      <th>{t('Waiting qty', 'ចំនួនរង់ចាំ')}</th>
                      <th>{t('Unit cost', 'ថ្លៃដើម')}</th>
                      <th>{t('Selling price', 'តម្លៃលក់')}</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {pendingShown.map((row) => (
                      <tr key={row.id}>
                        <td data-label={t('Barcode', 'បាកូដ')}>{row.barcode}</td>
                        <td data-label={t('Item', 'ទំនិញ')}>{lang === 'km' ? row.nameKm : row.nameEn}</td>
                        <td className="num" data-label={t('Waiting qty', 'ចំនួនរង់ចាំ')}>{row.pendingQty}</td>
                        <td className="num" data-label={t('Unit cost', 'ថ្លៃដើម')}>{row.costUsd ? formatUsd(row.costUsd) : '—'}</td>
                        <td data-label={t('Selling price', 'តម្លៃលក់')}>
                          <input value={prices[row.id] || ''} onChange={(e) => setPrices((prev) => ({ ...prev, [row.id]: e.target.value }))} />
                        </td>
                        <td data-label="">
                          <button type="button" className="primary" onClick={() => void savePrice(row.id)}>{t('Save price', 'រក្សាទុកតម្លៃ')}</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : <p className="hint">{t('All items have a selling price.', 'ទំនិញទាំងអស់មានតម្លៃលក់ហើយ។')}</p>}
        </div>
      ) : null}
      {pricesOnly ? null : <>
      <form
        className="scan-stock"
        onSubmit={(event) => {
          event.preventDefault()
          void applyScan(scan)
        }}
      >
        <h2>{t('Scan barcode', 'ស្កេនបាកូដ')}</h2>
        <div className="scan-row">
          <label>{t('Barcode', 'បាកូដ')}
            <input
              ref={scanRef}
              value={scan}
              autoFocus
              autoComplete="off"
              placeholder={t('Scan or type barcode', 'ស្កេន ឬវាយបាកូដ')}
              onChange={(e) => setScan(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return
                e.preventDefault()
                void applyScan(scan)
              }}
            />
          </label>
          <button type="submit">{t('Scan', 'ស្កេន')}</button>
        </div>
        <p className="hint">{t('Known barcode fills Add stock. Unknown barcode opens Add new item. Scan the same item again to add 1.', 'បាកូដដែលមានរួច បំពេញបន្ថែមស្តុក។ បាកូដថ្មី បើកបន្ថែមទំនិញថ្មី។ ស្កេនទំនិញដដែលម្ដងទៀត ដើម្បីបន្ថែម ១។')}</p>
      </form>
      <StockAlertList
        lang={lang}
        title={t('Out of stock', 'អស់ស្តុក')}
        rows={stock.filter((row) => Number(row.onHand) <= 0).map((row) => ({
          id: row.id,
          barcode: row.barcode || row.sku,
          nameEn: row.nameEn,
          nameKm: row.nameKm,
          qty: row.onHand
        }))}
      />
      <form
        className="admin-form"
        onSubmit={async (event) => {
          event.preventDefault()
          const result = await api.receive(receive)
          setNotice(result.ok ? result.toast || 'Stock received' : result.error)
          if (result.ok) {
            setReceive(emptyReceive)
            load()
            focusScan()
          }
        }}
      >
        <h2>{t('Add stock', 'បន្ថែមស្តុក')}</h2>
        <label>{t('Item', 'ទំនិញ')}
          <select
            value={receive.productId}
            onChange={(e) => {
              const productId = e.target.value
              const row = stock.find((item) => item.id === productId)
              setReceive({ ...receive, productId, price: row?.price || '', supplierId: row?.supplierId || receive.supplierId })
            }}
            required
          >
            <option value="">{t('Choose item', 'ជ្រើសទំនិញ')}</option>
            {stock.map((row) => <option key={row.id} value={row.id}>{row.barcode || row.sku} · {lang === 'km' ? row.nameKm : row.nameEn}</option>)}
          </select>
        </label>
        <label>{t('Quantity', 'ចំនួន')}<input value={receive.qty} onChange={(e) => setReceive({ ...receive, qty: e.target.value })} required /></label>
        {canPrice ? <label>{t('Selling price', 'តម្លៃលក់')}<input value={receive.price} onChange={(e) => setReceive({ ...receive, price: e.target.value })} /></label> : <p className="hint">{t('Manager will set the selling price before this stock can be sold.', 'អ្នកគ្រប់គ្រងនឹងកំណត់តម្លៃលក់ មុនស្តុកនេះអាចលក់បាន។')}</p>}
        {canPrice ? <p className="hint">{t('Leave selling price blank to import as inventory. A manager can set it later.', 'ទុកតម្លៃលក់ទទេដើម្បីនាំចូលជាស្តុក។ អ្នកគ្រប់គ្រងអាចកំណត់ពេលក្រោយ។')}</p> : null}
        <label>{t('Unit cost', 'ថ្លៃដើម')}<input value={receive.cost} onChange={(e) => setReceive({ ...receive, cost: e.target.value })} /></label>
        <label>{t('Expiry', 'ផុតកំណត់')}<input type="date" value={receive.expiry} onChange={(e) => setReceive({ ...receive, expiry: e.target.value })} /></label>
        <label>{t('Supplier', 'អ្នកផ្គត់ផ្គង់')}
          <select value={receive.supplierId} onChange={(e) => setReceive({ ...receive, supplierId: e.target.value })} required>
            <option value="">{t('Choose supplier', 'ជ្រើសអ្នកផ្គត់ផ្គង់')}</option>
            {suppliers.map((row) => <option key={row.id} value={row.id}>{row.name} · {row.phone || row.email}</option>)}
          </select>
        </label>
        <p className="hint">{t('Lot no. is automatic.', 'លេខឡូត៍ស្វ័យប្រវត្តិ។')}</p>
        <div className="form-actions">
          <button type="submit">{t('Add stock', 'បន្ថែមស្តុក')}</button>
        </div>
      </form>
      <form
        className="admin-form"
        onSubmit={async (event) => {
          event.preventDefault()
          if (!importFile) {
            setError(t('Choose an Excel file', 'ជ្រើសឯកសារ Excel'))
            return
          }
          const dataBase64 = await readFile(importFile)
          const result = await api.importStock(importFile.name, dataBase64)
          setNotice(result.ok ? result.toast || 'Stock imported' : '')
          setError(result.ok ? '' : result.error)
          if (result.ok) {
            setImportFile(null)
            load()
          }
        }}
      >
        <h2>{t('Import stock from Excel', 'នាំចូលស្តុកពី Excel')}</h2>
        <label className="wide-field">{t('Excel file', 'ឯកសារ Excel')}
          <input type="file" accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" onChange={(e) => setImportFile(e.target.files?.[0] || null)} />
        </label>
        <p className="hint">{canPrice
          ? t('Import the inventory Excel with Item Name and Current Stock. If Selling price is missing, stock is imported as inventory and a manager can set it later. Lot no. is automatic.', 'នាំចូលឯកសារ Excel ស្តុកដែលមាន Item Name និង Current Stock។ បើគ្មានតម្លៃលក់ ស្តុកនឹងនាំចូលជាស្តុក ហើយអ្នកគ្រប់គ្រងអាចកំណត់ពេលក្រោយ។ លេខឡូត៍ស្វ័យប្រវត្តិ។')
          : t('Import the inventory Excel with Item Name and Current Stock. Selling price cannot be uploaded. A manager must set it before sale. Lot no. is automatic.', 'នាំចូលឯកសារ Excel ស្តុកដែលមាន Item Name និង Current Stock។ មិនអាចបញ្ចូលតម្លៃលក់បានទេ។ អ្នកគ្រប់គ្រងត្រូវកំណត់មុនលក់។ លេខឡូត៍ស្វ័យប្រវត្តិ។')}</p>
        <div className="form-actions">
          <button type="button" className="ghost" onClick={() => void api.receiveTemplate().then((result) => { if (!result.ok) setError(result.error) })}>{t('Download template', 'ទាញគំរូ')}</button>
          <button type="submit">{t('Import Excel', 'នាំចូល Excel')}</button>
        </div>
      </form>
      <form
        className="admin-form"
        onSubmit={async (event) => {
          event.preventDefault()
          const result = await api.addProduct(item)
          if (!result.ok) {
            setNotice('')
            setError(result.error)
            return
          }
          const created = result.data && typeof result.data === 'object' ? result.data : null
          let notice = result.toast || (created?.barcode ? `Item added · barcode ${created.barcode}` : 'Item added')
          if (newPhoto && created?.id) {
            const photo = await readPhoto(newPhoto)
            const uploaded = await api.uploadPhoto(created.id, photo.mime, photo.dataBase64)
            if (!uploaded.ok) notice = uploaded.error
          }
          if (created?.id && perms.includes('label.print')) {
            const printed = await api.label(created.id)
            notice = printed.ok
              ? `${notice} · ${t('Label ready to print', 'ស្លាករួចសម្រាប់បោះពុម្ព')}`
              : `${notice} · ${printed.error}`
          }
          setError('')
          setNotice(notice)
          setItem(emptyItem)
          setNewPhoto(null)
          load()
          focusScan()
        }}
      >
        <h2>{t('Add new item', 'បន្ថែមទំនិញថ្មី')}</h2>
        <label>{t('Barcode', 'បាកូដ')}<input value={item.barcode} onChange={(e) => setItem({ ...item, barcode: e.target.value })} placeholder={t('Leave blank to generate', 'ទុកទទេដើម្បីបង្កើត')} /></label>
        <label>{t('Name', 'ឈ្មោះ')}<input ref={nameRef} value={item.nameEn} onChange={(e) => setItem({ ...item, nameEn: e.target.value })} required /></label>
        <label>{t('Khmer name', 'ឈ្មោះខ្មែរ')}<input value={item.nameKm} onChange={(e) => setItem({ ...item, nameKm: e.target.value })} /></label>
        <label>{t('Category', 'ប្រភេទ')}<input value={item.category} onChange={(e) => setItem({ ...item, category: e.target.value })} /></label>
        {canPrice ? <label>{t('Price', 'តម្លៃ')}<input value={item.price} onChange={(e) => setItem({ ...item, price: e.target.value })} /></label> : <p className="hint">{t('Manager will set the selling price before this item can be sold.', 'អ្នកគ្រប់គ្រងនឹងកំណត់តម្លៃលក់ មុនទំនិញនេះអាចលក់បាន។')}</p>}
        {canPrice ? <p className="hint">{t('Leave selling price blank to add as inventory. A manager can set it later.', 'ទុកតម្លៃលក់ទទេដើម្បីបន្ថែមជាស្តុក។ អ្នកគ្រប់គ្រងអាចកំណត់ពេលក្រោយ។')}</p> : null}
        <label>{t('Opening qty', 'ចំនួនដើម')}<input value={item.qty} onChange={(e) => setItem({ ...item, qty: e.target.value })} /></label>
        <label>{t('Unit cost', 'ថ្លៃដើម')}<input value={item.cost} onChange={(e) => setItem({ ...item, cost: e.target.value })} /></label>
        <label>{t('Expiry', 'ផុតកំណត់')}<input type="date" value={item.expiry} onChange={(e) => setItem({ ...item, expiry: e.target.value })} /></label>
        <label>{t('Supplier', 'អ្នកផ្គត់ផ្គង់')}
          <select value={item.supplierId} onChange={(e) => setItem({ ...item, supplierId: e.target.value })} required>
            <option value="">{t('Choose supplier', 'ជ្រើសអ្នកផ្គត់ផ្គង់')}</option>
            {suppliers.map((row) => <option key={row.id} value={row.id}>{row.name} · {row.phone || row.email}</option>)}
          </select>
        </label>
        <label className="wide-field">{t('Product photo', 'រូបទំនិញ')}<input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => setNewPhoto(e.target.files?.[0] || null)} /></label>
        <p className="hint">{t('Blank barcode is generated. After add, print the label and stick it on the product. Lot no. is automatic.', 'បាកូដទទេនឹងបង្កើតស្វ័យប្រវត្តិ។ បន្ទាប់ពីបន្ថែម បោះពុម្ពស្លាកហើយបិទលើទំនិញ។ លេខឡូត៍ស្វ័យប្រវត្តិ។')}</p>
        <div className="form-actions">
          <button type="submit">{t('Add item', 'បន្ថែមទំនិញ')}</button>
        </div>
      </form>
      <form
        className="admin-form"
        onSubmit={async (event) => {
          event.preventDefault()
          const result = await api.saveSupplier(supplier)
          setNotice(result.ok ? result.toast || 'Supplier saved' : result.error)
          if (result.ok) {
            setSupplier(emptySupplier)
            load()
          }
        }}
      >
        <h2>{t('Suppliers', 'អ្នកផ្គត់ផ្គង់')}</h2>
        <label>{t('Supplier name', 'ឈ្មោះអ្នកផ្គត់ផ្គង់')}<input value={supplier.name} onChange={(e) => setSupplier({ ...supplier, name: e.target.value })} required /></label>
        <label>{t('Contact person', 'អ្នកទំនាក់ទំនង')}<input value={supplier.contactName} onChange={(e) => setSupplier({ ...supplier, contactName: e.target.value })} /></label>
        <label>{t('Phone', 'ទូរស័ព្ទ')}<input value={supplier.phone} onChange={(e) => setSupplier({ ...supplier, phone: e.target.value })} /></label>
        <label>{t('Email', 'អ៊ីមែល')}<input value={supplier.email} onChange={(e) => setSupplier({ ...supplier, email: e.target.value })} /></label>
        <label>{t('Address', 'អាសយដ្ឋាន')}<input value={supplier.address} onChange={(e) => setSupplier({ ...supplier, address: e.target.value })} /></label>
        <label>{t('Notes', 'កំណត់ចំណាំ')}<input value={supplier.notes} onChange={(e) => setSupplier({ ...supplier, notes: e.target.value })} /></label>
        <div className="form-actions">
          <button type="submit">{supplier.id ? t('Update supplier', 'កែអ្នកផ្គត់ផ្គង់') : t('Save supplier', 'រក្សាទុកអ្នកផ្គត់ផ្គង់')}</button>
          {supplier.id ? <button type="button" className="ghost" onClick={() => setSupplier(emptySupplier)}>{t('Cancel', 'បោះបង់')}</button> : null}
        </div>
      </form>
      <div className="table-scroll">
        <table className="table">
          <thead>
            <tr>
              <th>{t('Supplier', 'អ្នកផ្គត់ផ្គង់')}</th>
              <th>{t('Contact', 'ទំនាក់ទំនង')}</th>
              <th>{t('Phone', 'ទូរស័ព្ទ')}</th>
              <th>{t('Email', 'អ៊ីមែល')}</th>
              <th>{t('Address', 'អាសយដ្ឋាន')}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {suppliers.map((row) => (
              <tr key={row.id}>
                <td data-label={t('Supplier', 'អ្នកផ្គត់ផ្គង់')}>{row.name}</td>
                <td data-label={t('Contact', 'ទំនាក់ទំនង')}>{row.contactName || '—'}</td>
                <td data-label={t('Phone', 'ទូរស័ព្ទ')}>{row.phone || '—'}</td>
                <td data-label={t('Email', 'អ៊ីមែល')}>{row.email || '—'}</td>
                <td data-label={t('Address', 'អាសយដ្ឋាន')}>{row.address || '—'}</td>
                <td data-label="">
                  <button type="button" onClick={() => setSupplier({
                    id: row.id,
                    name: row.name,
                    contactName: row.contactName,
                    phone: row.phone,
                    email: row.email,
                    address: row.address,
                    notes: row.notes
                  })}>{t('Edit', 'កែ')}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="list-tools">
        <h2>{t('All stock', 'ស្តុកទាំងអស់')}</h2>
        <input
          type="search"
          value={stockQuery}
          onChange={(e) => setStockQuery(e.target.value)}
          placeholder={t('Search item or barcode', 'ស្វែងរកទំនិញ ឬបាកូដ')}
        />
      </div>
      <div className="table-scroll">
        <table className="table">
          <thead>
            <tr>
              <th>{t('Photo', 'រូប')}</th>
              <th>{t('Barcode', 'បាកូដ')}</th>
              <th>{t('Item', 'ទំនិញ')}</th>
              <th>{t('On hand', 'នៅសល់')}</th>
              <th>{t('Selling price', 'តម្លៃលក់')}</th>
              {perms.includes('product.discount') ? <th>{t('Discount', 'បញ្ចុះ')}</th> : null}
              <th>{t('Supplier', 'អ្នកផ្គត់ផ្គង់')}</th>
              <th>{t('Phone', 'ទូរស័ព្ទ')}</th>
              {perms.includes('label.print') ? <th>{t('Label', 'ស្លាក')}</th> : null}
              {perms.includes('stock.writeoff') ? <th>{t('Write off', 'កាត់ស្តុក')}</th> : null}
              {perms.includes('stock.count') ? <th>{t('Count', 'រាប់')}</th> : null}
            </tr>
          </thead>
          <tbody>
            {stockShown.map((row) => (
              <tr key={row.id} className={Number(row.onHand) <= 0 ? 'out' : Number(row.onHand) <= Number(row.reorderPoint) ? 'low' : ''}>
                <td data-label={t('Photo', 'រូប')}>
                  <div className="photo-edit">
                    {photos[row.id] ? <img src={photos[row.id]} alt="" /> : <span>{t('No photo', 'គ្មានរូប')}</span>}
                    {perms.includes('stock.grn') ? (
                      <label>
                        {t('Upload', 'បញ្ចូល')}
                        <input type="file" accept="image/jpeg,image/png,image/webp" onChange={async (e) => {
                          const file = e.target.files?.[0]
                          e.target.value = ''
                          if (!file) return
                          const photo = await readPhoto(file)
                          const result = await api.uploadPhoto(row.id, photo.mime, photo.dataBase64)
                          setNotice(result.ok ? result.toast || 'Photo saved' : result.error)
                          if (result.ok) load()
                        }} />
                      </label>
                    ) : null}
                  </div>
                </td>
                <td data-label={t('Barcode', 'បាកូដ')}>{row.barcode || '—'}</td>
                <td data-label={t('Item', 'ទំនិញ')}>{lang === 'km' ? row.nameKm : row.nameEn}</td>
                <td className="num" data-label={t('On hand', 'នៅសល់')}>{row.onHand}</td>
                <td className="num" data-label={t('Selling price', 'តម្លៃលក់')}>
                  {canPrice ? (
                    <div className="price-edit">
                      <input value={prices[row.id] ?? (Number(row.price) > 0 ? row.price : '')} onChange={(e) => setPrices((prev) => ({ ...prev, [row.id]: e.target.value }))} />
                      <button type="button" className="primary" onClick={() => void savePrice(row.id)}>{t('Save price', 'រក្សាទុកតម្លៃ')}</button>
                    </div>
                  ) : (
                    <>{Number(row.price) > 0 ? formatUsd(row.price) : t('Waiting', 'រង់ចាំ')}{Number(row.pendingQty) > 0 ? ` · ${t('not for sale', 'មិនទាន់លក់')}` : ''}</>
                  )}
                </td>
                {perms.includes('product.discount') ? (
                  <td data-label={t('Discount', 'បញ្ចុះ')}>
                    <div className="discount-edit">
                      <select
                        value={discounts[row.id]?.kind || 'none'}
                        onChange={(e) => setDiscounts((prev) => ({ ...prev, [row.id]: { kind: e.target.value, value: prev[row.id]?.value || '' } }))}
                      >
                        <option value="none">{t('None', 'គ្មាន')}</option>
                        <option value="percent">{t('Percent', 'ភាគរយ')}</option>
                        <option value="amount">{t('USD off', 'ដុល្លារបញ្ចុះ')}</option>
                      </select>
                      <input
                        value={discounts[row.id]?.value || ''}
                        placeholder={discounts[row.id]?.kind === 'percent' ? '%' : '$'}
                        disabled={(discounts[row.id]?.kind || 'none') === 'none'}
                        onChange={(e) => setDiscounts((prev) => ({ ...prev, [row.id]: { kind: prev[row.id]?.kind || 'none', value: e.target.value } }))}
                      />
                      <button onClick={async () => {
                        const draft = discounts[row.id] || { kind: 'none', value: '0' }
                        const result = await api.setDiscount(row.id, draft.kind, draft.kind === 'none' ? '0' : draft.value)
                        setNotice(result.ok ? result.toast || 'Discount saved' : result.error)
                        if (result.ok) load()
                      }}>{t('Save', 'រក្សាទុក')}</button>
                    </div>
                  </td>
                ) : null}
                <td data-label={t('Supplier', 'អ្នកផ្គត់ផ្គង់')}>{row.supplierName || '—'}</td>
                <td data-label={t('Phone', 'ទូរស័ព្ទ')}>{row.supplierPhone || '—'}</td>
                {perms.includes('label.print') ? (
                  <td data-label="">
                    <button onClick={async () => {
                      const result = await api.label(row.id)
                      setNotice(result.ok ? `${result.toast || 'Label'} · ${row.barcode || ''}` : result.error)
                      setError(result.ok ? '' : result.error)
                      if (result.ok) load()
                    }}>{t('Print label', 'បោះពុម្ពស្លាក')}</button>
                  </td>
                ) : null}
                {perms.includes('stock.writeoff') ? (
                  <td data-label="">
                    <button onClick={async () => {
                      const result = await api.writeOff({ productId: row.id, qty: '1', reason: 'damage' })
                      setNotice(result.ok ? 'Written off 1' : result.error)
                      if (result.ok) load()
                    }}>{t('Damage 1', 'ខូច 1')}</button>
                  </td>
                ) : null}
                {perms.includes('stock.count') ? (
                  <td data-label="">
                    <button onClick={async () => {
                      const counted = window.prompt(t('Counted quantity', 'ចំនួនរាប់'), row.onHand)
                      if (counted == null) return
                      const result = await api.count(row.id, counted)
                      setNotice(result.ok ? 'Count posted' : result.error)
                      if (result.ok) load()
                    }}>{t('Count', 'រាប់')}</button>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <BarChart
        title={t('On hand by item', 'ស្តុកតាមទំនិញ')}
        points={stock.map((row) => ({
          id: row.id,
          label: lang === 'km' ? row.nameKm : row.nameEn,
          value: Number(row.onHand),
          color: Number(row.onHand) <= 0 ? '#9d3b32' : Number(row.onHand) <= Number(row.reorderPoint) ? '#c9842a' : '#1c6b45'
        }))}
        empty={t('No stock', 'គ្មានស្តុក')}
        hoverHint={t('On hand', 'នៅសល់')}
      />
      <h2>{t('Stock history', 'ប្រវត្តិស្តុក')}</h2>
      <div className="table-scroll">
        <table className="table">
          <thead>
            <tr>
              <th>{t('When', 'ពេល')}</th>
              <th>{t('Barcode', 'បាកូដ')}</th>
              <th>{t('Item', 'ទំនិញ')}</th>
              <th>{t('Change', 'ការផ្លាស់ប្តូរ')}</th>
              <th>{t('Qty', 'ចំនួន')}</th>
              <th>{t('By', 'ដោយ')}</th>
            </tr>
          </thead>
          <tbody>
            {changes.map((row) => (
              <tr key={row.id}>
                <td data-label={t('When', 'ពេល')}>{when(row.at)}</td>
                <td data-label={t('Barcode', 'បាកូដ')}>{row.barcode || row.sku}</td>
                <td data-label={t('Item', 'ទំនិញ')}>{lang === 'km' ? row.nameKm : row.nameEn}</td>
                <td data-label={t('Change', 'ការផ្លាស់ប្តូរ')}>{kindLabel(row.kind, lang)}</td>
                <td data-label={t('Qty', 'ចំនួន')}>{row.qty}</td>
                <td data-label={t('By', 'ដោយ')}>{row.by || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      </>}
    </section>
  )
}
