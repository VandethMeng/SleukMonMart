export type RoleId = string
export type Currency = 'USD' | 'KHR'
export type CdpState = 'idle' | 'cart' | 'cash' | 'card' | 'khqr' | 'aba' | 'thanks'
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
  user: null | { id: string; username: string; name: string; role: RoleId; perms: string[]; shiftNo: number | null }
  shift: null | {
    id: string
    openedAt: string
    cashierId: string
    cashierName: string
    shiftNo: number | null
    openingFloatUsd: string
    openingFloatKhr: string
    mustClose: boolean
  }
  blockedShift: null | { cashierName: string; shiftNo: number | null }
  order: OrderView | null
  parked: { id: string; label: string; grandUsd: string; lines: number; namesEn: string; namesKm: string }[]
  syncPending: number
  hardware: HardwareStatus
  lowStock: { sku: string; nameEn: string; qty: string }[]
  recovery: null | { paymentId: string; amountUsd: string; status: string }
  abaWait?: null | { amountUsd: string }
  printAsk?: { orderId: string; ticketNo: number } | null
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
  aba?: { amount: string }
  thanks?: { change: string; changeCurrency: Currency; dwellMs: number }
  promo: { en: string; km: string }
  promos: { en: string; km: string }[]
}

export interface ProductView {
  id: string
  sku: string
  nameEn: string
  nameKm: string
  category: string
  unitPrice: string
  discountKind: 'none' | 'percent' | 'amount'
  discountValue: string
  salePrice: string
  priceCurrency: Currency
  barcode: string
  minAge: number | null
  onHand: string
  hasPhoto: boolean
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
  promoKm: string
  promoEn: string
  payments: { label: string; labelKm: string; labelEn: string; amount: string }[]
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
  printAsk?: { orderId: string; ticketNo: number }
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
  barcode: string
  nameEn: string
  nameKm: string
  category: string
  priceUsd: string
  onHand: string
  reorderPoint: string
  nextExpiry: string | null
  low: boolean
  out: boolean
  supplierName: string
  supplierPhone: string
}

export interface PromotionRow {
  id: string
  nameEn: string
  nameKm: string
  sku: string
  buyQty: string
  saveUsd: string
  active: boolean
}

export interface SupplierRow {
  id: string
  name: string
  contactName: string
  phone: string
  email: string
  address: string
  notes: string
}

export interface PendingPriceRow {
  id: string
  barcode: string
  nameEn: string
  nameKm: string
  pendingQty: string
  onHand: string
  costUsd: string
  currentPrice: string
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
  barcode: string
  nameEn: string
  nameKm: string
  qty: string
  unitCostUsd: string
  sellPriceUsd: string
  costUsd: string
  expiry: string | null
  receivedBy: string
  supplierName: string
  supplierPhone: string
}

export interface AdminImportReport {
  receiptCount: number
  qty: string
  costUsd: string
  rows: AdminImportRow[]
}

export interface AdminShiftRow {
  id: string
  cashier: string
  shiftNo: number | null
  status: string
  openedAt: string
  closedAt: string | null
  openingUsd: string
  openingKhr: string
  countedUsd: string | null
  countedKhr: string | null
  expectedUsd: string | null
  expectedKhr: string | null
  varianceUsd: string | null
  varianceKhr: string | null
}

export interface AdminShiftReport {
  openCount: number
  closedCount: number
  rows: AdminShiftRow[]
}

export interface StockChangeRow {
  id: string
  at: string
  sku: string
  barcode: string
  nameEn: string
  nameKm: string
  kind: string
  qty: string
  by: string
}

export interface StaffUserRow {
  id: string
  username: string
  name: string
  role: string
  roleName: string
  shiftNo: number | null
  active: boolean
}

export interface RoleRow {
  id: string
  name: string
  builtin: boolean
  perms: string[]
}

export interface PermOption {
  id: string
  labelEn: string
  labelKm: string
}

export interface StaffAdminData {
  users: StaffUserRow[]
  roles: RoleRow[]
  perms: PermOption[]
}

export interface DashboardItem {
  id: string
  barcode: string
  nameEn: string
  nameKm: string
  onHand: string
  sellable: string
  reorderPoint: string
  priceUsd: string
  status: 'available' | 'low' | 'out' | 'waiting'
}

export interface RoleDashboardData {
  role: string
  items: number
  available: number
  low: number
  out: number
  waitingPrice: number
  availableRows: DashboardItem[]
  lowRows: DashboardItem[]
  outRows: DashboardItem[]
  waitingRows: DashboardItem[]
}
