import { useState } from 'react'

type Lang = 'en' | 'km'

export type StockAlertRow = {
  id: string
  barcode: string
  nameEn: string
  nameKm: string
  qty?: string
  qtyLabelEn?: string
  qtyLabelKm?: string
}

export function StockAlertList({
  lang,
  title,
  rows,
  qtyLabelEn = 'On hand',
  qtyLabelKm = 'នៅសល់'
}: {
  lang: Lang
  title: string
  rows: StockAlertRow[]
  qtyLabelEn?: string
  qtyLabelKm?: string
}) {
  const t = (en: string, km: string) => (lang === 'km' ? km : en)
  const [query, setQuery] = useState('')
  if (!rows.length) return null
  const needle = query.trim().toLowerCase()
  const shown = needle
    ? rows.filter((row) => [row.barcode, row.nameEn, row.nameKm].some((value) => value.toLowerCase().includes(needle)))
    : rows
  const showQty = rows.some((row) => row.qty != null && row.qty !== '')
  return (
    <div className="stock-alert">
      <b>{title} · {rows.length}</b>
      {rows.length > 8 ? (
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('Search item or barcode', 'ស្វែងរកទំនិញ ឬបាកូដ')}
        />
      ) : null}
      <div className="table-scroll stock-alert-scroll">
        <table className="table">
          <thead>
            <tr>
              <th>{t('Item', 'ទំនិញ')}</th>
              <th>{t('Barcode', 'បាកូដ')}</th>
              {showQty ? <th>{t(qtyLabelEn, qtyLabelKm)}</th> : null}
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <tr key={row.id} className="out">
                <td data-label={t('Item', 'ទំនិញ')}>{lang === 'km' ? row.nameKm : row.nameEn}</td>
                <td data-label={t('Barcode', 'បាកូដ')}>{row.barcode || '—'}</td>
                {showQty ? <td className="num" data-label={t(row.qtyLabelEn || qtyLabelEn, row.qtyLabelKm || qtyLabelKm)}>{row.qty ?? '0'}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {shown.length ? null : <p className="hint">{t('No matching items.', 'គ្មានទំនិញត្រូវគ្នា។')}</p>}
    </div>
  )
}

export function WaitingPriceSummary({
  lang,
  count,
  forManager = false,
  onSetPrice
}: {
  lang: Lang
  count: number
  forManager?: boolean
  onSetPrice?: () => void
}) {
  const t = (en: string, km: string) => (lang === 'km' ? km : en)
  if (!count) return null
  return (
    <div className="stock-alert">
      <b>{t('Waiting for manager selling price', 'រង់ចាំអ្នកគ្រប់គ្រងកំណត់តម្លៃលក់')} · {count}</b>
      <p className="hint">
        {forManager
          ? t('Set the selling price before these items can be sold.', 'កំណត់តម្លៃលក់ មុនទំនិញទាំងនេះអាចលក់បាន។')
          : t('Ask the manager to set the selling price before these items can be sold.', 'សូមឱ្យអ្នកគ្រប់គ្រងកំណត់តម្លៃលក់ មុនទំនិញទាំងនេះអាចលក់បាន។')}
      </p>
      {forManager && onSetPrice ? (
        <button type="button" className="stock-alert-action" onClick={onSetPrice}>{t('Set selling price', 'កំណត់តម្លៃលក់')}</button>
      ) : null}
    </div>
  )
}
