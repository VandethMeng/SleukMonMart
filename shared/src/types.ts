export type RoleId = 'cashier' | 'inventory' | 'manager' | 'admin'
export type Currency = 'USD' | 'KHR'
export type CdpState = 'idle' | 'cart' | 'cash' | 'card' | 'khqr' | 'thanks'
export type EdcSim = 'approve' | 'decline' | 'timeout' | 'inquiry_found' | 'inquiry_absent'

export interface LineView {
  id: string
  productId: string
  sku: string
  nameEn: string
  nameKm: string
  qty: string
  unitPrice: string
  extendedUsd: string
  ageVerified: boolean
}

export interface OrderView {
  id: string
  ticketNo: number
  status: string
  lines: LineView[]
  subtotalUsd: string
  taxUsd: string
  discountUsd: string
  grandUsd: string
  dueUsd: string
  dueKhrExact: string
  dueKhrCash: string
  promoNoteEn: string | null
  promoNoteKm: string | null
}

export interface HardwareStatus {
  printer: 'ready' | 'paper' | 'offline'
  scanner: 'hid' | 'serial' | 'down'
  drawer: 'ready' | 'open-failed'
  edc: 'sim' | 'configured' | 'unknown'
  daemon: 'in-process' | 'tcp'
  sim: EdcSim
}

export interface Snapshot {
  seq: number
  now: string
  training: boolean
  storeNameEn: string
  storeNameKm: string
  fxRate: string
  user: null | { id: string; name: string; role: RoleId; perms: string[] }
  shift: null | {
    id: string
    openedAt: string
    cashierName: string
    openingFloatUsd: string
    openingFloatKhr: string
  }
  order: OrderView | null
  parked: { id: string; label: string; grandUsd: string; lines: number }[]
  syncPending: number
  hardware: HardwareStatus
  lowStock: { sku: string; nameEn: string; qty: string }[]
  recovery: null | { paymentId: string; amountUsd: string; status: string }
}

export interface CdpSnapshot {
  seq: number
  terminalId: string
  state: CdpState
  orderId: string | null
  grandUsd: string | null
  grandKhrExact: string | null
  dueKhrCash: string | null
  subtotalUsd: string | null
  discountUsd: string | null
  lines: { nameEn: string; nameKm: string; qty: string; lineUsd: string }[]
  promoNote: { en: string; km: string } | null
  cash?: {
    tendered: string
    tenderCurrency: Currency
    change: string
    changeCurrency: Currency
    dueKhrCash: string
  }
  card?: { amountUsd: string; phase: 'present_card' | 'processing' | 'approved' | 'declined' | 'verify'; message: string }
  khqr?: { svg: string; expiresAt: string; amount: string; currency: Currency }
  thanks?: { change: string; changeCurrency: Currency; dwellMs: number }
  promo: { en: string; km: string }
}

export interface ProductView {
  id: string
  sku: string
  nameEn: string
  nameKm: string
  category: string
  unitPrice: string
  priceCurrency: Currency
  barcode: string
  minAge: number | null
  onHand: string
}

export interface ReceiptDoc {
  storeEn: string
  storeKm: string
  ticketNo: number
  cashier: string
  at: string
  lines: { nameEn: string; nameKm: string; qty: string; total: string }[]
  subtotal: string
  discount: string
  tax: string
  grand: string
  khrCash: string
  payments: { label: string; amount: string }[]
  changeLabel: string
  change: string
  reprint: boolean
}

export interface ActionOk<T = undefined> {
  ok: true
  snapshot: Snapshot
  toast?: string
  code?: string
  data?: T
}

export interface ActionErr {
  ok: false
  error: string
  code?: string
  snapshot?: Snapshot
  product?: { id: string; nameEn: string; nameKm: string; minAge: number }
  matches?: ProductView[]
}

export type ActionResult<T = undefined> = ActionOk<T> | ActionErr

export interface XReport {
  ticketCount: number
  grossUsd: string
  taxUsd: string
  discountUsd: string
  roundingKhr: string
  byMethod: { method: string; direction: string; currency: string; appliedUsd: string; tendered: string; varianceKhr: string }[]
  byCategory: { category: string; totalUsd: string }[]
  byHour: { hour: string; totalUsd: string }[]
  expectedUsd: string
  expectedKhr: string
  openingFloatUsd: string
  openingFloatKhr: string
}

export interface RecentOrder {
  id: string
  ticketNo: number
  grandUsd: string
  completedAt: string
  cashier: string
  methods: string
}

export interface AdminStockRow {
  id: string
  sku: string
  nameEn: string
  nameKm: string
  category: string
  priceUsd: string
  onHand: string
  reorderPoint: string
  nextExpiry: string | null
  low: boolean
}

export interface AdminSaleRow {
  id: string
  ticketNo: number
  kind: 'sale' | 'refund'
  completedAt: string
  cashier: string
  methods: string
  subtotalUsd: string
  discountUsd: string
  taxUsd: string
  grandUsd: string
}

export interface AdminSalesReport {
  saleCount: number
  refundCount: number
  grossUsd: string
  discountUsd: string
  refundUsd: string
  netUsd: string
  rows: AdminSaleRow[]
}

export interface AdminImportRow {
  id: string
  receivedAt: string
  batchCode: string
  sku: string
  nameEn: string
  nameKm: string
  qty: string
  unitCostUsd: string
  costUsd: string
  expiry: string | null
  receivedBy: string
}

export interface AdminImportReport {
  receiptCount: number
  qty: string
  costUsd: string
  rows: AdminImportRow[]
}
