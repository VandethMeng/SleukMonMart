import type { ActionResult, AdminImportReport, AdminSalesReport, AdminShiftReport, AdminStockRow, CdpSnapshot, PendingPriceRow, ProductView, PromotionRow, RecentOrder, RoleDashboardData, Snapshot, StaffAdminData, StockChangeRow, SupplierRow, XReport } from '@sleuk/shared/types.ts'

const TOKEN_KEY = 'sleuk.token'

export function getToken(): string | null {
  return sessionStorage.getItem(TOKEN_KEY)
}

export function setToken(token: string | null): void {
  if (token) sessionStorage.setItem(TOKEN_KEY, token)
  else sessionStorage.removeItem(TOKEN_KEY)
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers)
  headers.set('Content-Type', 'application/json')
  const token = getToken()
  if (token) headers.set('Authorization', `Bearer ${token}`)
  const res = await fetch(path, { ...init, headers })
  return (await res.json()) as T
}

export interface TenderCatalog {
  id: string
  labelEn: string
  labelKm: string
  permission: string
  fields: { name: string; type: string; labelEn: string; labelKm: string; options?: string[] }[]
}

export interface ExtensionCatalog {
  tenders: TenderCatalog[]
  promotions: string[]
  uiSlots: { id: string; slot: string; labelEn: string; labelKm: string }[]
}

export const api = {
  extensions: () => request<ExtensionCatalog>('/api/extensions'),
  cdp: async () => {
    const res = await fetch('/api/cdp')
    return (await res.json()) as CdpSnapshot
  },
  login: (username: string, pin: string) => request<ActionResult & { token?: string }>('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, pin }) }),
  logout: () => request<ActionResult>('/api/auth/logout', { method: 'POST', body: '{}' }),
  snapshot: () => request<{ ok: true; snapshot: Snapshot }>('/api/snapshot'),
  products: () => request<{ ok: true; products: ProductView[] }>('/api/products'),
  openShift: (usd: string, khr: string) => request<ActionResult>('/api/shift/open', { method: 'POST', body: JSON.stringify({ usd, khr }) }),
  closeShift: (usd: string, khr: string) =>
    request<ActionResult<{ expectedUsd: string; expectedKhr: string; varianceUsd: string; varianceKhr: string }>>('/api/shift/close', {
      method: 'POST',
      body: JSON.stringify({ usd, khr })
    }),
  scan: (code: string, qty: string) => request<ActionResult>('/api/sale/scan', { method: 'POST', body: JSON.stringify({ code, qty }) }),
  add: (productId: string, qty: string) => request<ActionResult>('/api/sale/add', { method: 'POST', body: JSON.stringify({ productId, qty }) }),
  age: (productId: string, qty: string) => request<ActionResult>('/api/sale/age', { method: 'POST', body: JSON.stringify({ productId, qty }) }),
  qty: (lineId: string, qty: string) => request<ActionResult>('/api/sale/qty', { method: 'POST', body: JSON.stringify({ lineId, qty }) }),
  park: (label: string) => request<ActionResult>('/api/sale/park', { method: 'POST', body: JSON.stringify({ label }) }),
  recall: (orderId: string) => request<ActionResult>('/api/sale/recall', { method: 'POST', body: JSON.stringify({ orderId }) }),
  voidSale: () => request<ActionResult>('/api/sale/void', { method: 'POST', body: '{}' }),
  quote: (amount: string, currency: 'USD' | 'KHR') =>
    request<ActionResult<{ change: string; changeCurrency: string; dueKhrCash: string; completes: boolean; roundingVarianceKhr: string }>>(
      '/api/cash/quote',
      { method: 'POST', body: JSON.stringify({ amount, currency }) }
    ),
  tender: (id: string, body: Record<string, string>) =>
    request<ActionResult>(`/api/tenders/${id}`, { method: 'POST', body: JSON.stringify({ ...body, idempotencyKey: crypto.randomUUID() }) }),
  abaConfirm: () => request<ActionResult>('/api/aba/confirm', { method: 'POST', body: '{}' }),
  abaCancel: () => request<ActionResult>('/api/aba/cancel', { method: 'POST', body: '{}' }),
  inquiry: (paymentId: string) => request<ActionResult>('/api/card/inquiry', { method: 'POST', body: JSON.stringify({ paymentId }) }),
  resolve: (body: { paymentId: string; rrn: string; auth: string; brand: string }) =>
    request<ActionResult>('/api/card/resolve', { method: 'POST', body: JSON.stringify(body) }),
  report: () => request<ActionResult<XReport>>('/api/report/x'),
  dashboard: () => request<ActionResult<RoleDashboardData>>('/api/dashboard'),
  adminStock: () => request<ActionResult<AdminStockRow[]>>('/api/admin/stock'),
  adminSales: () => request<ActionResult<AdminSalesReport>>('/api/admin/sales'),
  adminImports: () => request<ActionResult<AdminImportReport>>('/api/admin/imports'),
  adminShifts: () => request<ActionResult<AdminShiftReport>>('/api/admin/shifts'),
  adminStaff: () => request<ActionResult<StaffAdminData>>('/api/admin/staff'),
  saveUser: (body: { id?: string; username: string; name: string; pin?: string; role: string; shiftNo?: string; active?: boolean }) =>
    request<ActionResult>('/api/admin/users', { method: 'POST', body: JSON.stringify(body) }),
  saveRole: (body: { id?: string; name: string; perms: string[] }) =>
    request<ActionResult>('/api/admin/roles', { method: 'POST', body: JSON.stringify(body) }),
  printReceipt: (orderId: string) => request<ActionResult>('/api/receipt/print', { method: 'POST', body: JSON.stringify({ orderId }) }),
  uploadPhoto: (productId: string, mime: string, dataBase64: string) =>
    request<ActionResult>('/api/stock/photo', { method: 'POST', body: JSON.stringify({ productId, mime, dataBase64 }) }),
  photoBlob: async (productId: string) => {
    const headers = new Headers()
    const token = getToken()
    if (token) headers.set('Authorization', `Bearer ${token}`)
    const res = await fetch(`/api/stock/photo/${productId}`, { headers })
    if (!res.ok) return null
    return URL.createObjectURL(await res.blob())
  },
  exportFile: async (kind: 'products' | 'outofstock' | 'purchase', format: 'csv' | 'xls') => {
    const headers = new Headers()
    const token = getToken()
    if (token) headers.set('Authorization', `Bearer ${token}`)
    const res = await fetch(`/api/admin/export?kind=${kind}&format=${format}`, { headers })
    if (!res.ok) {
      const body = (await res.json().catch(() => ({ error: 'Export failed' }))) as { error?: string }
      return { ok: false as const, error: body.error || 'Export failed' }
    }
    const blob = await res.blob()
    const slug = kind === 'outofstock' ? 'out-of-stock' : kind === 'purchase' ? 'purchase-list' : 'products'
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `sleuk-${slug}.${format === 'xls' ? 'xlsx' : format}`
    link.click()
    URL.revokeObjectURL(url)
    return { ok: true as const }
  },
  recent: () => request<{ ok: true; orders: RecentOrder[] }>('/api/orders/recent'),
  refund: (id: string) => request<ActionResult>(`/api/orders/${id}/refund`, { method: 'POST', body: '{}' }),
  stock: () => request<{ ok: boolean; rows?: Record<string, string | number | null>[]; error?: string }>('/api/stock'),
  lookupStock: (code: string) =>
    request<ActionResult<{ found: boolean; code: string; product: null | { id: string; sku: string; nameEn: string; nameKm: string; price: string; supplierId: string; barcode: string; onHand: string } }>>(
      `/api/stock/lookup?code=${encodeURIComponent(code)}`
    ),
  stockChanges: () => request<ActionResult<StockChangeRow[]>>('/api/stock/changes'),
  suppliers: () => request<ActionResult<SupplierRow[]>>('/api/stock/suppliers'),
  saveSupplier: (body: Record<string, string>) => request<ActionResult>('/api/stock/suppliers', { method: 'POST', body: JSON.stringify(body) }),
  receive: (body: Record<string, string>) => request<ActionResult>('/api/stock/receive', { method: 'POST', body: JSON.stringify(body) }),
  receiveTemplate: async () => {
    const headers = new Headers()
    const token = getToken()
    if (token) headers.set('Authorization', `Bearer ${token}`)
    const res = await fetch('/api/stock/receive-template', { headers })
    if (!res.ok) {
      const body = (await res.json().catch(() => ({ error: 'Template failed' }))) as { error?: string }
      return { ok: false as const, error: body.error || 'Template failed' }
    }
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'sleuk-stock-import.xlsx'
    link.click()
    URL.revokeObjectURL(url)
    return { ok: true as const }
  },
  importStock: (filename: string, dataBase64: string) =>
    request<ActionResult<{ imported: number; errors: string[] }>>('/api/stock/receive-import', { method: 'POST', body: JSON.stringify({ filename, dataBase64 }) }),
  addProduct: (body: Record<string, string>) => request<ActionResult<{ id: string; barcode: string }>>('/api/stock/product', { method: 'POST', body: JSON.stringify(body) }),
  writeOff: (body: Record<string, string>) => request<ActionResult>('/api/stock/writeoff', { method: 'POST', body: JSON.stringify(body) }),
  setDiscount: (productId: string, kind: string, value: string) => request<ActionResult>('/api/stock/discount', { method: 'POST', body: JSON.stringify({ productId, kind, value }) }),
  pendingPrices: () => request<ActionResult<PendingPriceRow[]>>('/api/stock/pending-prices'),
  setSellingPrice: (productId: string, price: string) => request<ActionResult>('/api/stock/price', { method: 'POST', body: JSON.stringify({ productId, price }) }),
  promotions: () => request<ActionResult<PromotionRow[]>>('/api/promotions'),
  savePromotion: (body: Record<string, string | boolean>) => request<ActionResult>('/api/promotions', { method: 'POST', body: JSON.stringify(body) }),
  setPromotionActive: (id: string, active: boolean) => request<ActionResult>('/api/promotions/active', { method: 'POST', body: JSON.stringify({ id, active }) }),
  count: (productId: string, counted: string) => request<ActionResult>('/api/stock/count', { method: 'POST', body: JSON.stringify({ productId, counted }) }),
  label: (productId: string) => request<ActionResult>('/api/labels', { method: 'POST', body: JSON.stringify({ productId, copies: 1 }) }),
  sim: (sim: string) => request<ActionResult>('/api/edc/sim', { method: 'POST', body: JSON.stringify({ sim }) })
}
