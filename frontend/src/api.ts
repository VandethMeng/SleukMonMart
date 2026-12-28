import type { ActionResult, AdminImportReport, AdminSalesReport, AdminStockRow, CdpSnapshot, ProductView, RecentOrder, Snapshot, XReport } from '@sleuk/shared/types.ts'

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
  cdp: () => request<CdpSnapshot>('/api/cdp'),
  login: (pin: string) => request<ActionResult & { token?: string }>('/api/auth/login', { method: 'POST', body: JSON.stringify({ pin }) }),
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
  cancelQr: () => request<ActionResult>('/api/khqr/cancel', { method: 'POST', body: '{}' }),
  assertQr: () => request<ActionResult>('/api/khqr/assert', { method: 'POST', body: '{}' }),
  inquiry: (paymentId: string) => request<ActionResult>('/api/card/inquiry', { method: 'POST', body: JSON.stringify({ paymentId }) }),
  resolve: (body: { paymentId: string; rrn: string; auth: string; brand: string }) =>
    request<ActionResult>('/api/card/resolve', { method: 'POST', body: JSON.stringify(body) }),
  report: () => request<ActionResult<XReport>>('/api/report/x'),
  adminStock: () => request<ActionResult<AdminStockRow[]>>('/api/admin/stock'),
  adminSales: () => request<ActionResult<AdminSalesReport>>('/api/admin/sales'),
  adminImports: () => request<ActionResult<AdminImportReport>>('/api/admin/imports'),
  recent: () => request<{ ok: true; orders: RecentOrder[] }>('/api/orders/recent'),
  refund: (id: string) => request<ActionResult>(`/api/orders/${id}/refund`, { method: 'POST', body: '{}' }),
  stock: () => request<{ ok: boolean; rows?: Record<string, string | number | null>[]; error?: string }>('/api/stock'),
  receive: (body: Record<string, string>) => request<ActionResult>('/api/stock/receive', { method: 'POST', body: JSON.stringify(body) }),
  addProduct: (body: Record<string, string>) => request<ActionResult>('/api/stock/product', { method: 'POST', body: JSON.stringify(body) }),
  writeOff: (body: Record<string, string>) => request<ActionResult>('/api/stock/writeoff', { method: 'POST', body: JSON.stringify(body) }),
  count: (productId: string, counted: string) => request<ActionResult>('/api/stock/count', { method: 'POST', body: JSON.stringify({ productId, counted }) }),
  label: (productId: string) => request<ActionResult>('/api/labels', { method: 'POST', body: JSON.stringify({ productId, copies: 1 }) }),
  sim: (sim: string) => request<ActionResult>('/api/edc/sim', { method: 'POST', body: JSON.stringify({ sim }) })
}
