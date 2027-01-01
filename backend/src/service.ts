import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import Decimal from 'decimal.js'
import type { Sql } from './sqlite.ts'
import { tx } from './sqlite.ts'
import { BUILTIN_ROLES, PERM_OPTIONS, STORE_ID, TERMINAL_ID, hashPin, normalizeUsername, verifyPin } from './schema.ts'
import { normalizeExpiry, readTable } from './xlsx-read.ts'
import type { Hardware } from './hardware.ts'
import {
  appliedRemaining,
  dec,
  fixed,
  formatKhr,
  formatUsd,
  grandUsd,
  khrCashFromUsd,
  khrExactFromUsd,
  quoteCash,
  roundKhr100,
  taxInclusive,
  tillTotals
} from '@sleuk/shared/money.ts'
import { CUT_PARTIAL, DRAWER_PIN2, ESC_INIT, concatBytes, packMono, receiptBytes } from '@sleuk/shared/escpos.ts'
import type {
  ActionResult,
  CdpSnapshot,
  Currency,
  EdcSim,
  HardwareStatus,
  OrderView,
  ProductView,
  ReceiptDoc,
  RecentOrder,
  RoleId,
  Snapshot,
  XReport,
  AdminStockRow,
  RoleDashboardData,
  DashboardItem,
  AdminSalesReport,
  AdminImportReport,
  AdminShiftReport,
  StockChangeRow,
  SupplierRow,
  PendingPriceRow,
  PromotionRow,
  StaffAdminData,
  StaffUserRow,
  RoleRow
} from '@sleuk/shared/types.ts'
import type { ExportTable } from './export.ts'

type Row = Record<string, any>

interface Session {
  userId: string
  name: string
  role: RoleId
  perms: string[]
  shiftId: string | null
  orderId: string | null
}

interface Hold {
  state: 'cash' | 'card' | 'thanks'
  until: number
  cash?: CdpSnapshot['cash']
  card?: CdpSnapshot['card']
  thanks?: CdpSnapshot['thanks']
}

export class PosService {
  private session: Session | null = null
  private seq = 1
  private cdpSeq = 1
  private lastScan = { code: '', at: 0 }
  private pinFails = 0
  private pinLockedUntil = 0
  private hold: Hold | null = null
  private khqr: { paymentId: string; svg: string; expiresAt: string; amount: string } | null = null
  private abaWait: { amount: string; orderId: string } | null = null
  private card: CdpSnapshot['card'] | null = null
  private pendingPrint: { orderId: string; ticketNo: number } | null = null
  private hwState: HardwareStatus
  rasterize: ((doc: ReceiptDoc) => Promise<{ width: number; height: number; rgbaBase64: string } | null>) | null = null
  photoDir = ''
  promotionPlugins: { id: string; noteEn?: string; noteKm?: string; apply: (lines: { sku: string; qty: string; extendedUsd: string }[]) => { discountUsd: string; noteEn: string; noteKm: string } | null }[] = []

  constructor(
    private db: Sql,
    private hw: Hardware
  ) {
    this.hwState = {
      printer: 'ready',
      scanner: 'hid',
      drawer: 'ready',
      edc: process.env.EDC_HOST ? 'configured' : 'sim',
      daemon: hw.mode,
      sim: hw.getSim()
    }
  }

  tick(): boolean {
    let changed = false
    if (this.abaWait && !this.liveOrder()) {
      this.abaWait = null
      changed = true
    }
    if (this.hold && Date.now() >= this.hold.until) {
      if (this.hold.state !== 'thanks') {
        this.hold = { state: 'thanks', until: Date.now() + 4000, thanks: this.hold.thanks }
      } else this.hold = null
      changed = true
    }
    if (changed) this.seq++
    return changed
  }

  async refreshHardware(): Promise<void> {
    this.hwState = {
      ...this.hwState,
      printer: await this.hw.printerStatus(),
      daemon: this.hw.mode,
      sim: this.hw.getSim(),
      edc: process.env.EDC_HOST ? 'configured' : 'sim'
    }
    this.seq++
  }

  snapshot(): Snapshot {
    this.refreshSessionUser()
    this.syncSessionShift()
    this.finishCoveredSale()
    const printAsk = this.pendingPrint
    this.pendingPrint = null
    const store = this.db.prepare('SELECT * FROM store WHERE id = ?').get(STORE_ID) as Row
    const shift = this.session?.shiftId
      ? (this.db.prepare(
          `SELECT s.*, u.display_name AS cashier_name, u.shift_no AS shift_no FROM shifts s JOIN users u ON u.id = s.cashier_id WHERE s.id = ? AND s.status = 'open'`
        ).get(this.session.shiftId) as Row)
      : null
    const openShift = this.openShiftRow()
    const userRow = this.session
      ? (this.db.prepare('SELECT username, shift_no FROM users WHERE id = ?').get(this.session.userId) as { username: string; shift_no: number | null } | undefined)
      : undefined
    const pending = this.db.prepare('SELECT COUNT(*) AS n FROM sync_outbox WHERE sent_at IS NULL').get() as { n: number }
    return {
      seq: this.seq,
      now: new Date().toISOString(),
      training: store.training === 1,
      storeNameEn: store.name_en,
      storeNameKm: store.name_km,
      fxRate: store.fx_rate,
      user: this.session
        ? { id: this.session.userId, username: userRow?.username || '', name: this.session.name, role: this.session.role, perms: this.session.perms, shiftNo: userRow?.shift_no ?? null }
        : null,
      shift: shift
        ? {
            id: shift.id,
            openedAt: shift.opened_at,
            cashierId: shift.cashier_id,
            cashierName: shift.cashier_name,
            shiftNo: shift.shift_no ?? null,
            openingFloatUsd: shift.opening_float_usd,
            openingFloatKhr: shift.opening_float_khr,
            mustClose: Boolean(this.session && shift.cashier_id === this.session.userId)
          }
        : null,
      blockedShift: openShift && this.session && !this.session.shiftId
        ? { cashierName: openShift.cashier_name, shiftNo: openShift.shift_no ?? null }
        : null,
      order: this.session?.orderId ? this.orderView(this.session.orderId) : null,
      parked: this.parked(),
      syncPending: pending.n,
      hardware: this.hwState,
      lowStock: this.lowStock(),
      recovery: this.recovery(),
      abaWait: this.abaWait ? { amountUsd: this.abaWait.amount } : null,
      printAsk
    }
  }

  cdp(): CdpSnapshot {
    this.finishCoveredSale()
    const store = this.db.prepare('SELECT * FROM store WHERE id = ?').get(STORE_ID) as Row
    const order = this.liveOrder()
    const shown = order ? tillTotals(order.subtotalUsd, order.grandUsd) : null
    const base: CdpSnapshot = {
      seq: ++this.cdpSeq,
      terminalId: TERMINAL_ID,
      state: 'idle',
      orderId: order?.id ?? null,
      grandUsd: shown?.grand ?? null,
      grandKhrExact: order ? khrExactFromUsd(order.grandUsd, store.fx_rate) : null,
      dueKhrCash: order ? khrCashFromUsd(order.grandUsd, store.fx_rate) : null,
      subtotalUsd: shown?.subtotal ?? null,
      discountUsd: shown && Number(shown.discount) > 0 ? shown.discount : null,
      lines: (order?.lines ?? []).map((l) => ({
        nameEn: l.nameEn,
        nameKm: l.nameKm,
        qty: l.qty,
        lineUsd: this.lineNetUsd(l.id, l.extendedUsd)
      })),
      promoNote:
        order && Number(order.discountUsd) > 0 && order.promoNoteEn
          ? { en: order.promoNoteEn, km: order.promoNoteKm || order.promoNoteEn }
          : null,
      promo: { en: 'Welcome', km: 'សូមស្វាគមន៍' },
      promos: this.runningPromos()
    }
    if (this.hold?.state === 'thanks') return { ...base, state: 'thanks', thanks: this.hold.thanks }
    if (this.hold?.state === 'cash') return { ...base, state: 'cash', cash: this.hold.cash }
    if (this.hold?.state === 'card') return { ...base, state: 'card', card: this.hold.card }
    if (this.abaWait) {
      return {
        ...base,
        state: 'aba',
        aba: { amount: this.abaWait.amount }
      }
    }
    if (this.card) return { ...base, state: 'card', card: this.card }
    if (order && order.lines.length) return { ...base, state: 'cart' }
    return base
  }

  login(username: string, pin: string): ActionResult {
    this.refreshSessionUser()
    if (Date.now() < this.pinLockedUntil) return { ok: false, error: 'Till locked for 60 seconds', code: 'PIN' }
    const loginName = normalizeUsername(username)
    const user = loginName
      ? (this.db.prepare('SELECT * FROM users WHERE active = 1 AND username = ?').get(loginName) as Row | undefined)
      : undefined
    if (user && verifyPin(pin, user.pin_hash)) {
      this.db.prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?').run(user.id)
      const perms = (
        this.db.prepare(
          `SELECT rp.perm FROM user_store_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id WHERE ur.user_id = ?`
        ).all(user.id) as { perm: string }[]
      ).map((p) => p.perm)
      this.session = { userId: user.id, name: user.display_name, role: user.role_id, perms, shiftId: null, orderId: null }
      this.syncSessionShift()
      if (this.session.shiftId) {
        const open = this.db
          .prepare(`SELECT id FROM orders WHERE shift_id = ? AND status IN ('open','tendering') ORDER BY created_at DESC LIMIT 1`)
          .get(this.session.shiftId) as { id: string } | undefined
        this.session.orderId = open?.id ?? null
      }
      this.pinFails = 0
      this.audit('login', 'user', user.id, { name: user.display_name, username: user.username })
      this.bump()
      return { ok: true, snapshot: this.snapshot(), toast: `Welcome ${user.username}` }
    }
    this.pinFails += 1
    if (this.pinFails >= 5) this.pinLockedUntil = Date.now() + 60_000
    return { ok: false, error: 'Wrong username or PIN', code: 'PIN' }
  }

  exportSession(): { userId: string; name: string; role: RoleId; perms: string[]; shiftId: string | null; orderId: string | null } | null {
    return this.session ? { ...this.session, perms: [...this.session.perms] } : null
  }

  importSession(session: { userId: string; name: string; role: RoleId; perms: string[]; shiftId: string | null; orderId: string | null } | null): void {
    this.session = session ? { ...session, perms: [...session.perms] } : null
  }

  logout(): ActionResult {
    this.syncSessionShift()
    const open = this.openShiftRow()
    if (this.session && open && open.cashier_id === this.session.userId) {
      return { ok: false, error: 'Close your shift first', snapshot: this.snapshot() }
    }
    this.session = null
    this.khqr = null
    this.abaWait = null
    this.card = null
    this.bump()
    return { ok: true, snapshot: this.snapshot() }
  }

  openShift(usd: string, khr: string): ActionResult {
    const s = this.need('shift.open')
    if (!s.ok) return s
    this.syncSessionShift()
    if (this.session!.shiftId) return { ok: false, error: 'Shift already open', snapshot: this.snapshot() }
    const already = this.openShiftRow()
    if (already) {
      return { ok: false, error: `${already.cashier_name} must close the shift first`, snapshot: this.snapshot() }
    }
    const id = randomUUID()
    const fx = (this.db.prepare('SELECT fx_rate FROM store WHERE id = ?').get(STORE_ID) as Row).fx_rate
    this.db
      .prepare(
        `INSERT INTO shifts (id, terminal_id, cashier_id, status, opened_at, opening_float_usd, opening_float_khr, fx_rate)
         VALUES (?, ?, ?, 'open', ?, ?, ?, ?)`
      )
      .run(id, TERMINAL_ID, this.session!.userId, new Date().toISOString(), fixed(dec(usd || '0'), 4), fixed(dec(khr || '0'), 0), fx)
    this.session!.shiftId = id
    this.audit('shift.open', 'shift', id, { usd, khr })
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: 'Shift open' }
  }

  closeShift(countedUsd: string, countedKhr: string): ActionResult<{ expectedUsd: string; expectedKhr: string; varianceUsd: string; varianceKhr: string }> {
    const gate = this.need('shift.close')
    if (!gate.ok) return gate
    const shift = this.session?.shiftId
    if (!shift) return { ok: false, error: 'No open shift' }
    const owner = this.db.prepare('SELECT cashier_id FROM shifts WHERE id = ?').get(shift) as { cashier_id: string } | undefined
    if (owner && owner.cashier_id !== this.session!.userId && !this.canCoverShift()) {
      return { ok: false, error: 'Only the shift user can close this balance', snapshot: this.snapshot() }
    }
    this.finishCoveredSale()
    const openSale = this.db
      .prepare(`SELECT COUNT(*) AS n FROM orders WHERE shift_id = ? AND status IN ('open','tendering')`)
      .get(shift) as { n: number }
    if (openSale.n > 0) return { ok: false, error: 'Park or finish the open sale first', snapshot: this.snapshot() }
    const parked = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM orders o JOIN shifts s ON s.id = o.shift_id
         WHERE s.terminal_id = ? AND o.status = 'parked'`
      )
      .get(TERMINAL_ID) as { n: number }
    if (parked.n > 0) return { ok: false, error: 'Recall or finish parked sales first', snapshot: this.snapshot() }
    const unknown = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM payments p JOIN orders o ON o.id = p.order_id
         WHERE o.shift_id = ? AND p.status = 'unknown'`
      )
      .get(shift) as { n: number }
    if (unknown.n > 0) return { ok: false, error: 'Resolve the unknown card payment before closing', snapshot: this.snapshot() }
    const expected = this.expectedCash(shift)
    const varianceUsd = fixed(dec(countedUsd).minus(expected.usd), 4)
    const varianceKhr = fixed(dec(countedKhr).minus(expected.khr), 4)
    const at = new Date().toISOString()
    this.db
      .prepare(
        `UPDATE shifts SET status = 'closed', closed_at = ?, counted_usd = ?, counted_khr = ?, expected_usd = ?, expected_khr = ?,
         variance_usd = ?, variance_khr = ?, close_revealed_at = ? WHERE id = ?`
      )
      .run(at, fixed(dec(countedUsd), 4), fixed(dec(countedKhr), 0), expected.usd, expected.khr, varianceUsd, varianceKhr, at, shift)
    this.audit('shift.close', 'shift', shift, { varianceUsd, varianceKhr })
    this.session!.shiftId = null
    this.session!.orderId = null
    this.bump()
    const reveal = this.session!.perms.includes('shift.view_variance')
    return {
      ok: true,
      snapshot: this.snapshot(),
      toast: reveal ? `Variance ${formatUsd(varianceUsd)} / ${formatKhr(varianceKhr)}` : 'Shift closed',
      data: reveal ? { expectedUsd: expected.usd, expectedKhr: expected.khr, varianceUsd, varianceKhr } : undefined
    }
  }

  listProducts(): ProductView[] {
    if (!this.session?.perms.includes('sale.create') && !this.session?.perms.includes('stock.read')) return []
    return (this.db.prepare(
      `SELECT p.*, b.barcode,
        (SELECT COALESCE(SUM(CAST(qty AS REAL)), 0) FROM stock_movements m WHERE m.product_id = p.id) AS on_hand
       FROM products p JOIN product_barcodes b ON b.product_id = p.id
       WHERE p.active = 1 ORDER BY p.category, p.name_en`
    ).all() as Row[]).map((row) => productRow({ ...row, on_hand: this.sellableOnHand(row.id).toString() }))
  }

  scan(code: string, qtyRaw = '1'): ActionResult {
    const gate = this.need('sale.create')
    if (!gate.ok) return gate
    const q = code.trim()
    if (!q) return { ok: false, error: 'Empty code' }
    const exact = this.db
      .prepare(
        `SELECT p.id FROM products p LEFT JOIN product_barcodes b ON b.product_id = p.id
         WHERE b.barcode = ? OR p.sku = ?`
      )
      .get(q, q) as { id: string } | undefined
    if (exact) {
      const nowMs = Date.now()
      if (this.lastScan.code === q && nowMs - this.lastScan.at < 250) {
        return { ok: false, error: 'Duplicate scan ignored', code: 'DEBOUNCE', snapshot: this.snapshot() }
      }
      this.lastScan = { code: q, at: nowMs }
      return this.addProduct(exact.id, qtyRaw, false)
    }
    const like = `%${q.replace(/[%_]/g, '')}%`
    const matches = (this.db
      .prepare(
        `SELECT p.*, b.barcode,
          (SELECT COALESCE(SUM(CAST(qty AS REAL)), 0) FROM stock_movements m WHERE m.product_id = p.id) AS on_hand
         FROM products p JOIN product_barcodes b ON b.product_id = p.id
         WHERE p.name_en LIKE ? OR p.name_km LIKE ? OR p.sku LIKE ? OR b.barcode LIKE ? LIMIT 8`
      )
      .all(like, like, like, like) as Row[]).map(productRow)
    if (matches.length === 1) return this.addProduct(matches[0].id, qtyRaw, false)
    return { ok: false, error: matches.length ? 'Choose an item' : 'Item not found', code: 'MATCHES', matches, snapshot: this.snapshot() }
  }

  addProduct(productId: string, qtyRaw = '1', ageOk = false): ActionResult {
    const gate = this.needSale()
    if (!gate.ok) return gate
    const product = this.db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(productId) as Row | undefined
    if (!product) return { ok: false, error: 'Item not found' }
    const qty = dec(qtyRaw || '1')
    if (qty.lte(0)) return { ok: false, error: 'Quantity must be positive' }
    if (dec(product.list_price).lte(0)) {
      return { ok: false, error: `Manager must set selling price: ${product.name_en}`, snapshot: this.snapshot() }
    }
    if (product.min_age && !ageOk) {
      return {
        ok: false,
        error: `ID check, ${product.min_age}+`,
        code: 'AGE',
        product: { id: product.id, nameEn: product.name_en, nameKm: product.name_km, minAge: product.min_age },
        snapshot: this.snapshot()
      }
    }
    this.abaWait = null
    const order = this.ensureOrder()
    const existing = this.db
      .prepare(`SELECT * FROM order_lines WHERE order_id = ? AND product_id = ?`)
      .get(order.id, product.id) as Row | undefined
    const nextQty = existing ? dec(existing.qty).plus(qty) : qty
    const stockGate = this.assertCanSell(product.id, product.name_en, nextQty, order.id)
    if (!stockGate.ok) return stockGate
    if (existing) {
      this.writeLine(existing.id, product, nextQty, existing.age_verified === 1 || ageOk)
    } else {
      const lineNo = (this.db.prepare('SELECT COALESCE(MAX(line_no), 0) AS n FROM order_lines WHERE order_id = ?').get(order.id) as { n: number }).n + 1
      const lineId = randomUUID()
      this.db
        .prepare(
          `INSERT INTO order_lines (id, order_id, line_no, product_id, sku, name_en, name_km, qty, unit_price, extended_usd, tax_usd, age_verified)
           VALUES (?, ?, ?, ?, ?, ?, ?, '0', ?, '0', '0', ?)`
        )
        .run(lineId, order.id, lineNo, product.id, product.sku, product.name_en, product.name_km, product.list_price, ageOk ? 1 : 0)
      this.writeLine(lineId, product, qty, ageOk)
    }
    this.recompute(order.id)
    this.hold = null
    this.bump()
    return { ok: true, snapshot: this.snapshot() }
  }

  confirmAge(productId: string, qtyRaw: string): ActionResult {
    return this.addProduct(productId, qtyRaw, true)
  }

  setQty(lineId: string, qtyRaw: string): ActionResult {
    const gate = this.needSale()
    if (!gate.ok) return gate
    const line = this.db.prepare('SELECT * FROM order_lines WHERE id = ?').get(lineId) as Row | undefined
    if (!line || line.order_id !== this.session?.orderId) return { ok: false, error: 'Line not on this sale' }
    this.abaWait = null
    const qty = dec(qtyRaw)
    if (qty.lte(0)) {
      this.db.prepare('DELETE FROM order_lines WHERE id = ?').run(lineId)
    } else {
      const product = this.db.prepare('SELECT * FROM products WHERE id = ?').get(line.product_id) as Row
      const stockGate = this.assertCanSell(line.product_id, product.name_en, qty, line.order_id)
      if (!stockGate.ok) return stockGate
      this.writeLine(lineId, product, qty, line.age_verified === 1)
    }
    this.recompute(line.order_id)
    this.bump()
    return { ok: true, snapshot: this.snapshot() }
  }

  park(label: string): ActionResult {
    this.syncSessionShift()
    const gate = this.need('cart.park')
    if (!gate.ok) return gate
    const orderId = this.session?.orderId
    if (!orderId) return { ok: false, error: 'Nothing to park' }
    const lines = this.db.prepare('SELECT COUNT(*) AS n FROM order_lines WHERE order_id = ?').get(orderId) as { n: number }
    if (!lines.n) return { ok: false, error: 'Nothing to park' }
    const paid = this.approvedApplied(orderId)
    if (dec(paid).gt(0)) return { ok: false, error: 'Tender already started', snapshot: this.snapshot() }
    this.db.prepare(`UPDATE orders SET status = 'parked', park_label = ? WHERE id = ?`).run(label.trim() || 'Held', orderId)
    this.session!.orderId = null
    this.abaWait = null
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: 'Sale parked' }
  }

  recall(orderId: string): ActionResult {
    this.syncSessionShift()
    const gate = this.needSale()
    if (!gate.ok) return gate
    if (this.session?.orderId) {
      const lines = this.db.prepare('SELECT COUNT(*) AS n FROM order_lines WHERE order_id = ?').get(this.session.orderId) as { n: number }
      if (lines.n > 0) return { ok: false, error: 'Park the current sale first', snapshot: this.snapshot() }
      this.db.prepare(`UPDATE orders SET status = 'voided' WHERE id = ?`).run(this.session.orderId)
    }
    const order = this.db.prepare(`SELECT * FROM orders WHERE id = ? AND status = 'parked'`).get(orderId) as Row | undefined
    if (!order) return { ok: false, error: 'Parked sale not found' }
    this.db.prepare(`UPDATE orders SET status = 'open', shift_id = ? WHERE id = ?`).run(this.session!.shiftId, orderId)
    this.session!.orderId = orderId
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: 'Sale recalled' }
  }

  voidOrder(): ActionResult {
    const gate = this.needSale()
    if (!gate.ok) return gate
    const orderId = this.session?.orderId
    if (!orderId) return { ok: false, error: 'No sale' }
    if (dec(this.approvedApplied(orderId)).gt(0)) {
      this.db.prepare('DELETE FROM order_lines WHERE order_id = ?').run(orderId)
      this.recompute(orderId)
      this.abaWait = null
      if (this.finishCoveredSale(orderId)) {
        const ticket = this.db.prepare('SELECT ticket_no FROM orders WHERE id = ?').get(orderId) as { ticket_no: number }
        return { ok: true, snapshot: this.snapshot(), toast: 'Cash returned', printAsk: { orderId, ticketNo: ticket.ticket_no } }
      }
      return { ok: false, error: 'Refund the tender instead of voiding it', snapshot: this.snapshot() }
    }
    this.db.prepare('DELETE FROM order_lines WHERE order_id = ?').run(orderId)
    this.db.prepare(`UPDATE orders SET status = 'voided' WHERE id = ?`).run(orderId)
    this.session!.orderId = null
    this.abaWait = null
    this.audit('order.void', 'order', orderId, {})
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: 'Sale cleared' }
  }

  quote(amount: string, currency: Currency): ActionResult<ReturnType<typeof quoteCash>> {
    const gate = this.need('sale.create')
    if (!gate.ok) return gate
    const order = this.currentOrder()
    if (!order) return { ok: false, error: 'No sale' }
    const due = this.dueUsd(order.id, order.grand_usd)
    const q = quoteCash(due, amount || '0', currency, order.fx_rate)
    return { ok: true, snapshot: this.snapshot(), data: q }
  }

  payCash(amount: string, currency: Currency, idempotencyKey: string): ActionResult {
    const gate = this.need('tender.cash')
    if (!gate.ok) return gate
    this.abaWait = null
    return this.withOrder((order) => {
      const existing = this.paymentByKey(idempotencyKey)
      if (existing) return { ok: true, snapshot: this.snapshot(), toast: 'Payment already recorded' }
      if (this.finishCoveredSale(order.id)) {
        const ticket = this.db.prepare('SELECT ticket_no FROM orders WHERE id = ?').get(order.id) as { ticket_no: number }
        return { ok: true, snapshot: this.snapshot(), toast: 'Paid', printAsk: { orderId: order.id, ticketNo: ticket.ticket_no } }
      }
      const due = this.dueUsd(order.id, order.grand_usd)
      const q = quoteCash(due, amount, currency, order.fx_rate)
      if (dec(q.appliedUsd).lte(0)) return { ok: false, error: 'Enter a tender amount', snapshot: this.snapshot() }
      this.assertStock(order.id)
      const paymentId = randomUUID()
      const at = new Date().toISOString()
      tx(this.db, () => {
        this.db
          .prepare(
            `INSERT INTO payments (id, order_id, method, direction, status, tender_currency, amount_tendered, amount_applied_usd,
             change_amount, change_currency, rounding_variance_khr, fx_rate, idempotency_key, created_at)
             VALUES (?, ?, 'cash', 'in', 'approved', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            paymentId,
            order.id,
            currency,
            fixed(dec(amount), currency === 'KHR' ? 0 : 4),
            q.appliedUsd,
            q.change,
            q.changeCurrency,
            q.roundingVarianceKhr,
            order.fx_rate,
            idempotencyKey,
            at
          )
        this.audit('tender.cash', 'payment', paymentId, { amount, currency, variance: q.roundingVarianceKhr })
        if (q.completes) this.completeOrder(order.id)
      })
      if (q.completes) {
        this.hold = {
          state: 'cash',
          until: Date.now() + 6000,
          cash: {
            tendered: fixed(dec(amount), currency === 'KHR' ? 0 : 4),
            tenderCurrency: currency,
            change: q.change,
            changeCurrency: q.changeCurrency,
            dueKhrCash: q.dueKhrCash
          },
          thanks: {
            change: q.changeCurrency === 'KHR' ? formatKhr(q.change) : formatUsd(q.change),
            changeCurrency: q.changeCurrency,
            dwellMs: 4000
          }
        }
        this.session!.orderId = null
        void this.kickDrawer(order.id)
      }
      this.bump()
      return q.completes ? this.askPrint(order.id, 'Paid') : { ok: true, snapshot: this.snapshot(), toast: 'Partial cash recorded' }
    })
  }

  payCardManual(input: { amount: string; rrn: string; auth: string; brand: string; idempotencyKey: string }): ActionResult {
    const gate = this.need('tender.card_manual')
    if (!gate.ok) return gate
    if (!input.rrn.trim() || !input.auth.trim()) return { ok: false, error: 'RRN and auth code are required' }
    return this.withOrder((order) => {
      if (this.paymentByKey(input.idempotencyKey)) return { ok: true, snapshot: this.snapshot() }
      const due = dec(this.dueUsd(order.id, order.grand_usd))
      const amount = dec(input.amount)
      if (amount.lte(0) || amount.gt(due)) return { ok: false, error: 'Card amount exceeds the balance', snapshot: this.snapshot() }
      const completes = amount.toDecimalPlaces(2).gte(due.toDecimalPlaces(2))
      this.assertStock(order.id)
      const paymentId = randomUUID()
      tx(this.db, () => {
        this.insertCardPayment({
          paymentId,
          order,
          amount: fixed(amount, 4),
          key: input.idempotencyKey,
          status: 'approved',
          rrn: input.rrn.trim(),
          auth: input.auth.trim(),
          brand: input.brand || 'CARD'
        })
        this.insertTxn({
          paymentId,
          key: input.idempotencyKey,
          command: 'SALE',
          status: 'approved',
          amountMinor: Number(amount.mul(100).toFixed(0)),
          currency: 'USD',
          rrn: input.rrn.trim(),
          auth: input.auth.trim(),
          brand: input.brand,
          responseCode: 'MANUAL',
          responseText: 'Manual RRN'
        })
        if (completes) this.completeOrder(order.id)
      })
      if (completes) {
        this.session!.orderId = null
        this.holdThanks(formatUsd('0'))
      }
      this.bump()
      return completes ? this.askPrint(order.id, 'Card recorded') : { ok: true, snapshot: this.snapshot(), toast: 'Card recorded' }
    })
  }

  async payCardEdc(input: { amount: string; idempotencyKey: string }): Promise<ActionResult> {
    const gate = this.need('tender.card_edc')
    if (!gate.ok) return gate
    const order = this.currentOrder()
    if (!order) return { ok: false, error: 'No sale' }
    if (this.paymentByKey(input.idempotencyKey)) return { ok: true, snapshot: this.snapshot(), toast: 'Card attempt already exists' }
    const due = dec(this.dueUsd(order.id, order.grand_usd))
    const amount = dec(input.amount)
    if (amount.lte(0) || amount.gt(due)) return { ok: false, error: 'Card amount exceeds the balance', snapshot: this.snapshot() }
    this.assertStock(order.id)
    const paymentId = randomUUID()
    tx(this.db, () => {
      this.insertCardPayment({
        paymentId,
        order,
        amount: fixed(amount, 4),
        key: input.idempotencyKey,
        status: 'pending',
        rrn: '',
        auth: '',
        brand: ''
      })
      this.insertTxn({
        paymentId,
        key: input.idempotencyKey,
        command: 'SALE',
        status: 'created',
        amountMinor: Number(amount.mul(100).toFixed(0)),
        currency: 'USD',
        responseCode: '',
        responseText: ''
      })
    })
    this.db.prepare(`UPDATE terminal_transactions SET status = 'sent', sent_at = ? WHERE idempotency_key = ?`).run(new Date().toISOString(), input.idempotencyKey)
    this.card = { amountUsd: fixed(amount, 2), phase: 'processing', message: 'Present the card' }
    this.bump()
    const res = await this.hw.edc({
      command: 'SALE',
      amountMinor: Number(amount.mul(100).toFixed(0)),
      currency: 'USD',
      key: input.idempotencyKey
    })
    this.applyEdc(paymentId, input.idempotencyKey, order.id, amount, res)
    this.card = null
    this.bump()
    if (res.status === 'approved' && this.orderCompleted(order.id)) return this.askPrint(order.id, res.responseText)
    return {
      ok: res.status === 'approved',
      error: res.status === 'approved' ? '' : res.responseText,
      snapshot: this.snapshot(),
      toast: res.responseText,
      code: res.status
    } as ActionResult
  }

  async inquiry(paymentId: string): Promise<ActionResult> {
    const gate = this.need('tender.card_edc')
    if (!gate.ok) return gate
    const payment = this.db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId) as Row | undefined
    const txn = payment
      ? (this.db.prepare('SELECT * FROM terminal_transactions WHERE payment_id = ? ORDER BY sent_at DESC LIMIT 1').get(paymentId) as Row)
      : undefined
    if (!payment || !txn) return { ok: false, error: 'Card payment not found' }
    if (payment.status === 'approved') return { ok: true, snapshot: this.snapshot(), toast: 'Already approved' }
    const res = await this.hw.edc({
      command: 'INQUIRY',
      amountMinor: txn.amount_minor,
      currency: txn.currency,
      key: txn.idempotency_key
    })
    const order = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(payment.order_id) as Row
    this.applyEdc(payment.id, txn.idempotency_key, order.id, dec(payment.amount_applied_usd), res)
    this.bump()
    if (res.status === 'approved' && this.orderCompleted(order.id)) return this.askPrint(order.id, res.responseText)
    return { ok: res.status === 'approved', error: res.responseText, snapshot: this.snapshot(), toast: res.responseText, code: res.status } as ActionResult
  }

  resolveCard(input: { paymentId: string; rrn: string; auth: string; brand: string }): ActionResult {
    const gate = this.need('tender.card_manual')
    if (!gate.ok) return gate
    if (!input.rrn.trim() || !input.auth.trim()) return { ok: false, error: 'RRN and auth code are required' }
    const payment = this.db.prepare(`SELECT * FROM payments WHERE id = ? AND status = 'unknown'`).get(input.paymentId) as Row | undefined
    if (!payment) return { ok: false, error: 'No unknown card payment' }
    const order = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(payment.order_id) as Row
    tx(this.db, () => {
      this.db
        .prepare(`UPDATE payments SET status = 'approved', rrn = ?, auth_code = ?, brand = ? WHERE id = ?`)
        .run(input.rrn.trim(), input.auth.trim(), input.brand || 'CARD', payment.id)
      this.db
        .prepare(`UPDATE terminal_transactions SET status = 'approved', rrn = ?, auth_code = ?, response_code = 'MANUAL', response_text = 'Resolved from slip', resolved_at = ? WHERE payment_id = ?`)
        .run(input.rrn.trim(), input.auth.trim(), new Date().toISOString(), payment.id)
      if (this.settled(order.id, order.grand_usd)) this.completeOrder(order.id)
    })
    if (this.session && this.session.orderId === order.id && this.settled(order.id, order.grand_usd)) this.session.orderId = null
    this.audit('tender.resolve', 'payment', payment.id, { rrn: input.rrn })
    this.bump()
    return this.orderCompleted(order.id) ? this.askPrint(order.id, 'Card resolved from slip') : { ok: true, snapshot: this.snapshot(), toast: 'Card resolved from slip' }
  }

  startAba(_idempotencyKey: string): ActionResult {
    const gate = this.needSale()
    if (!gate.ok) return gate
    const perm = this.need('tender.aba')
    if (!perm.ok) return perm
    const order = this.currentOrder()
    if (!order) return { ok: false, error: 'No sale' }
    const due = this.dueUsd(order.id, order.grand_usd)
    if (dec(due).lte(0)) return { ok: false, error: 'Nothing due' }
    this.abaWait = { amount: dec(due).toFixed(2), orderId: order.id }
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: 'Ask the customer to scan the QR on the desk' }
  }

  cancelKhqr(): ActionResult {
    const gate = this.need('tender.aba')
    if (!gate.ok) return gate
    this.abaWait = null
    this.khqr = null
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: 'ABA payment cancelled' }
  }

  assertKhqr(): ActionResult {
    const gate = this.need('tender.aba')
    if (!gate.ok) return gate
    if (!this.abaWait) return { ok: false, error: 'No ABA payment in progress' }
    const order = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(this.abaWait.orderId) as Row | undefined
    if (!order) return { ok: false, error: 'Sale not found' }
    const due = this.dueUsd(order.id, order.grand_usd)
    this.assertStock(order.id)
    const paymentId = randomUUID()
    tx(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO payments (id, order_id, method, direction, status, tender_currency, amount_tendered, amount_applied_usd,
           change_amount, rounding_variance_khr, fx_rate, idempotency_key, brand, qr_trust_level, created_at)
           VALUES (?, ?, 'aba', 'in', 'approved', 'USD', ?, ?, '0', '0', ?, ?, 'ABA', 'cashier_asserted', ?)`
        )
        .run(paymentId, order.id, fixed(dec(due), 4), fixed(dec(due), 4), order.fx_rate, randomUUID(), new Date().toISOString())
      this.audit('tender.aba', 'payment', paymentId, { amount: due, bank: 'ABA' })
      if (this.settled(order.id, order.grand_usd)) this.completeOrder(order.id)
    })
    this.abaWait = null
    if (this.session && this.session.orderId === order.id) this.session.orderId = null
    this.holdThanks(formatUsd('0'))
    this.bump()
    return this.askPrint(order.id, 'ABA payment recorded')
  }

  xReport(): ActionResult<XReport> {
    const gate = this.need('report.z')
    if (!gate.ok) return gate
    if (!this.session?.shiftId) return { ok: false, error: 'Open a shift first' }
    const shiftId = this.session.shiftId
    const totals = this.db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(CAST(grand_usd AS REAL)), 0) AS gross, COALESCE(SUM(CAST(tax_usd AS REAL)), 0) AS tax,
         COALESCE(SUM(CAST(discount_usd AS REAL)), 0) AS discount
         FROM orders WHERE shift_id = ? AND status = 'completed' AND kind = 'sale'`
      )
      .get(shiftId) as Row
    const byMethod = this.db
      .prepare(
        `SELECT p.method, p.direction, p.tender_currency AS currency,
          SUM(CAST(p.amount_applied_usd AS REAL)) AS applied,
          SUM(CAST(p.amount_tendered AS REAL)) AS tendered,
          SUM(CAST(p.rounding_variance_khr AS REAL)) AS variance
         FROM payments p JOIN orders o ON o.id = p.order_id
         WHERE o.shift_id = ? AND p.status = 'approved' GROUP BY p.method, p.direction, p.tender_currency`
      )
      .all(shiftId) as Row[]
    const byCategory = this.db
      .prepare(
        `SELECT pr.category AS category, SUM(CAST(l.extended_usd AS REAL)) AS total
         FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN products pr ON pr.id = l.product_id
         WHERE o.shift_id = ? AND o.status = 'completed' AND o.kind = 'sale' GROUP BY pr.category`
      )
      .all(shiftId) as Row[]
    const byHour = this.db
      .prepare(
        `SELECT substr(completed_at, 12, 2) AS hour, SUM(CAST(grand_usd AS REAL)) AS total
         FROM orders WHERE shift_id = ? AND status = 'completed' AND kind = 'sale' GROUP BY hour`
      )
      .all(shiftId) as Row[]
    const rounding = this.db
      .prepare(
        `SELECT COALESCE(SUM(CAST(p.rounding_variance_khr AS REAL)), 0) AS v
         FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.shift_id = ? AND p.status = 'approved'`
      )
      .get(shiftId) as { v: number }
    const expected = this.expectedCash(shiftId)
    const shift = this.db.prepare('SELECT * FROM shifts WHERE id = ?').get(shiftId) as Row
    const data: XReport = {
      ticketCount: totals.n,
      grossUsd: fixed(dec(totals.gross), 2),
      taxUsd: fixed(dec(totals.tax), 4),
      discountUsd: fixed(dec(totals.discount), 4),
      roundingKhr: fixed(dec(rounding.v), 4),
      byMethod: byMethod.map((r) => ({
        method: r.method,
        direction: r.direction,
        currency: r.currency,
        appliedUsd: fixed(dec(r.applied), 4),
        tendered: String(r.tendered),
        varianceKhr: fixed(dec(r.variance), 4)
      })),
      byCategory: byCategory.map((r) => ({ category: r.category, totalUsd: fixed(dec(r.total), 2) })),
      byHour: byHour.map((r) => ({ hour: r.hour, totalUsd: fixed(dec(r.total), 2) })),
      expectedUsd: expected.usd,
      expectedKhr: expected.khr,
      openingFloatUsd: shift.opening_float_usd,
      openingFloatKhr: shift.opening_float_khr
    }
    return { ok: true, snapshot: this.snapshot(), data }
  }

  recentOrders(): RecentOrder[] {
    const gate = this.need('report.z')
    if (!gate.ok) return []
    return (this.db
      .prepare(
        `SELECT o.id, o.ticket_no, o.grand_usd, o.completed_at, u.display_name AS cashier,
          (SELECT group_concat(method, '+') FROM payments p WHERE p.order_id = o.id AND p.direction = 'in' AND p.status = 'approved') AS methods
         FROM orders o JOIN users u ON u.id = o.cashier_id
         WHERE o.kind = 'sale' AND o.status = 'completed' ORDER BY o.completed_at DESC LIMIT 25`
      )
      .all() as Row[]).map((r) => ({
      id: r.id,
      ticketNo: r.ticket_no,
      grandUsd: r.grand_usd,
      completedAt: r.completed_at,
      cashier: r.cashier,
      methods: r.methods || ''
    }))
  }

  async refundOrder(orderId: string): Promise<ActionResult> {
    const gate = this.need('refund.create')
    if (!gate.ok) return gate
    const order = this.db.prepare(`SELECT * FROM orders WHERE id = ? AND kind = 'sale' AND status = 'completed'`).get(orderId) as Row | undefined
    if (!order) return { ok: false, error: 'Sale not found' }
    const already = this.db.prepare(`SELECT id FROM orders WHERE parent_order_id = ? AND status = 'completed'`).get(orderId)
    if (already) return { ok: false, error: 'Sale already refunded', snapshot: this.snapshot() }
    const payments = this.db.prepare(`SELECT * FROM payments WHERE order_id = ? AND direction = 'in' AND status = 'approved'`).all(orderId) as Row[]
    if (payments.some((p) => p.method === 'card' && !p.rrn)) return { ok: false, error: 'Card leg has no RRN' }
    for (const payment of payments.filter((p) => p.method === 'card')) {
      const key = `refund:${payment.id}`
      const prior = this.db.prepare('SELECT * FROM terminal_transactions WHERE idempotency_key = ?').get(key) as Row | undefined
      if (prior?.status === 'approved') continue
      const res = await this.hw.edc({
        command: 'REFUND',
        amountMinor: Number(dec(payment.amount_applied_usd).mul(100).toFixed(0)),
        currency: 'USD',
        key,
        rrn: payment.rrn
      })
      if (res.status !== 'approved') return { ok: false, error: `Card refund ${res.responseText}`, snapshot: this.snapshot() }
      this.insertTxn({
        paymentId: payment.id,
        key,
        command: 'REFUND',
        status: 'approved',
        amountMinor: Number(dec(payment.amount_applied_usd).mul(100).toFixed(0)),
        currency: 'USD',
        rrn: res.rrn,
        auth: res.auth,
        brand: payment.brand,
        responseCode: res.responseCode,
        responseText: res.responseText
      })
    }
    const refundId = randomUUID()
    const cashBack = payments.filter((p) => p.method === 'cash')
    tx(this.db, () => {
      const ticket = this.nextTicket()
      this.db
        .prepare(
          `INSERT INTO orders (id, ticket_no, shift_id, kind, status, parent_order_id, cashier_id, fx_rate, grand_usd, internal_usd, idempotency_key, device_created_at, created_at, completed_at)
           VALUES (?, ?, ?, 'refund', 'completed', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          refundId,
          ticket,
          this.session!.shiftId,
          orderId,
          this.session!.userId,
          order.fx_rate,
          order.grand_usd,
          order.internal_usd,
          randomUUID(),
          new Date().toISOString(),
          new Date().toISOString(),
          new Date().toISOString()
        )
      for (const payment of payments) {
        const outId = randomUUID()
        this.db
          .prepare(
            `INSERT INTO payments (id, order_id, method, direction, status, tender_currency, amount_tendered, amount_applied_usd,
             change_amount, change_currency, rounding_variance_khr, fx_rate, idempotency_key, original_payment_id, created_at)
             VALUES (?, ?, ?, 'out', 'approved', ?, ?, ?, '0', ?, '0', ?, ?, ?, ?)`
          )
          .run(
            outId,
            refundId,
            payment.method,
            payment.tender_currency,
            payment.amount_tendered,
            payment.amount_applied_usd,
            payment.tender_currency,
            payment.fx_rate,
            randomUUID(),
            payment.id,
            new Date().toISOString()
          )
        this.db
          .prepare(`INSERT INTO payment_allocations (id, refund_payment_id, original_payment_id, amount_usd) VALUES (?, ?, ?, ?)`)
          .run(randomUUID(), outId, payment.id, payment.amount_applied_usd)
      }
      const lines = this.db.prepare('SELECT id FROM order_lines WHERE order_id = ?').all(orderId) as { id: string }[]
      for (const line of lines) this.reverseLine(line.id)
      this.audit('refund', 'order', refundId, { parent: orderId })
      this.outbox('order', refundId, { kind: 'refund', parent: orderId })
    })
    if (cashBack.length) void this.hw.kick()
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: `Refunded ticket ${order.ticket_no}` }
  }

  roleDashboard(): ActionResult<RoleDashboardData> {
    if (!this.session) return { ok: false, error: 'Not signed in', code: 'AUTH' }
    const stockView = this.session.perms.includes('stock.read') || this.session.perms.includes('report.admin')
    const rows = this.db
      .prepare(
        `SELECT p.id, p.name_en, p.name_km, p.list_price, p.reorder_point,
          COALESCE((SELECT barcode FROM product_barcodes WHERE product_id = p.id LIMIT 1), p.sku) AS barcode
         FROM products p WHERE p.active = 1 ORDER BY p.category, p.name_en`
      )
      .all() as Row[]
    const mapped: DashboardItem[] = rows.map((row) => {
      const onHand = this.onHand(row.id)
      const sellable = this.sellableOnHand(row.id)
      const waiting = this.pendingOnHand(row.id).gt(0) || dec(row.list_price || 0).lte(0)
      const shown = stockView ? onHand : sellable
      const status: DashboardItem['status'] = waiting
        ? 'waiting'
        : shown.lte(0)
          ? 'out'
          : onHand.lte(dec(row.reorder_point))
            ? 'low'
            : 'available'
      return {
        id: row.id,
        barcode: row.barcode,
        nameEn: row.name_en,
        nameKm: row.name_km,
        onHand: fixed(onHand, 3),
        sellable: fixed(sellable, 3),
        reorderPoint: String(row.reorder_point),
        priceUsd: stockView || this.session!.perms.includes('sale.create') ? fixed(dec(row.list_price || 0), 2) : '',
        status
      }
    })
    const availableRows = mapped.filter((row) => dec(row.sellable).gt(0))
    const waitingRows = mapped.filter((row) => row.status === 'waiting')
    const outRows = mapped.filter((row) => row.status === 'out' || (dec(row.sellable).lte(0) && row.status !== 'waiting'))
    const lowRows = mapped.filter((row) => row.status === 'low')
    return {
      ok: true,
      snapshot: this.snapshot(),
      data: {
        role: this.session.role,
        items: mapped.length,
        available: availableRows.length,
        low: lowRows.length,
        out: mapped.filter((row) => dec(stockView ? row.onHand : row.sellable).lte(0)).length,
        waitingPrice: waitingRows.length,
        availableRows,
        lowRows,
        outRows: stockView ? mapped.filter((row) => dec(row.onHand).lte(0)) : mapped.filter((row) => dec(row.sellable).lte(0)),
        waitingRows: stockView || this.session.perms.includes('product.price') ? waitingRows : []
      }
    }
  }

  adminStock(): ActionResult<AdminStockRow[]> {
    const gate = this.need('report.admin')
    if (!gate.ok) return gate
    const rows = this.db
      .prepare(
        `SELECT p.id, p.sku, p.name_en, p.name_km, p.category, p.list_price, p.reorder_point,
          COALESCE((SELECT barcode FROM product_barcodes WHERE product_id = p.id LIMIT 1), p.sku) AS barcode,
          COALESCE((SELECT SUM(CAST(qty AS REAL)) FROM stock_movements m WHERE m.product_id = p.id), 0) AS on_hand,
          (SELECT b.expiry_date FROM inventory_batches b WHERE b.product_id = p.id AND b.status = 'active' ORDER BY (b.expiry_date IS NULL), b.expiry_date LIMIT 1) AS next_expiry,
          COALESCE(s.name, '') AS supplier_name, COALESCE(s.phone, '') AS supplier_phone
         FROM products p LEFT JOIN suppliers s ON s.id = p.supplier_id
         WHERE p.active = 1 ORDER BY p.category, p.name_en`
      )
      .all() as Row[]
    return {
      ok: true,
      snapshot: this.snapshot(),
      data: rows.map((row) => ({
        id: row.id,
        sku: row.sku,
        barcode: row.barcode,
        nameEn: row.name_en,
        nameKm: row.name_km,
        category: row.category,
        priceUsd: fixed(dec(row.list_price), 2),
        onHand: fixed(dec(row.on_hand), 3),
        reorderPoint: String(row.reorder_point),
        nextExpiry: row.next_expiry,
        low: dec(row.on_hand).lte(dec(row.reorder_point)),
        out: dec(row.on_hand).lte(0),
        supplierName: row.supplier_name || '',
        supplierPhone: row.supplier_phone || ''
      }))
    }
  }

  adminSales(): ActionResult<AdminSalesReport> {
    const gate = this.need('report.admin')
    if (!gate.ok) return gate
    const rows = this.db
      .prepare(
        `SELECT o.id, o.ticket_no, o.kind, o.completed_at, o.subtotal_usd, o.discount_usd, o.tax_usd, o.grand_usd, u.display_name AS cashier,
          (SELECT group_concat(method, '+') FROM payments p WHERE p.order_id = o.id AND p.status = 'approved') AS methods
         FROM orders o JOIN users u ON u.id = o.cashier_id
         WHERE o.status = 'completed' AND o.kind IN ('sale', 'refund')
         ORDER BY o.completed_at DESC, o.ticket_no DESC`
      )
      .all() as Row[]
    let gross = dec(0)
    let discount = dec(0)
    let refund = dec(0)
    let saleCount = 0
    let refundCount = 0
    const mapped = rows.map((row) => {
      const grand = dec(row.grand_usd)
      if (row.kind === 'refund') {
        refund = refund.plus(grand)
        refundCount += 1
      } else {
        gross = gross.plus(grand)
        discount = discount.plus(dec(row.discount_usd || 0))
        saleCount += 1
      }
      return {
        id: row.id,
        ticketNo: row.ticket_no,
        kind: row.kind as 'sale' | 'refund',
        completedAt: row.completed_at,
        cashier: row.cashier,
        methods: row.methods || '',
        subtotalUsd: fixed(dec(row.subtotal_usd || 0), 2),
        discountUsd: fixed(dec(row.discount_usd || 0), 2),
        taxUsd: fixed(dec(row.tax_usd || 0), 2),
        grandUsd: fixed(grand, 2)
      }
    })
    return {
      ok: true,
      snapshot: this.snapshot(),
      data: {
        saleCount,
        refundCount,
        grossUsd: fixed(gross, 2),
        discountUsd: fixed(discount, 2),
        refundUsd: fixed(refund, 2),
        netUsd: fixed(gross.minus(refund), 2),
        rows: mapped
      }
    }
  }

  adminImports(): ActionResult<AdminImportReport> {
    const gate = this.need('report.admin')
    if (!gate.ok) return gate
    const rows = this.db
      .prepare(
        `SELECT b.id, b.received_at, b.batch_code, b.expiry_date, b.unit_cost_usd, b.sell_price_usd, p.list_price,
          p.sku, COALESCE((SELECT barcode FROM product_barcodes WHERE product_id = p.id LIMIT 1), p.sku) AS barcode, p.name_en, p.name_km,
          COALESCE((SELECT SUM(CAST(m.qty AS REAL)) FROM stock_movements m WHERE m.batch_id = b.id AND m.movement_type = 'grn'), 0) AS qty,
          COALESCE((SELECT u.display_name FROM stock_movements m JOIN users u ON u.id = m.created_by WHERE m.batch_id = b.id AND m.movement_type = 'grn' LIMIT 1), '') AS received_by,
          COALESCE(s.name, '') AS supplier_name, COALESCE(s.phone, '') AS supplier_phone
         FROM inventory_batches b JOIN products p ON p.id = b.product_id
         LEFT JOIN suppliers s ON s.id = COALESCE(b.supplier_id, p.supplier_id)
         ORDER BY b.received_at DESC, p.name_en`
      )
      .all() as Row[]
    let qty = dec(0)
    let cost = dec(0)
    const mapped = rows.map((row) => {
      const lineQty = dec(row.qty)
      const lineCost = lineQty.mul(dec(row.unit_cost_usd || 0))
      qty = qty.plus(lineQty)
      cost = cost.plus(lineCost)
      return {
        id: row.id,
        receivedAt: row.received_at,
        batchCode: row.batch_code || '',
        sku: row.sku,
        barcode: row.barcode,
        nameEn: row.name_en,
        nameKm: row.name_km,
        qty: fixed(lineQty, 3),
        unitCostUsd: fixed(dec(row.unit_cost_usd || 0), 4),
        sellPriceUsd: fixed(dec(row.sell_price_usd || row.list_price || 0), 2),
        costUsd: fixed(lineCost, 2),
        expiry: row.expiry_date,
        receivedBy: row.received_by || '',
        supplierName: row.supplier_name || '',
        supplierPhone: row.supplier_phone || ''
      }
    })
    return {
      ok: true,
      snapshot: this.snapshot(),
      data: { receiptCount: mapped.length, qty: fixed(qty, 3), costUsd: fixed(cost, 2), rows: mapped }
    }
  }

  listStaff(): ActionResult<StaffAdminData> {
    const gate = this.need('admin.users')
    if (!gate.ok) return gate
    const users = (
      this.db
        .prepare(
          `SELECT u.id, u.username, u.display_name, u.role_id, u.shift_no, u.active, COALESCE(r.name, u.role_id) AS role_name
           FROM users u LEFT JOIN roles r ON r.id = u.role_id
           ORDER BY u.active DESC, u.username, u.display_name`
        )
        .all() as Row[]
    ).map(
      (row): StaffUserRow => ({
        id: row.id,
        username: row.username,
        name: row.display_name,
        role: row.role_id,
        roleName: row.role_name,
        shiftNo: row.shift_no ?? null,
        active: row.active === 1
      })
    )
    const roles = (
      this.db.prepare('SELECT id, name FROM roles ORDER BY name, id').all() as { id: string; name: string }[]
    ).map((row): RoleRow => ({
      id: row.id,
      name: row.name || row.id,
      builtin: BUILTIN_ROLES.includes(row.id),
      perms: (this.db.prepare('SELECT perm FROM role_permissions WHERE role_id = ? ORDER BY perm').all(row.id) as { perm: string }[]).map((p) => p.perm)
    }))
    return { ok: true, snapshot: this.snapshot(), data: { users, roles, perms: PERM_OPTIONS } }
  }

  saveUser(input: { id?: string; username?: string; name?: string; pin?: string; role?: string; shiftNo?: string | number | null; active?: boolean }): ActionResult {
    const gate = this.need('admin.users')
    if (!gate.ok) return gate
    const name = String(input.name || '').trim()
    const username = normalizeUsername(String(input.username || ''))
    const role = String(input.role || '').trim()
    const pin = String(input.pin || '').trim()
    if (!name) return { ok: false, error: 'Name is required', snapshot: this.snapshot() }
    if (!username) return { ok: false, error: 'Username is required', snapshot: this.snapshot() }
    const roleRow = this.db.prepare('SELECT id FROM roles WHERE id = ?').get(role) as { id: string } | undefined
    if (!roleRow) return { ok: false, error: 'Choose a role', snapshot: this.snapshot() }
    const shiftRaw = input.shiftNo == null || input.shiftNo === '' ? null : Number(input.shiftNo)
    if (shiftRaw != null && (!Number.isInteger(shiftRaw) || shiftRaw < 1 || shiftRaw > 9)) {
      return { ok: false, error: 'Shift must be 1 to 9', snapshot: this.snapshot() }
    }
    if (role === 'cashier' && shiftRaw == null) return { ok: false, error: 'Cashier needs a shift number', snapshot: this.snapshot() }
    const existing = input.id ? (this.db.prepare('SELECT * FROM users WHERE id = ?').get(input.id) as Row | undefined) : undefined
    if (input.id && !existing) return { ok: false, error: 'Unknown user', snapshot: this.snapshot() }
    if (!existing && !pin) return { ok: false, error: 'PIN is required', snapshot: this.snapshot() }
    if (pin && !/^\d{4,6}$/.test(pin)) return { ok: false, error: 'PIN must be 4 to 6 digits', snapshot: this.snapshot() }
    const usernameTaken = this.db.prepare('SELECT id FROM users WHERE username = ? AND id != ?').get(username, existing?.id || '') as { id: string } | undefined
    if (usernameTaken) return { ok: false, error: 'Username already used', snapshot: this.snapshot() }
    const active = input.active == null ? (existing ? existing.active === 1 : true) : Boolean(input.active)
    if (existing && existing.id === this.session?.userId && !active) {
      return { ok: false, error: 'You cannot turn off your own account', snapshot: this.snapshot() }
    }
    const open = this.openShiftRow()
    if (existing && open && open.cashier_id === existing.id && (!active || role !== existing.role_id)) {
      return { ok: false, error: 'Close this user shift first', snapshot: this.snapshot() }
    }
    if (existing && existing.role_id === 'admin' && existing.active === 1 && (role !== 'admin' || !active) && this.activeAdminCount() <= 1) {
      return { ok: false, error: 'Keep at least one admin', snapshot: this.snapshot() }
    }
    const id = existing?.id || randomUUID()
    if (existing) {
      this.db
        .prepare('UPDATE users SET username = ?, display_name = ?, role_id = ?, shift_no = ?, active = ? WHERE id = ?')
        .run(username, name, role, shiftRaw, active ? 1 : 0, id)
      if (pin) this.db.prepare('UPDATE users SET pin_hash = ? WHERE id = ?').run(hashPin(pin), id)
    } else {
      this.db
        .prepare('INSERT INTO users (id, username, display_name, pin_hash, role_id, shift_no, active) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, username, name, hashPin(pin), role, shiftRaw, active ? 1 : 0)
    }
    this.db.prepare('DELETE FROM user_store_roles WHERE user_id = ?').run(id)
    this.db.prepare('INSERT INTO user_store_roles (user_id, role_id) VALUES (?, ?)').run(id, role)
    this.audit(existing ? 'user.update' : 'user.create', 'user', id, { username, name, role, shiftNo: shiftRaw, active })
    this.refreshSessionUser()
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: existing ? 'User saved' : 'User added' }
  }

  saveRole(input: { id?: string; name?: string; perms?: string[] }): ActionResult {
    const gate = this.need('admin.users')
    if (!gate.ok) return gate
    const name = String(input.name || '').trim()
    if (!name) return { ok: false, error: 'Role name is required', snapshot: this.snapshot() }
    const allowed = new Set(PERM_OPTIONS.map((row) => row.id))
    const perms = [...new Set((input.perms || []).map((perm) => String(perm)).filter((perm) => allowed.has(perm)))]
    if (!perms.length) return { ok: false, error: 'Choose at least one permission', snapshot: this.snapshot() }
    const existing = input.id ? (this.db.prepare('SELECT id, name FROM roles WHERE id = ?').get(input.id) as { id: string; name: string } | undefined) : undefined
    if (input.id && !existing) return { ok: false, error: 'Unknown role', snapshot: this.snapshot() }
    if (existing && BUILTIN_ROLES.includes(existing.id)) return { ok: false, error: 'Built-in roles stay locked', snapshot: this.snapshot() }
    const clash = this.db.prepare('SELECT id FROM roles WHERE lower(name) = lower(?) AND id != ?').get(name, existing?.id || '') as { id: string } | undefined
    if (clash) return { ok: false, error: 'Role name already used', snapshot: this.snapshot() }
    const id = existing?.id || `role-${randomUUID()}`
    if (existing) this.db.prepare('UPDATE roles SET name = ? WHERE id = ?').run(name, id)
    else this.db.prepare('INSERT INTO roles (id, name) VALUES (?, ?)').run(id, name)
    this.db.prepare('DELETE FROM role_permissions WHERE role_id = ?').run(id)
    for (const perm of perms) {
      this.db.prepare('INSERT OR IGNORE INTO permissions (perm) VALUES (?)').run(perm)
      this.db.prepare('INSERT INTO role_permissions (role_id, perm) VALUES (?, ?)').run(id, perm)
    }
    this.audit(existing ? 'role.update' : 'role.create', 'role', id, { name, perms })
    this.refreshSessionUser()
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: existing ? 'Role saved' : 'Role added' }
  }

  adminShifts(): ActionResult<AdminShiftReport> {
    const gate = this.need('report.admin')
    if (!gate.ok) return gate
    const rows = this.db
      .prepare(
        `SELECT s.*, u.display_name AS cashier, u.shift_no AS shift_no
         FROM shifts s JOIN users u ON u.id = s.cashier_id
         ORDER BY s.opened_at DESC`
      )
      .all() as Row[]
    const mapped = rows.map((row) => ({
      id: row.id,
      cashier: row.cashier,
      shiftNo: row.shift_no ?? null,
      status: row.status,
      openedAt: row.opened_at,
      closedAt: row.closed_at,
      openingUsd: fixed(dec(row.opening_float_usd || 0), 2),
      openingKhr: fixed(dec(row.opening_float_khr || 0), 0),
      countedUsd: row.counted_usd == null ? null : fixed(dec(row.counted_usd), 2),
      countedKhr: row.counted_khr == null ? null : fixed(dec(row.counted_khr), 0),
      expectedUsd: row.expected_usd == null ? null : fixed(dec(row.expected_usd), 2),
      expectedKhr: row.expected_khr == null ? null : fixed(dec(row.expected_khr), 0),
      varianceUsd: row.variance_usd == null ? null : fixed(dec(row.variance_usd), 2),
      varianceKhr: row.variance_khr == null ? null : fixed(dec(row.variance_khr), 0)
    }))
    return {
      ok: true,
      snapshot: this.snapshot(),
      data: {
        openCount: mapped.filter((row) => row.status === 'open').length,
        closedCount: mapped.filter((row) => row.status === 'closed').length,
        rows: mapped
      }
    }
  }

  stockChanges(): ActionResult<StockChangeRow[]> {
    const gate = this.need('stock.read')
    if (!gate.ok) return gate
    const rows = this.db
      .prepare(
        `SELECT m.id, m.occurred_at, m.movement_type, m.qty, p.sku, p.name_en, p.name_km,
          COALESCE((SELECT barcode FROM product_barcodes WHERE product_id = p.id LIMIT 1), p.sku) AS barcode,
          COALESCE(u.display_name, m.created_by) AS actor
         FROM stock_movements m
         JOIN products p ON p.id = m.product_id
         LEFT JOIN users u ON u.id = m.created_by
         WHERE m.movement_type IN ('grn', 'damage', 'shrink', 'expiry_writeoff', 'cycle_count_adj')
         ORDER BY m.occurred_at DESC, m.id DESC
         LIMIT 100`
      )
      .all() as Row[]
    return {
      ok: true,
      snapshot: this.snapshot(),
      data: rows.map((row) => ({
        id: row.id,
        at: row.occurred_at,
        sku: row.sku,
        barcode: row.barcode,
        nameEn: row.name_en,
        nameKm: row.name_km,
        kind: row.movement_type,
        qty: fixed(dec(row.qty), 3),
        by: row.actor || ''
      }))
    }
  }

  stockList(): Row[] {
    this.need('stock.read')
    return (this.db
      .prepare(
        `SELECT p.id, p.sku, p.name_en, p.name_km, p.category, p.reorder_point, p.list_price, p.discount_kind, p.discount_value, p.photo_file, p.supplier_id,
          COALESCE((SELECT barcode FROM product_barcodes WHERE product_id = p.id LIMIT 1), '') AS barcode,
          COALESCE((SELECT SUM(CAST(qty AS REAL)) FROM stock_movements m WHERE m.product_id = p.id), 0) AS on_hand,
          (SELECT b.expiry_date FROM inventory_batches b WHERE b.product_id = p.id AND b.status = 'active' ORDER BY (b.expiry_date IS NULL), b.expiry_date LIMIT 1) AS next_expiry,
          COALESCE(s.name, '') AS supplier_name, COALESCE(s.phone, '') AS supplier_phone
         FROM products p LEFT JOIN suppliers s ON s.id = p.supplier_id
         WHERE p.active = 1 ORDER BY p.category, p.name_en`
      )
      .all() as Row[]).map((row) => ({
      ...row,
      pending_qty: this.pendingOnHand(row.id).toString(),
      sellable_qty: this.sellableOnHand(row.id).toString()
    }))
  }

  lookupStockCode(code: string): ActionResult<{
    found: boolean
    code: string
    product: null | { id: string; sku: string; nameEn: string; nameKm: string; price: string; supplierId: string; barcode: string; onHand: string }
  }> {
    const gate = this.need('stock.grn')
    if (!gate.ok) return gate
    const q = code.trim()
    if (!q) return { ok: false, error: 'Empty code', snapshot: this.snapshot() }
    const row = this.db
      .prepare(
        `SELECT p.id, p.sku, p.name_en, p.name_km, p.list_price, COALESCE(p.supplier_id, '') AS supplier_id,
          COALESCE(b.barcode, '') AS barcode,
          COALESCE((SELECT SUM(CAST(qty AS REAL)) FROM stock_movements m WHERE m.product_id = p.id), 0) AS on_hand
         FROM products p
         LEFT JOIN product_barcodes b ON b.product_id = p.id
         WHERE p.active = 1 AND (b.barcode = ? OR upper(p.sku) = upper(?))
         LIMIT 1`
      )
      .get(q, q) as
      | { id: string; sku: string; name_en: string; name_km: string; list_price: string; supplier_id: string; barcode: string; on_hand: number }
      | undefined
    if (!row) return { ok: true, snapshot: this.snapshot(), data: { found: false, code: q, product: null } }
    return {
      ok: true,
      snapshot: this.snapshot(),
      data: {
        found: true,
        code: q,
        product: {
          id: row.id,
          sku: row.sku,
          nameEn: row.name_en,
          nameKm: row.name_km,
          price: row.list_price,
          supplierId: row.supplier_id,
          barcode: row.barcode,
          onHand: String(row.on_hand)
        }
      }
    }
  }

  receive(input: { productId: string; qty: string; cost: string; price: string; expiry: string; batchCode?: string; supplierId: string }): ActionResult {
    const gate = this.need('stock.grn')
    if (!gate.ok) return gate
    const qty = dec(input.qty)
    if (qty.lte(0)) return { ok: false, error: 'Quantity must be positive' }
    const canPrice = Boolean(this.session?.perms.includes('product.price'))
    const price = dec(input.price || '0')
    const approvePrice = canPrice && price.gt(0)
    const supplier = this.requireSupplier(input.supplierId)
    if (!supplier.ok) return supplier
    const product = this.db.prepare('SELECT id, sku FROM products WHERE id = ? AND active = 1').get(input.productId) as { id: string; sku: string } | undefined
    if (!product) return { ok: false, error: 'Unknown product' }
    const lot = this.postReceipt({
      productId: product.id,
      sku: product.sku,
      qty,
      cost: input.cost,
      price: approvePrice ? fixed(price, 4) : '',
      expiry: input.expiry,
      supplierId: input.supplierId,
      approvePrice
    })
    this.audit('stock.grn', 'batch', lot.batchId, input)
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: approvePrice ? `Stock received · lot ${lot.lot}` : `Stock received · lot ${lot.lot} · waiting for manager price` }
  }

  receiveTemplate(): ActionResult<ExportTable> {
    const gate = this.need('stock.grn')
    if (!gate.ok) return gate
    const canPrice = Boolean(this.session?.perms.includes('product.price'))
    const rows = this.db
      .prepare(
        `SELECT COALESCE((SELECT barcode FROM product_barcodes WHERE product_id = p.id LIMIT 1), p.sku) AS barcode,
                p.list_price, COALESCE(s.name, '') AS supplier_name
         FROM products p LEFT JOIN suppliers s ON s.id = p.supplier_id
         WHERE p.active = 1 ORDER BY p.name_en`
      )
      .all() as { barcode: string; list_price: string; supplier_name: string }[]
    return {
      ok: true,
      snapshot: this.snapshot(),
      data: {
        title: 'Stock import',
        headers: canPrice
          ? ['Barcode', 'Quantity', 'Selling price', 'Unit cost', 'Expiry', 'Supplier']
          : ['Barcode', 'Quantity', 'Unit cost', 'Expiry', 'Supplier'],
        rows: rows.map((row) => canPrice
          ? [row.barcode, '', row.list_price, '', '', row.supplier_name]
          : [row.barcode, '', '', '', row.supplier_name])
      }
    }
  }

  importStock(filename: string, dataBase64: string): ActionResult<{ imported: number; errors: string[] }> {
    const gate = this.need('stock.grn')
    if (!gate.ok) return gate
    const raw = dataBase64.includes(',') ? dataBase64.slice(dataBase64.indexOf(',') + 1) : dataBase64
    let table: string[][]
    try {
      table = readTable(filename || 'stock.xlsx', Buffer.from(raw, 'base64'))
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Could not read Excel file', snapshot: this.snapshot() }
    }
    if (table.length < 2) return { ok: false, error: 'Excel file has no stock rows', snapshot: this.snapshot() }
    const headers = table[0].map((cell) => cell.trim().toLowerCase())
    const col = (...names: string[]) => headers.findIndex((header) => names.includes(header))
    if (col('item name', 'name', 'product') >= 0 && col('current stock', 'stock') >= 0) {
      return this.importInventorySheet(table)
    }
    const codeCol = col('barcode', 'sku')
    const qtyCol = col('quantity', 'qty')
    const priceCol = col('selling price', 'price', 'sell price')
    const costCol = col('unit cost', 'cost')
    const expiryCol = col('expiry', 'expiry date')
    const supplierCol = col('supplier', 'supplier name')
    if (codeCol < 0 || qtyCol < 0 || supplierCol < 0) {
      return { ok: false, error: 'Excel needs columns: Barcode, Quantity, Supplier. Or use the inventory file with Item Name and Current Stock.', snapshot: this.snapshot() }
    }
    const pending: { productId: string; qty: string; cost: string; price: string; expiry: string; supplierId: string; line: number }[] = []
    const errors: string[] = []
    const canPrice = Boolean(this.session?.perms.includes('product.price'))
    table.slice(1).forEach((row, index) => {
      const line = index + 2
      const code = String(row[codeCol] || '').trim()
      const qty = String(row[qtyCol] || '').trim()
      if (!code && !qty) return
      if (!qty) return
      const product = this.findProductByCode(code) as
        | { id: string; list_price: string; supplier_id: string | null }
        | undefined
      if (!product) {
        errors.push(`Row ${line}: unknown barcode ${code || '(blank)'}`)
        return
      }
      const supplierName = String(row[supplierCol] || '').trim()
      const supplier = supplierName
        ? (this.db.prepare('SELECT id FROM suppliers WHERE id = ? OR lower(name) = lower(?)').get(supplierName, supplierName) as { id: string } | undefined)
        : product.supplier_id
          ? { id: product.supplier_id }
          : undefined
      if (!supplier) {
        errors.push(`Row ${line}: supplier is required`)
        return
      }
      const filePrice = priceCol >= 0 ? parseUsd(String(row[priceCol] || '')) : '0'
      const price = canPrice && dec(filePrice).gt(0) ? filePrice : ''
      pending.push({
        productId: product.id,
        qty,
        cost: costCol >= 0 ? parseUsd(String(row[costCol] || '0')) : '0',
        price,
        expiry: expiryCol >= 0 ? normalizeExpiry(String(row[expiryCol] || '')) : '',
        supplierId: supplier.id,
        line
      })
    })
    if (errors.length) return { ok: false, error: errors.join(' · '), snapshot: this.snapshot() }
    if (!pending.length) return { ok: false, error: 'No quantity to import', snapshot: this.snapshot() }
    let waiting = 0
    for (const row of pending) {
      const result = this.receive(row)
      if (!result.ok) return { ok: false, error: `Row ${row.line}: ${result.error}`, snapshot: this.snapshot() }
      if (!canPrice || dec(row.price || '0').lte(0)) waiting += 1
    }
    return {
      ok: true,
      snapshot: this.snapshot(),
      toast: waiting ? `Imported ${pending.length} stock rows · waiting for manager selling price` : `Imported ${pending.length} stock rows`,
      data: { imported: pending.length, errors: [] }
    }
  }

  createProduct(input: {
    sku?: string
    nameEn: string
    nameKm: string
    category: string
    price: string
    barcode: string
    qty: string
    cost: string
    expiry: string
    batchCode?: string
    supplierId: string
  }): ActionResult<{ id: string; barcode: string }> {
    const gate = this.need('stock.grn')
    if (!gate.ok) return gate
    const nameEn = input.nameEn.trim()
    const nameKm = input.nameKm.trim() || nameEn
    if (!nameEn) return { ok: false, error: 'Name is required' }
    const supplier = this.requireSupplier(input.supplierId)
    if (!supplier.ok) return supplier
    const barcode = input.barcode.trim() || this.nextBarcode()
    if (this.db.prepare('SELECT barcode FROM product_barcodes WHERE barcode = ?').get(barcode)) return { ok: false, error: 'Barcode already exists' }
    if (this.db.prepare('SELECT id FROM products WHERE sku = ?').get(barcode)) return { ok: false, error: 'Barcode already exists' }
    const sku = barcode
    const qty = dec(input.qty || '0')
    if (qty.lt(0)) return { ok: false, error: 'Quantity cannot be negative' }
    const canPrice = Boolean(this.session?.perms.includes('product.price'))
    const approvePrice = canPrice && dec(input.price || '0').gt(0)
    const id = randomUUID()
    const listPrice = approvePrice ? fixed(dec(input.price || '0'), 4) : '0.0000'
    let lot = ''
    tx(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO products (id, sku, name_en, name_km, category, list_price, tax_rate, min_age, reorder_point, price_currency, supplier_id)
           VALUES (?, ?, ?, ?, ?, ?, '0', NULL, '0', 'USD', ?)`
        )
        .run(id, sku, nameEn, nameKm, input.category.trim() || 'Grocery', listPrice, input.supplierId)
      this.db.prepare('INSERT INTO product_barcodes (barcode, product_id, symbology) VALUES (?, ?, ?)').run(barcode, id, /^\d{13}$/.test(barcode) ? 'ean13' : 'code128')
      if (qty.gt(0)) {
        lot = this.postReceipt({
          productId: id,
          sku,
          qty,
          cost: input.cost,
          price: approvePrice ? listPrice : '',
          expiry: input.expiry,
          supplierId: input.supplierId,
          approvePrice
        }).lot
      }
      this.audit('stock.product', 'product', id, input)
    })
    this.bump()
    const wait = !approvePrice ? ' · waiting for manager price' : ''
    return { ok: true, snapshot: this.snapshot(), toast: lot ? `Item added · barcode ${barcode} · lot ${lot}${wait}` : `Item added · barcode ${barcode}${wait}`, data: { id, barcode } }
  }

  pendingPrices(): ActionResult<PendingPriceRow[]> {
    const gate = this.need('stock.read')
    if (!gate.ok) return gate
    const rows = this.db
      .prepare(
        `SELECT p.id, p.name_en, p.name_km, p.list_price,
          COALESCE((SELECT barcode FROM product_barcodes WHERE product_id = p.id LIMIT 1), p.sku) AS barcode,
          (SELECT b.unit_cost_usd FROM inventory_batches b WHERE b.product_id = p.id AND b.price_status = 'pending' ORDER BY b.received_at DESC LIMIT 1) AS cost
         FROM products p
         WHERE p.active = 1
         ORDER BY p.name_en`
      )
      .all() as Row[]
    return {
      ok: true,
      snapshot: this.snapshot(),
      data: rows
        .map((row) => ({
          id: row.id,
          barcode: row.barcode,
          nameEn: row.name_en,
          nameKm: row.name_km,
          pendingQty: fixed(this.pendingOnHand(row.id), 3),
          onHand: fixed(this.onHand(row.id), 3),
          costUsd: row.cost ? fixed(dec(row.cost), 4) : '',
          currentPrice: fixed(dec(row.list_price || 0), 2)
        }))
        .filter((row) => dec(row.pendingQty).gt(0) || dec(row.currentPrice).lte(0))
    }
  }

  setSellingPrice(productId: string, priceRaw: string): ActionResult {
    const gate = this.need('product.price')
    if (!gate.ok) return gate
    const price = dec(priceRaw || '0')
    if (price.lte(0)) return { ok: false, error: 'Selling price is required' }
    const product = this.db.prepare('SELECT id, name_en FROM products WHERE id = ? AND active = 1').get(productId) as { id: string; name_en: string } | undefined
    if (!product) return { ok: false, error: 'Unknown product' }
    const sellPrice = fixed(price, 4)
    tx(this.db, () => {
      this.db.prepare('UPDATE products SET list_price = ? WHERE id = ?').run(sellPrice, productId)
      this.db.prepare(`UPDATE inventory_batches SET sell_price_usd = ?, price_status = 'approved' WHERE product_id = ? AND price_status = 'pending'`).run(sellPrice, productId)
      this.audit('product.price', 'product', productId, { price: sellPrice })
    })
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: `Selling price saved · ${product.name_en}` }
  }

  async saveProductPhoto(productId: string, mime: string, dataBase64: string): Promise<ActionResult> {
    const gate = this.need('stock.grn')
    if (!gate.ok) return gate
    const product = this.db.prepare('SELECT id FROM products WHERE id = ? AND active = 1').get(productId) as { id: string } | undefined
    if (!product) return { ok: false, error: 'Unknown product' }
    if (!/^image\/(jpeg|jpg|png|webp)$/i.test(mime)) return { ok: false, error: 'Use a JPG, PNG, or WEBP photo' }
    const raw = Buffer.from(dataBase64.replace(/^data:[^;]+;base64,/, ''), 'base64')
    if (!raw.length) return { ok: false, error: 'Photo is empty' }
    if (raw.length > 6 * 1024 * 1024) return { ok: false, error: 'Photo must be under 6 MB' }
    if (!this.photoDir) return { ok: false, error: 'Photo storage is not ready' }
    mkdirSync(this.photoDir, { recursive: true })
    const image = await loadImage(raw)
    const scale = Math.min(1, 640 / Math.max(image.width, image.height))
    const width = Math.max(1, Math.round(image.width * scale))
    const height = Math.max(1, Math.round(image.height * scale))
    const canvas = createCanvas(width, height)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(image, 0, 0, width, height)
    const file = `${productId}.jpg`
    writeFileSync(join(this.photoDir, file), canvas.toBuffer('image/jpeg', 82))
    this.db.prepare('UPDATE products SET photo_file = ? WHERE id = ?').run(file, productId)
    this.audit('stock.photo', 'product', productId, { file })
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: 'Photo saved' }
  }

  productPhoto(productId: string): { ok: true; bytes: Buffer; mime: string } | { ok: false; error: string; code?: string } {
    if (!this.session?.perms.includes('stock.read') && !this.session?.perms.includes('sale.create') && !this.session?.perms.includes('report.export')) {
      return { ok: false, error: 'Not allowed for this role', code: 'FORBIDDEN' }
    }
    const product = this.db.prepare('SELECT photo_file FROM products WHERE id = ?').get(productId) as { photo_file: string | null } | undefined
    if (!product?.photo_file || !this.photoDir) return { ok: false, error: 'No photo' }
    const path = join(this.photoDir, product.photo_file)
    if (!existsSync(path)) return { ok: false, error: 'No photo' }
    return { ok: true, bytes: readFileSync(path), mime: 'image/jpeg' }
  }

  photoJpeg(productId: string): Buffer | null {
    const product = this.db.prepare('SELECT photo_file FROM products WHERE id = ?').get(productId) as { photo_file: string | null } | undefined
    if (!product?.photo_file || !this.photoDir) return null
    const path = join(this.photoDir, product.photo_file)
    return existsSync(path) ? readFileSync(path) : null
  }

  listSuppliers(): ActionResult<SupplierRow[]> {
    const gate = this.need('stock.read')
    if (!gate.ok) return gate
    const rows = this.db
      .prepare(`SELECT id, name, contact_name, phone, email, address, notes FROM suppliers ORDER BY name`)
      .all() as Row[]
    return {
      ok: true,
      snapshot: this.snapshot(),
      data: rows.map((row) => ({
        id: row.id,
        name: row.name,
        contactName: row.contact_name || '',
        phone: row.phone || '',
        email: row.email || '',
        address: row.address || '',
        notes: row.notes || ''
      }))
    }
  }

  saveSupplier(input: {
    id?: string
    name: string
    contactName: string
    phone: string
    email: string
    address: string
    notes: string
  }): ActionResult {
    const gate = this.need('stock.grn')
    if (!gate.ok) return gate
    const name = input.name.trim()
    if (!name) return { ok: false, error: 'Supplier name is required' }
    const phone = input.phone.trim()
    const email = input.email.trim()
    if (!phone && !email) return { ok: false, error: 'Supplier phone or email is required' }
    const contactName = input.contactName.trim()
    const address = input.address.trim()
    const notes = input.notes.trim()
    if (input.id) {
      const existing = this.db.prepare('SELECT id FROM suppliers WHERE id = ?').get(input.id) as { id: string } | undefined
      if (!existing) return { ok: false, error: 'Unknown supplier' }
      this.db
        .prepare(`UPDATE suppliers SET name = ?, contact_name = ?, phone = ?, email = ?, address = ?, notes = ? WHERE id = ?`)
        .run(name, contactName, phone, email, address, notes, input.id)
      this.audit('stock.supplier', 'supplier', input.id, input)
      this.bump()
      return { ok: true, snapshot: this.snapshot(), toast: 'Supplier updated' }
    }
    const id = randomUUID()
    this.db
      .prepare(
        `INSERT INTO suppliers (id, name, contact_name, phone, email, address, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, name, contactName, phone, email, address, notes, new Date().toISOString())
    this.audit('stock.supplier', 'supplier', id, input)
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: 'Supplier saved' }
  }

  adminExport(kind: string): ActionResult<ExportTable> {
    const gate = this.need('report.export')
    if (!gate.ok) return gate
    const outOnly = kind === 'outofstock'
    const purchase = kind === 'purchase'
    if (kind !== 'products' && !outOnly && !purchase) return { ok: false, error: 'Unknown export' }
    const rows = this.db
      .prepare(
        `SELECT p.id, p.sku, p.name_en, p.name_km, p.category, p.list_price, p.discount_kind, p.discount_value, p.photo_file, p.reorder_point, p.unit,
          COALESCE((SELECT barcode FROM product_barcodes WHERE product_id = p.id LIMIT 1), '') AS barcode,
          COALESCE((SELECT SUM(CAST(qty AS REAL)) FROM stock_movements m WHERE m.product_id = p.id), 0) AS on_hand,
          (SELECT b.expiry_date FROM inventory_batches b WHERE b.product_id = p.id AND b.status = 'active' ORDER BY (b.expiry_date IS NULL), b.expiry_date LIMIT 1) AS next_expiry,
          (SELECT b.unit_cost_usd FROM inventory_batches b WHERE b.product_id = p.id ORDER BY b.received_at DESC LIMIT 1) AS last_cost,
          (SELECT b.batch_code FROM inventory_batches b WHERE b.product_id = p.id ORDER BY b.received_at DESC LIMIT 1) AS last_lot,
          COALESCE(s.name, '') AS supplier_name,
          COALESCE(s.contact_name, '') AS contact_name,
          COALESCE(s.phone, '') AS phone,
          COALESCE(s.email, '') AS email,
          COALESCE(s.address, '') AS address
         FROM products p LEFT JOIN suppliers s ON s.id = p.supplier_id
         WHERE p.active = 1
         ORDER BY p.category, p.name_en`
      )
      .all() as Row[]
    const buyQty = (onHand: ReturnType<typeof dec>, reorder: ReturnType<typeof dec>) => {
      if (onHand.gt(reorder)) return dec(0)
      const gap = reorder.minus(onHand)
      if (gap.gt(0)) return gap
      return reorder.gt(0) ? reorder : dec(1)
    }
    const chosen = rows
      .filter((row) => {
        const onHand = dec(row.on_hand)
        if (purchase) return onHand.lte(dec(row.reorder_point))
        if (outOnly) return onHand.lte(0)
        return true
      })
      .sort((a, b) => {
        if (!purchase) return 0
        const supplier = String(a.supplier_name || 'No supplier').localeCompare(String(b.supplier_name || 'No supplier'))
        return supplier || String(a.name_en).localeCompare(String(b.name_en))
      })
    if (purchase) {
      return {
        ok: true,
        snapshot: this.snapshot(),
        data: {
          title: 'Purchase list',
          headers: [
            'Supplier',
            'Contact',
            'Phone',
            'Email',
            'Address',
            'Name EN',
            'Name KM',
            'Barcode',
            'Category',
            'Unit',
            'On hand',
            'Reorder',
            'Buy qty',
            'Last cost USD',
            'Status'
          ],
          rows: chosen.map((row) => {
            const onHand = dec(row.on_hand)
            const reorder = dec(row.reorder_point)
            return [
              String(row.supplier_name || 'No supplier'),
              String(row.contact_name || ''),
              String(row.phone || ''),
              String(row.email || ''),
              String(row.address || ''),
              String(row.name_en),
              String(row.name_km),
              String(row.barcode || ''),
              String(row.category),
              String(row.unit || 'ea'),
              fixed(onHand, 3),
              String(row.reorder_point),
              fixed(buyQty(onHand, reorder), 3),
              row.last_cost ? fixed(dec(row.last_cost), 4) : '',
              onHand.lte(0) ? 'Out of stock' : 'Low'
            ]
          })
        }
      }
    }
    const photos = chosen.map((row) => this.photoJpeg(String(row.id)))
    const mapped = chosen
      .map((row) => {
        const onHand = dec(row.on_hand)
        const status = onHand.lte(0) ? 'Out of stock' : onHand.lte(dec(row.reorder_point)) ? 'Low' : 'OK'
        return [
          this.photoJpeg(String(row.id)) ? 'Photo' : '',
          String(row.name_en),
          String(row.name_km),
          String(row.category),
          String(row.barcode || ''),
          String(row.unit || 'ea'),
          fixed(dec(row.list_price), 2),
          String(row.discount_kind || 'none'),
          fixed(dec(row.discount_value || 0), 2),
          fixed(onHand, 3),
          String(row.reorder_point),
          status,
          String(row.next_expiry || ''),
          row.last_cost ? fixed(dec(row.last_cost), 4) : '',
          String(row.last_lot || ''),
          String(row.supplier_name || ''),
          String(row.contact_name || ''),
          String(row.phone || ''),
          String(row.email || ''),
          String(row.address || '')
        ]
      })
    return {
      ok: true,
      snapshot: this.snapshot(),
      data: {
        title: outOnly ? 'Out of stock' : 'Products',
        photos,
        headers: [
          'Photo',
          'Name EN',
          'Name KM',
          'Category',
          'Barcode',
          'Unit',
          'Selling price USD',
          'Discount type',
          'Discount value',
          'On hand',
          'Reorder',
          'Status',
          'Next expiry',
          'Last cost USD',
          'Last lot',
          'Supplier',
          'Contact',
          'Phone',
          'Email',
          'Address'
        ],
        rows: mapped
      }
    }
  }

  writeOff(input: { productId: string; qty: string; reason: 'damage' | 'shrink' | 'expiry_writeoff' }): ActionResult {
    const gate = this.need('stock.writeoff')
    if (!gate.ok) return gate
    try {
      this.consume(input.productId, input.qty, input.reason, 'writeoff', randomUUID())
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Write-off failed', snapshot: this.snapshot() }
    }
    this.audit('stock.writeoff', 'product', input.productId, input)
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: 'Write-off posted' }
  }

  cycleCount(productId: string, counted: string): ActionResult {
    const gate = this.need('stock.count')
    if (!gate.ok) return gate
    const onHand = this.onHand(productId)
    const diff = dec(counted).minus(onHand)
    if (!diff.eq(0)) {
      this.movement({
        productId,
        batchId: null,
        type: 'cycle_count_adj',
        qty: fixed(diff, 3),
        cost: null,
        refType: 'count',
        refId: randomUUID(),
        key: randomUUID()
      })
    }
    this.audit('stock.count', 'product', productId, { counted, diff: fixed(diff, 3) })
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: 'Count posted' }
  }

  async printLabel(productId: string, copies: number): Promise<ActionResult> {
    const gate = this.need('label.print')
    if (!gate.ok) return gate
    const product = this.db.prepare('SELECT p.*, b.barcode FROM products p LEFT JOIN product_barcodes b ON b.product_id = p.id WHERE p.id = ?').get(productId) as Row | undefined
    if (!product) return { ok: false, error: 'Unknown product', snapshot: this.snapshot() }
    let barcode = String(product.barcode || '')
    if (!barcode) {
      barcode = this.nextBarcode()
      this.db.prepare('INSERT INTO product_barcodes (barcode, product_id, symbology) VALUES (?, ?, ?)').run(barcode, productId, 'ean13')
    }
    const { zplLabel, tsplLabel } = await import('@sleuk/shared/escpos.ts')
    const zpl = zplLabel({
      widthDots: 399,
      heightDots: 240,
      sku: barcode,
      name: product.name_en,
      code: barcode,
      price: dec(product.list_price).toFixed(2),
      expiry: ''
    })
    const tspl = tsplLabel({ sku: barcode, code: barcode, price: dec(product.list_price).toFixed(2) })
    this.db
      .prepare(
        `INSERT INTO barcode_labels (id, product_id, symbology, payload, width_mm, height_mm, copies, language, body, created_at)
         VALUES (?, ?, 'ean13', ?, 50, 30, ?, 'zpl', ?, ?)`
      )
      .run(randomUUID(), productId, barcode, copies, zpl, new Date().toISOString())
    await this.hw.label(zpl + '\n' + tspl)
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: `Label sent ×${copies} · ${barcode}` }
  }

  async setSim(sim: EdcSim): Promise<ActionResult> {
    const gate = this.need('edc.settle')
    if (!gate.ok) return gate
    await this.hw.setSim(sim)
    this.hwState.sim = this.hw.getSim()
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: `Terminal training: ${sim}` }
  }

  async flushPrint(): Promise<void> {
    const job = this.db
      .prepare(`SELECT * FROM print_jobs WHERE status IN ('queued','blocked_paper','blocked_cover') ORDER BY created_at LIMIT 1`)
      .get() as Row | undefined
    if (!job) return
    if (job.kind === 'drawer_kick') {
      const result = await this.hw.kick()
      this.db
        .prepare(`UPDATE print_jobs SET status = ?, printed_at = ?, last_error = ?, attempts = attempts + 1 WHERE id = ?`)
        .run(result === 'ok' ? 'printed' : 'queued', result === 'ok' ? new Date().toISOString() : null, result, job.id)
      this.hwState.drawer = result === 'ok' ? 'ready' : 'open-failed'
      return
    }
    const status = await this.hw.printerStatus()
    this.hwState.printer = status
    if (status === 'paper') {
      this.db.prepare(`UPDATE print_jobs SET status = 'blocked_paper', attempts = attempts + 1, last_error = 'paper out' WHERE id = ?`).run(job.id)
      return
    }
    if (status === 'offline') {
      this.db.prepare(`UPDATE print_jobs SET status = 'blocked_cover', attempts = attempts + 1, last_error = 'offline' WHERE id = ?`).run(job.id)
      return
    }
    const payload = job.payload instanceof Uint8Array ? job.payload : new Uint8Array(job.payload)
    const result = await this.hw.print(payload)
    this.db
      .prepare(`UPDATE print_jobs SET status = ?, printed_at = ?, last_error = ?, attempts = attempts + 1 WHERE id = ?`)
      .run(result === 'printed' ? 'printed' : result === 'paper' ? 'blocked_paper' : 'blocked_cover', result === 'printed' ? new Date().toISOString() : null, result, job.id)
  }

  private applyEdc(paymentId: string, key: string, orderId: string, amount: Decimal, res: { status: string; rrn?: string; auth?: string; brand?: string; responseCode: string; responseText: string }): void {
    const at = new Date().toISOString()
    if (res.status === 'approved') {
      const order = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as Row
      tx(this.db, () => {
        this.db
          .prepare(`UPDATE payments SET status = 'approved', rrn = ?, auth_code = ?, brand = ? WHERE id = ?`)
          .run(res.rrn || '', res.auth || '', res.brand || 'CARD', paymentId)
        this.db
          .prepare(`UPDATE terminal_transactions SET status = 'approved', rrn = ?, auth_code = ?, brand = ?, response_code = ?, response_text = ?, resolved_at = ? WHERE idempotency_key = ?`)
          .run(res.rrn || '', res.auth || '', res.brand || '', res.responseCode, res.responseText, at, key)
        if (this.settled(orderId, order.grand_usd)) this.completeOrder(orderId)
      })
      if (this.settled(orderId, order.grand_usd)) {
        if (this.session?.orderId === orderId) this.session.orderId = null
        this.hold = {
          state: 'card',
          until: Date.now() + 3500,
          card: { amountUsd: amount.toFixed(2), phase: 'approved', message: 'Approved' },
          thanks: { change: formatUsd('0'), changeCurrency: 'USD', dwellMs: 4000 }
        }
      }
      return
    }
    const status = res.status === 'declined' ? 'declined' : 'timeout_unknown'
    const payStatus = res.status === 'declined' ? 'declined' : 'unknown'
    this.db
      .prepare(`UPDATE terminal_transactions SET status = ?, response_code = ?, response_text = ?, resolved_at = ? WHERE idempotency_key = ?`)
      .run(status, res.responseCode, res.responseText, at, key)
    this.db.prepare(`UPDATE payments SET status = ? WHERE id = ?`).run(payStatus, paymentId)
    if (res.status !== 'declined') {
      this.hold = {
        state: 'card',
        until: Date.now() + 2500,
        card: { amountUsd: amount.toFixed(2), phase: 'verify', message: 'Verifying payment. Do not charge again.' },
        thanks: { change: '', changeCurrency: 'USD', dwellMs: 1000 }
      }
    }
  }

  private async afterSale(orderId: string, kick: boolean): Promise<void> {
    const doc = this.receiptDoc(orderId, false)
    let bytes = asciiReceipt(doc)
    try {
      const raster = this.rasterize ? await this.rasterize(doc) : null
      if (raster) {
        const rgba = Uint8Array.from(Buffer.from(raster.rgbaBase64, 'base64'))
        bytes = receiptBytes(packMono(raster.width, raster.height, rgba), raster.width, false)
      }
    } catch {
      bytes = asciiReceipt(doc)
    }
    const at = new Date().toISOString()
    this.db
      .prepare(`INSERT INTO print_jobs (id, kind, status, payload, preview_text, ref_id, created_at) VALUES (?, 'receipt', 'queued', ?, ?, ?, ?)`)
      .run(randomUUID(), bytes, previewFromDoc(doc), orderId, at)
    await this.flushPrint()
  }

  private receiptDoc(orderId: string, reprint: boolean): ReceiptDoc {
    const order = this.db.prepare('SELECT o.*, u.display_name AS cashier FROM orders o JOIN users u ON u.id = o.cashier_id WHERE o.id = ?').get(orderId) as Row
    const store = this.db.prepare('SELECT * FROM store WHERE id = ?').get(STORE_ID) as Row
    const lines = this.db.prepare('SELECT * FROM order_lines WHERE order_id = ? ORDER BY line_no').all(orderId) as Row[]
    const payments = this.db.prepare(`SELECT * FROM payments WHERE order_id = ? AND status = 'approved'`).all(orderId) as Row[]
    const change = payments.find((p) => dec(p.change_amount).gt(0))
    const dueKhr = roundKhr100(dec(khrExactFromUsd(order.grand_usd, order.fx_rate)))
    return {
      storeEn: store.name_en,
      storeKm: store.name_km,
      ticketNo: order.ticket_no,
      cashier: order.cashier,
      at: order.completed_at || order.created_at,
      lines: lines.map((l) => ({ nameEn: l.name_en, nameKm: l.name_km, qty: String(Number(l.qty)), total: formatUsd(this.lineNetUsd(l.id, l.extended_usd)) })),
      subtotal: formatUsd(tillTotals(order.subtotal_usd, order.grand_usd).subtotal),
      discount: formatUsd(tillTotals(order.subtotal_usd, order.grand_usd).discount),
      tax: formatUsd(order.tax_usd),
      grand: formatUsd(tillTotals(order.subtotal_usd, order.grand_usd).grand),
      khrCash: formatKhr(dueKhr.toFixed(0)),
      promoKm: Number(order.discount_usd) > 0 ? order.promo_note_km || '' : '',
      promoEn: Number(order.discount_usd) > 0 ? order.promo_note_en || '' : '',
      payments: payments.map((p) => {
        const labels = paymentLabels(p.method, p.tender_currency)
        return {
          label: `${labels.labelEn} ${p.tender_currency}`,
          labelKm: labels.labelKm,
          labelEn: labels.labelEn,
          amount: p.tender_currency === 'KHR' ? formatKhr(p.amount_tendered) : formatUsd(p.amount_tendered)
        }
      }),
      changeLabel: 'Change',
      change: change ? (change.change_currency === 'KHR' ? formatKhr(change.change_amount) : formatUsd(change.change_amount)) : formatUsd('0'),
      reprint
    }
  }

  private completeOrder(orderId: string): void {
    const lines = this.db.prepare('SELECT * FROM order_lines WHERE order_id = ?').all(orderId) as Row[]
    for (const line of lines) this.consume(line.product_id, line.qty, 'sale', 'order_line', line.id)
    this.db.prepare(`UPDATE orders SET status = 'completed', completed_at = ? WHERE id = ?`).run(new Date().toISOString(), orderId)
    this.audit('sale.complete', 'order', orderId, {})
    const ticket = this.db.prepare('SELECT ticket_no FROM orders WHERE id = ?').get(orderId) as { ticket_no: number }
    this.outbox('order', orderId, { id: orderId, ticket: ticket.ticket_no })
  }

  private orderCompleted(orderId: string): boolean {
    const order = this.db.prepare('SELECT status FROM orders WHERE id = ?').get(orderId) as { status: string } | undefined
    return order?.status === 'completed'
  }

  private askPrint(orderId: string, toast: string): ActionResult {
    const order = this.db.prepare('SELECT ticket_no FROM orders WHERE id = ?').get(orderId) as { ticket_no: number }
    return { ok: true, snapshot: this.snapshot(), toast, printAsk: { orderId, ticketNo: order.ticket_no } }
  }

  private async kickDrawer(orderId: string): Promise<void> {
    const at = new Date().toISOString()
    this.db
      .prepare(`INSERT INTO print_jobs (id, kind, status, payload, preview_text, ref_id, created_at) VALUES (?, 'drawer_kick', 'queued', ?, '', ?, ?)`)
      .run(randomUUID(), DRAWER_PIN2, orderId, at)
    await this.flushPrint()
  }

  async printReceipt(orderId: string): Promise<ActionResult> {
    const gate = this.need('sale.create')
    if (!gate.ok) return gate
    if (!this.orderCompleted(orderId)) return { ok: false, error: 'Sale not found' }
    await this.afterSale(orderId, false)
    return { ok: true, snapshot: this.snapshot(), toast: 'Receipt printed' }
  }

  private assertStock(orderId: string): void {
    const lines = this.db.prepare('SELECT product_id, qty, name_en FROM order_lines WHERE order_id = ?').all(orderId) as Row[]
    for (const line of lines) {
      const gate = this.assertCanSell(line.product_id, line.name_en, dec(line.qty), orderId)
      if (!gate.ok) throw new Error(gate.error)
    }
  }

  private assertCanSell(productId: string, nameEn: string, qty: Decimal, orderId: string): ActionResult {
    const available = this.availableToSell(productId, orderId)
    if (available.lte(0)) {
      if (this.pendingOnHand(productId).gt(0) || this.sellableOnHand(productId).lte(0) && this.onHand(productId).gt(0)) {
        return { ok: false, error: `Manager must set selling price: ${nameEn}`, snapshot: this.snapshot() }
      }
      return { ok: false, error: `Out of stock: ${nameEn}`, snapshot: this.snapshot() }
    }
    if (qty.gt(available)) return { ok: false, error: `Not enough stock: ${nameEn} (${String(Number(fixed(available, 3)))} left)`, snapshot: this.snapshot() }
    return { ok: true, snapshot: this.snapshot() }
  }

  private availableToSell(productId: string, exceptOrderId?: string): Decimal {
    return this.sellableOnHand(productId).minus(this.reserved(productId, exceptOrderId))
  }

  private reserved(productId: string, exceptOrderId?: string): Decimal {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(CAST(l.qty AS REAL)), 0) AS n
         FROM order_lines l
         JOIN orders o ON o.id = l.order_id
         WHERE l.product_id = ? AND o.status IN ('open', 'parked') AND o.id != ?`
      )
      .get(productId, exceptOrderId || '') as { n: number }
    return dec(row.n)
  }

  private findProductByCode(code: string): Row | undefined {
    const value = code.trim()
    if (!value) return undefined
    return this.db
      .prepare(
        `SELECT p.* FROM products p
         LEFT JOIN product_barcodes b ON b.product_id = p.id
         WHERE p.active = 1 AND (b.barcode = ? OR upper(p.sku) = upper(?))
         LIMIT 1`
      )
      .get(value, value) as Row | undefined
  }

  private nextBarcode(): string {
    for (let i = 0; i < 30; i++) {
      const base = `20${String(Date.now() + i).slice(-10)}`.padStart(12, '0').slice(0, 12)
      let sum = 0
      for (let n = 0; n < 12; n++) sum += Number(base[n]) * (n % 2 === 0 ? 1 : 3)
      const code = base + String((10 - (sum % 10)) % 10)
      const taken = this.db.prepare('SELECT barcode FROM product_barcodes WHERE barcode = ?').get(code)
        || this.db.prepare('SELECT id FROM products WHERE sku = ?').get(code)
      if (!taken) return code
    }
    const digits = randomUUID().replace(/\D/g, '').padEnd(10, '0').slice(0, 10)
    const base = `20${digits}`
    let sum = 0
    for (let n = 0; n < 12; n++) sum += Number(base[n]) * (n % 2 === 0 ? 1 : 3)
    return base + String((10 - (sum % 10)) % 10)
  }

  private nextLot(productId: string, sku: string): string {
    const rows = this.db.prepare('SELECT batch_code FROM inventory_batches WHERE product_id = ?').all(productId) as { batch_code: string | null }[]
    const used = new Set(rows.map((row) => row.batch_code || ''))
    let n = rows.length + 1
    let lot = `${sku}-L${String(n).padStart(3, '0')}`
    while (used.has(lot)) {
      n += 1
      lot = `${sku}-L${String(n).padStart(3, '0')}`
    }
    return lot
  }

  private consume(productId: string, qtyRaw: string, type: string, refType: string, refId: string): void {
    let left = dec(qtyRaw)
    const saleOnly = type === 'sale'
    if ((saleOnly ? this.sellableOnHand(productId) : this.onHand(productId)).lt(left)) throw new Error('Not enough stock')
    const batches = this.db
      .prepare(
        saleOnly
          ? `SELECT id, unit_cost_usd FROM inventory_batches WHERE product_id = ? AND status = 'active' AND price_status = 'approved' ORDER BY (expiry_date IS NULL), expiry_date, received_at`
          : `SELECT id, unit_cost_usd FROM inventory_batches WHERE product_id = ? AND status = 'active' ORDER BY (expiry_date IS NULL), expiry_date, received_at`
      )
      .all(productId) as Row[]
    for (const batch of batches) {
      if (left.lte(0)) break
      const have = this.batchOnHand(batch.id)
      const take = Decimal.min(have, left)
      if (take.lte(0)) continue
      this.movement({
        productId,
        batchId: batch.id,
        type,
        qty: fixed(take.neg(), 3),
        cost: batch.unit_cost_usd,
        refType,
        refId,
        key: randomUUID()
      })
      left = left.minus(take)
    }
    if (left.gt(0)) throw new Error('Not enough stock')
  }

  private reverseLine(lineId: string): void {
    const moves = this.db.prepare(`SELECT * FROM stock_movements WHERE ref_type = 'order_line' AND ref_id = ? AND movement_type = 'sale'`).all(lineId) as Row[]
    for (const move of moves) {
      this.movement({
        productId: move.product_id,
        batchId: move.batch_id,
        type: 'sale_reversal',
        qty: fixed(dec(move.qty).abs(), 3),
        cost: move.unit_cost_usd,
        refType: 'order_line',
        refId: lineId,
        key: randomUUID()
      })
    }
  }

  private movement(input: { productId: string; batchId: string | null; type: string; qty: string; cost: string | null; refType: string; refId: string; key: string }): void {
    this.db
      .prepare(
        `INSERT INTO stock_movements (id, product_id, batch_id, movement_type, qty, unit_cost_usd, ref_type, ref_id, idempotency_key, occurred_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(randomUUID(), input.productId, input.batchId, input.type, input.qty, input.cost, input.refType, input.refId, input.key, new Date().toISOString(), this.session?.userId || 'system')
  }

  private onHand(productId: string): Decimal {
    const rows = this.db.prepare('SELECT qty FROM stock_movements WHERE product_id = ?').all(productId) as { qty: string }[]
    return rows.reduce((sum, row) => sum.plus(row.qty), dec(0))
  }

  private batchOnHand(batchId: string): Decimal {
    const rows = this.db.prepare('SELECT qty FROM stock_movements WHERE batch_id = ?').all(batchId) as { qty: string }[]
    return rows.reduce((sum, row) => sum.plus(row.qty), dec(0))
  }

  private writeLine(lineId: string, product: Row, qty: Decimal, ageOk: boolean): void {
    const extended = qty.mul(dec(product.list_price))
    const tax = taxInclusive(fixed(extended, 4), product.tax_rate)
    this.db
      .prepare(`UPDATE order_lines SET qty = ?, extended_usd = ?, tax_usd = ?, age_verified = ? WHERE id = ?`)
      .run(fixed(qty, 3), fixed(extended, 4), tax, ageOk ? 1 : 0, lineId)
  }

  private recompute(orderId: string): void {
    const lines = this.db.prepare('SELECT * FROM order_lines WHERE order_id = ?').all(orderId) as Row[]
    const subtotal = lines.reduce<Decimal>((sum, line) => sum.plus(String(line.extended_usd)), dec(0))
    const tax = lines.reduce<Decimal>((sum, line) => sum.plus(String(line.tax_usd)), dec(0))
    const promo = this.promoFor(lines)
    const item = this.itemDiscountFor(lines)
    let discount = dec(promo.usd).plus(item.usd)
    if (discount.gt(subtotal)) discount = subtotal
    const internal = subtotal.minus(discount)
    const noteEn = [item.en, promo.en].filter(Boolean).join(' · ') || null
    const noteKm = [item.km, promo.km].filter(Boolean).join(' · ') || null
    this.db
      .prepare(
        `UPDATE orders SET subtotal_usd = ?, tax_usd = ?, discount_usd = ?, internal_usd = ?, grand_usd = ?, promo_note_en = ?, promo_note_km = ? WHERE id = ?`
      )
      .run(fixed(subtotal, 4), fixed(tax, 4), fixed(discount, 4), fixed(internal, 4), grandUsd(fixed(internal, 4)), noteEn, noteKm, orderId)
    this.finishCoveredSale(orderId)
  }

  private itemDiscountFor(lines: Row[]): { usd: string; en: string | null; km: string | null } {
    let total = dec(0)
    const namesEn: string[] = []
    const namesKm: string[] = []
    for (const line of lines) {
      const product = this.db.prepare('SELECT * FROM products WHERE id = ?').get(line.product_id) as Row | undefined
      if (!product) continue
      const each = unitDiscount(product)
      if (each.lte(0)) continue
      total = total.plus(each.mul(String(line.qty)))
      namesEn.push(product.name_en)
      namesKm.push(product.name_km)
    }
    if (total.lte(0)) return { usd: '0.0000', en: null, km: null }
    return {
      usd: fixed(total, 4),
      en: `Item discount: ${namesEn.join(', ')}`,
      km: `បញ្ចុះទំនិញ៖ ${namesKm.join(', ')}`
    }
  }

  listPromotions(): ActionResult<PromotionRow[]> {
    const gate = this.need('promo.manage')
    if (!gate.ok) return gate
    const rows = this.db.prepare('SELECT id, name_en, name_km, sku, buy_qty, save_usd, active FROM promotions ORDER BY active DESC, name_en').all() as Row[]
    return {
      ok: true,
      snapshot: this.snapshot(),
      data: rows.map((row) => ({
        id: String(row.id),
        nameEn: String(row.name_en),
        nameKm: String(row.name_km),
        sku: String(row.sku),
        buyQty: String(row.buy_qty),
        saveUsd: fixed(dec(row.save_usd), 2),
        active: Number(row.active) === 1
      }))
    }
  }

  savePromotion(input: { id?: string; sku: string; buyQty: string; saveUsd: string; nameEn: string; nameKm: string; active?: boolean }): ActionResult {
    const gate = this.need('promo.manage')
    if (!gate.ok) return gate
    const code = input.sku.trim()
    const product = this.findProductByCode(code) as Row | undefined
    if (!product) return { ok: false, error: 'Choose a product for this promotion' }
    const sku = String(product.sku)
    const buyQty = dec(input.buyQty || '0')
    const saveUsd = dec(input.saveUsd || '0')
    if (buyQty.lt(1) || !buyQty.isInteger()) return { ok: false, error: 'Buy quantity must be a whole number of 1 or more' }
    if (saveUsd.lte(0)) return { ok: false, error: 'Save amount must be greater than 0' }
    const nameEn = input.nameEn.trim() || `${buyQty.toFixed(0)} ${product.name_en} save $${fixed(saveUsd, 2)}`
    const nameKm = input.nameKm.trim() || `${product.name_km} ${buyQty.toFixed(0)} បញ្ចុះ $${fixed(saveUsd, 2)}`
    const active = input.active === false ? 0 : 1
    const id = input.id?.trim() || randomUUID()
    const existing = this.db.prepare('SELECT id FROM promotions WHERE id = ?').get(id) as { id: string } | undefined
    if (existing) {
      this.db
        .prepare('UPDATE promotions SET name_en = ?, name_km = ?, sku = ?, buy_qty = ?, save_usd = ?, active = ? WHERE id = ?')
        .run(nameEn, nameKm, sku, buyQty.toFixed(0), fixed(saveUsd, 4), active, id)
    } else {
      this.db
        .prepare('INSERT INTO promotions (id, name_en, name_km, sku, buy_qty, save_usd, active) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, nameEn, nameKm, sku, buyQty.toFixed(0), fixed(saveUsd, 4), active)
    }
    this.audit('promo.save', 'promotion', id, { sku, buyQty: buyQty.toFixed(0), saveUsd: fixed(saveUsd, 4), active })
    this.recomputeOpenOrders()
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: existing ? 'Promotion updated' : 'Promotion saved' }
  }

  setPromotionActive(id: string, active: boolean): ActionResult {
    const gate = this.need('promo.manage')
    if (!gate.ok) return gate
    const row = this.db.prepare('SELECT id FROM promotions WHERE id = ?').get(id) as { id: string } | undefined
    if (!row) return { ok: false, error: 'Unknown promotion' }
    this.db.prepare('UPDATE promotions SET active = ? WHERE id = ?').run(active ? 1 : 0, id)
    this.audit('promo.active', 'promotion', id, { active })
    this.recomputeOpenOrders()
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: active ? 'Promotion is on' : 'Promotion is off' }
  }

  setItemDiscount(productId: string, kind: string, value: string): ActionResult {
    const gate = this.need('product.discount')
    if (!gate.ok) return gate
    const product = this.db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(productId) as Row | undefined
    if (!product) return { ok: false, error: 'Unknown product' }
    const nextKind = kind === 'percent' || kind === 'amount' ? kind : 'none'
    const amount = dec(value || '0')
    if (nextKind !== 'none' && amount.lte(0)) return { ok: false, error: 'Discount must be greater than 0' }
    if (nextKind === 'percent' && amount.gt(100)) return { ok: false, error: 'Percent discount cannot be more than 100' }
    if (nextKind === 'amount' && amount.gt(dec(product.list_price))) return { ok: false, error: 'Discount cannot be more than the selling price' }
    const stored = nextKind === 'none' ? '0' : fixed(amount, 4)
    this.db.prepare('UPDATE products SET discount_kind = ?, discount_value = ? WHERE id = ?').run(nextKind, stored, productId)
    this.audit('product.discount', 'product', productId, { kind: nextKind, value: stored })
    const open = this.db
      .prepare(
        `SELECT DISTINCT o.id FROM orders o JOIN order_lines l ON l.order_id = o.id
         WHERE l.product_id = ? AND o.status IN ('open', 'tendering')`
      )
      .all(productId) as { id: string }[]
    for (const order of open) this.recompute(order.id)
    this.bump()
    return {
      ok: true,
      snapshot: this.snapshot(),
      toast: nextKind === 'none' ? 'Item discount cleared' : 'Item discount saved'
    }
  }

  private promoFor(lines: Row[]): { usd: string; en: string | null; km: string | null } {
    const promos = this.db.prepare('SELECT * FROM promotions WHERE active = 1').all() as Row[]
    let total = dec(0)
    let en: string | null = null
    let km: string | null = null
    const notesEn: string[] = []
    const notesKm: string[] = []
    for (const promo of promos) {
      const qty = lines.filter((l) => l.sku === promo.sku).reduce<Decimal>((sum, line) => sum.plus(String(line.qty)), dec(0))
      const pairs = qty.div(promo.buy_qty).floor()
      if (pairs.gt(0)) {
        total = total.plus(pairs.mul(promo.save_usd))
        notesEn.push(String(promo.name_en))
        notesKm.push(String(promo.name_km))
      }
    }
    for (const plugin of this.promotionPlugins) {
      const extra = plugin.apply(lines.map((line) => ({ sku: line.sku, qty: line.qty, extendedUsd: line.extended_usd })))
      if (!extra) continue
      total = total.plus(extra.discountUsd)
      notesEn.push(extra.noteEn)
      notesKm.push(extra.noteKm)
    }
    en = notesEn.join(' · ') || null
    km = notesKm.join(' · ') || null
    return { usd: fixed(total, 4), en, km }
  }

  private runningPromos(): { en: string; km: string }[] {
    const rows = this.db.prepare('SELECT name_en, name_km FROM promotions WHERE active = 1 ORDER BY name_en').all() as Row[]
    const list = rows.map((row) => ({ en: String(row.name_en), km: String(row.name_km) }))
    for (const plugin of this.promotionPlugins) {
      if (plugin.noteEn || plugin.noteKm) list.push({ en: plugin.noteEn || plugin.noteKm || '', km: plugin.noteKm || plugin.noteEn || '' })
    }
    return list
  }

  private recomputeOpenOrders(): void {
    const open = this.db.prepare(`SELECT id FROM orders WHERE status IN ('open', 'tendering')`).all() as { id: string }[]
    for (const order of open) this.recompute(order.id)
  }

  private liveOrder(): OrderView | null {
    if (this.session?.orderId) {
      const current = this.orderView(this.session.orderId)
      if (current) return current
    }
    const shift = this.db.prepare(`SELECT id FROM shifts WHERE terminal_id = ? AND status = 'open'`).get(TERMINAL_ID) as { id: string } | undefined
    if (!shift) return null
    const order = this.db
      .prepare(`SELECT id FROM orders WHERE shift_id = ? AND kind = 'sale' AND status IN ('open','tendering') ORDER BY created_at DESC LIMIT 1`)
      .get(shift.id) as { id: string } | undefined
    return order ? this.orderView(order.id) : null
  }

  private ensureOrder(): Row {
    if (!this.session?.shiftId) throw new Error('Open a shift first')
    if (this.session.orderId) {
      const current = this.db.prepare(`SELECT * FROM orders WHERE id = ? AND status IN ('open','tendering')`).get(this.session.orderId) as Row | undefined
      if (current) return current
    }
    const fx = (this.db.prepare('SELECT fx_rate FROM store WHERE id = ?').get(STORE_ID) as Row).fx_rate
    const id = randomUUID()
    const at = new Date().toISOString()
    const ticket = this.nextTicket()
    this.db
      .prepare(
        `INSERT INTO orders (id, ticket_no, shift_id, kind, status, cashier_id, fx_rate, idempotency_key, device_created_at, created_at)
         VALUES (?, ?, ?, 'sale', 'open', ?, ?, ?, ?, ?)`
      )
      .run(id, ticket, this.session.shiftId, this.session.userId, fx, randomUUID(), at, at)
    this.session.orderId = id
    return this.db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as Row
  }

  private nextTicket(): number {
    this.db.prepare(`UPDATE counters SET value = value + 1 WHERE name = 'ticket'`).run()
    return (this.db.prepare(`SELECT value FROM counters WHERE name = 'ticket'`).get() as { value: number }).value
  }

  private orderView(orderId: string): OrderView | null {
    const order = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as Row | undefined
    if (!order || order.status === 'voided' || order.status === 'completed') return null
    const lines = this.db.prepare('SELECT * FROM order_lines WHERE order_id = ? ORDER BY line_no').all(orderId) as Row[]
    const due = this.dueUsd(orderId, order.grand_usd)
    const exact = khrExactFromUsd(due, order.fx_rate)
    const shown = tillTotals(order.subtotal_usd, order.grand_usd)
    return {
      id: order.id,
      ticketNo: order.ticket_no,
      status: order.status,
      lines: lines.map((l) => ({
        id: l.id,
        productId: l.product_id,
        sku: l.sku,
        nameEn: l.name_en,
        nameKm: l.name_km,
        qty: String(Number(l.qty)),
        unitPrice: l.unit_price,
        extendedUsd: l.extended_usd,
        ageVerified: l.age_verified === 1
      })),
      subtotalUsd: shown.subtotal,
      taxUsd: order.tax_usd,
      discountUsd: shown.discount,
      grandUsd: shown.grand,
      dueUsd: due,
      dueKhrExact: exact,
      dueKhrCash: fixed(roundKhr100(dec(exact)), 0),
      promoNoteEn: order.promo_note_en,
      promoNoteKm: order.promo_note_km
    }
  }

  private dueUsd(orderId: string, grand: string): string {
    return appliedRemaining(fixed(dec(grand), 4), this.approvedApplied(orderId))
  }

  private lineNetUsd(lineId: string, fallback: string): string {
    const line = this.db.prepare('SELECT * FROM order_lines WHERE id = ?').get(lineId) as Row | undefined
    if (!line) return fallback
    const product = this.db.prepare('SELECT * FROM products WHERE id = ?').get(line.product_id) as Row | undefined
    if (!product) return fallback
    return fixed(dec(line.qty).mul(dec(product.list_price).minus(unitDiscount(product))), 4)
  }

  private finishCoveredSale(orderId?: string): boolean {
    const id = orderId || this.session?.orderId
    if (!id) return false
    const order = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as Row | undefined
    if (!order || (order.status !== 'open' && order.status !== 'tendering')) return false
    if (dec(this.approvedApplied(id)).lte(0)) return false
    if (!this.settled(id, order.grand_usd)) return false
    const change = this.applyOverpayChange(order)
    this.completeOrder(id)
    if (this.session?.orderId === id) this.session.orderId = null
    this.abaWait = null
    this.hold = {
      state: 'cash',
      until: Date.now() + 6000,
      cash: {
        tendered: change.tendered,
        tenderCurrency: change.currency,
        change: change.amount,
        changeCurrency: change.currency,
        dueKhrCash: change.dueKhrCash
      },
      thanks: {
        change: change.currency === 'KHR' ? formatKhr(change.amount) : formatUsd(change.amount),
        changeCurrency: change.currency,
        dwellMs: 4000
      }
    }
    void this.kickDrawer(id)
    this.pendingPrint = { orderId: id, ticketNo: order.ticket_no }
    this.bump()
    return true
  }

  private applyOverpayChange(order: Row): { amount: string; currency: Currency; tendered: string; dueKhrCash: string } {
    const payments = this.db
      .prepare(`SELECT * FROM payments WHERE order_id = ? AND direction = 'in' AND status = 'approved' ORDER BY created_at`)
      .all(order.id) as Row[]
    const last = payments[payments.length - 1]
    const dueKhrCash = fixed(roundKhr100(dec(khrExactFromUsd(order.grand_usd, order.fx_rate))), 0)
    const applied = dec(this.approvedApplied(order.id))
    const over = applied.minus(order.grand_usd)
    if (!last || over.lte(0)) {
      return {
        amount: last?.change_amount || '0',
        currency: last?.change_currency === 'KHR' ? 'KHR' : 'USD',
        tendered: last?.amount_tendered || '0',
        dueKhrCash
      }
    }
    const khrOnly = payments.every((payment) => payment.method === 'cash' && payment.tender_currency === 'KHR')
    let changeAmount = '0.00'
    let changeCurrency: Currency = 'USD'
    if (khrOnly) {
      const tendered = payments.reduce<Decimal>((sum, payment) => sum.plus(String(payment.amount_tendered)), dec(0))
      const already = payments.reduce<Decimal>((sum, payment) => sum.plus(String(payment.change_amount || 0)), dec(0))
      changeAmount = fixed(tendered.minus(dueKhrCash).minus(already), 0)
      changeCurrency = 'KHR'
    } else if (last.tender_currency === 'KHR') {
      changeAmount = fixed(roundKhr100(over.mul(order.fx_rate)), 0)
      changeCurrency = 'KHR'
    } else {
      changeAmount = fixed(over, 2)
      changeCurrency = 'USD'
    }
    if (dec(changeAmount).lt(0)) changeAmount = changeCurrency === 'KHR' ? '0' : '0.00'
    const nextApplied = dec(last.amount_applied_usd).minus(over)
    this.db
      .prepare(`UPDATE payments SET amount_applied_usd = ?, change_amount = ?, change_currency = ? WHERE id = ?`)
      .run(fixed(nextApplied.lt(0) ? dec(0) : nextApplied, 4), changeAmount, changeCurrency, last.id)
    return { amount: changeAmount, currency: changeCurrency, tendered: String(last.amount_tendered), dueKhrCash }
  }

  private approvedApplied(orderId: string): string {
    const rows = this.db
      .prepare(`SELECT direction, amount_applied_usd FROM payments WHERE order_id = ? AND status = 'approved'`)
      .all(orderId) as Row[]
    const net = rows.reduce<Decimal>((sum, row) => (row.direction === 'out' ? sum.minus(String(row.amount_applied_usd)) : sum.plus(String(row.amount_applied_usd))), dec(0))
    return fixed(net, 4)
  }

  private settled(orderId: string, grand: string): boolean {
    return dec(this.approvedApplied(orderId)).toDecimalPlaces(2).gte(dec(grand).toDecimalPlaces(2)) && dec(grand).gte(0)
  }

  private currentOrder(): Row | null {
    if (!this.session?.orderId) return null
    return (this.db.prepare('SELECT * FROM orders WHERE id = ?').get(this.session.orderId) as Row) ?? null
  }

  private withOrder(fn: (order: Row) => ActionResult): ActionResult {
    try {
      const order = this.currentOrder()
      if (!order) return { ok: false, error: 'No sale' }
      if (!order.lines && this.db.prepare('SELECT COUNT(*) AS n FROM order_lines WHERE order_id = ?').get(order.id) && false) return { ok: false, error: 'No sale' }
      const n = (this.db.prepare('SELECT COUNT(*) AS n FROM order_lines WHERE order_id = ?').get(order.id) as { n: number }).n
      if (n === 0) return { ok: false, error: 'Add an item first', snapshot: this.snapshot() }
      return fn(order)
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Tender failed', snapshot: this.snapshot() }
    }
  }

  private paymentByKey(key: string): Row | undefined {
    return this.db.prepare('SELECT * FROM payments WHERE idempotency_key = ?').get(key) as Row | undefined
  }

  private insertCardPayment(input: { paymentId: string; order: Row; amount: string; key: string; status: string; rrn: string; auth: string; brand: string }): void {
    this.db
      .prepare(
        `INSERT INTO payments (id, order_id, method, direction, status, tender_currency, amount_tendered, amount_applied_usd,
         change_amount, rounding_variance_khr, fx_rate, idempotency_key, rrn, auth_code, brand, created_at)
         VALUES (?, ?, 'card', 'in', ?, 'USD', ?, ?, '0', '0', ?, ?, ?, ?, ?, ?)`
      )
      .run(input.paymentId, input.order.id, input.status, input.amount, input.amount, input.order.fx_rate, input.key, input.rrn, input.auth, input.brand, new Date().toISOString())
  }

  private insertTxn(input: { paymentId: string; key: string; command: string; status: string; amountMinor: number; currency: string; rrn?: string; auth?: string; brand?: string; responseCode: string; responseText: string }): void {
    this.db
      .prepare(
        `INSERT INTO terminal_transactions (id, terminal_id, payment_id, command, status, idempotency_key, amount_minor, currency, rrn, auth_code, brand, response_code, response_text, sent_at, resolved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        randomUUID(),
        TERMINAL_ID,
        input.paymentId,
        input.command,
        input.status,
        input.key,
        input.amountMinor,
        input.currency,
        input.rrn || null,
        input.auth || null,
        input.brand || null,
        input.responseCode,
        input.responseText,
        new Date().toISOString(),
        input.status === 'approved' ? new Date().toISOString() : null
      )
  }

  private expectedCash(shiftId: string): { usd: string; khr: string } {
    const shift = this.db.prepare('SELECT * FROM shifts WHERE id = ?').get(shiftId) as Row
    const rows = this.db
      .prepare(
        `SELECT p.* FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.shift_id = ? AND p.status = 'approved' AND p.method = 'cash'`
      )
      .all(shiftId) as Row[]
    let usd = dec(shift.opening_float_usd)
    let khr = dec(shift.opening_float_khr)
    for (const row of rows) {
      const sign = row.direction === 'out' ? -1 : 1
      if (row.tender_currency === 'USD') usd = usd.plus(dec(row.amount_tendered).mul(sign))
      if (row.tender_currency === 'KHR') khr = khr.plus(dec(row.amount_tendered).mul(sign))
      if (row.change_currency === 'USD') usd = usd.minus(dec(row.change_amount))
      if (row.change_currency === 'KHR') khr = khr.minus(dec(row.change_amount))
    }
    return { usd: fixed(usd, 4), khr: fixed(khr, 0) }
  }

  private parked(): Snapshot['parked'] {
    return (this.db
      .prepare(
        `SELECT o.id, o.park_label, o.grand_usd,
          (SELECT COUNT(*) FROM order_lines l WHERE l.order_id = o.id) AS lines,
          (SELECT GROUP_CONCAT(l.name_en, ', ') FROM order_lines l WHERE l.order_id = o.id) AS names_en,
          (SELECT GROUP_CONCAT(l.name_km, ', ') FROM order_lines l WHERE l.order_id = o.id) AS names_km
         FROM orders o JOIN shifts s ON s.id = o.shift_id
         WHERE s.terminal_id = ? AND o.status = 'parked' ORDER BY o.created_at`
      )
      .all(TERMINAL_ID) as Row[]).map((r) => ({
        id: r.id,
        label: r.park_label || 'Held',
        grandUsd: r.grand_usd,
        lines: r.lines,
        namesEn: r.names_en || '',
        namesKm: r.names_km || ''
      }))
  }

  private canCoverShift(): boolean {
    return Boolean(this.session?.perms.includes('shift.view_variance'))
  }

  private refreshSessionUser(): void {
    if (!this.session) return
    const user = this.db.prepare('SELECT id, display_name, role_id, active FROM users WHERE id = ?').get(this.session.userId) as
      | { id: string; display_name: string; role_id: string; active: number }
      | undefined
    if (!user || user.active !== 1) {
      this.session = null
      return
    }
    const perms = (
      this.db.prepare(
        `SELECT rp.perm FROM user_store_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id WHERE ur.user_id = ?`
      ).all(user.id) as { perm: string }[]
    ).map((p) => p.perm)
    this.session = { ...this.session, name: user.display_name, role: user.role_id, perms }
  }

  private activeAdminCount(): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role_id = 'admin' AND active = 1`).get() as { n: number }).n
  }

  private openShiftRow(): { id: string; cashier_id: string; cashier_name: string; shift_no: number | null } | undefined {
    return this.db.prepare(
      `SELECT s.id, s.cashier_id, u.display_name AS cashier_name, u.shift_no AS shift_no
       FROM shifts s JOIN users u ON u.id = s.cashier_id
       WHERE s.terminal_id = ? AND s.status = 'open' ORDER BY s.opened_at DESC`
    ).get(TERMINAL_ID) as { id: string; cashier_id: string; cashier_name: string; shift_no: number | null } | undefined
  }

  private syncSessionShift(): void {
    if (!this.session) return
    const open = this.openShiftRow()
    if (!open) this.session.shiftId = null
    else if (open.cashier_id === this.session.userId || this.canCoverShift()) this.session.shiftId = open.id
    else this.session.shiftId = null
    if (!this.session.shiftId) this.session.orderId = null
    if (!this.session.orderId) return
    const order = this.db.prepare(`SELECT shift_id, status FROM orders WHERE id = ?`).get(this.session.orderId) as { shift_id: string; status: string } | undefined
    if (!order || order.status === 'voided' || order.status === 'completed' || order.status === 'parked') this.session.orderId = null
  }

  private lowStock(): Snapshot['lowStock'] {
    return (this.db
      .prepare(
        `SELECT p.sku, p.name_en,
          COALESCE((SELECT SUM(CAST(qty AS REAL)) FROM stock_movements m WHERE m.product_id = p.id), 0) AS qty,
          p.reorder_point
         FROM products p WHERE p.active = 1`
      )
      .all() as Row[])
      .filter((r) => dec(r.qty).lte(dec(r.reorder_point)))
      .slice(0, 6)
      .map((r) => ({ sku: r.sku, nameEn: r.name_en, qty: String(r.qty) }))
  }

  private recovery(): Snapshot['recovery'] {
    if (!this.session?.shiftId) return null
    const row = this.db
      .prepare(
        `SELECT p.id, p.amount_applied_usd, p.status FROM payments p
         JOIN orders o ON o.id = p.order_id
         WHERE o.shift_id = ? AND p.status = 'unknown' ORDER BY p.created_at DESC LIMIT 1`
      )
      .get(this.session.shiftId) as Row | undefined
    return row ? { paymentId: row.id, amountUsd: row.amount_applied_usd, status: row.status } : null
  }

  private need(perm: string): ActionResult {
    this.refreshSessionUser()
    if (!this.session) return { ok: false, error: 'Sign in first', code: 'AUTH' }
    if (!this.session.perms.includes(perm)) return { ok: false, error: 'Not allowed for this role', code: 'FORBIDDEN', snapshot: this.snapshot() }
    return { ok: true, snapshot: this.snapshot() }
  }

  private importInventorySheet(table: string[][]): ActionResult<{ imported: number; errors: string[] }> {
    const headers = table[0].map((cell) => cell.trim().toLowerCase())
    const col = (...names: string[]) => headers.findIndex((header) => names.includes(header))
    const nameCol = col('item name', 'name', 'product')
    const categoryCol = col('category')
    const qtyCol = col('current stock', 'stock', 'quantity', 'qty')
    const unitCol = col('unit')
    const minCol = col('min stock', 'min', 'reorder point')
    const costCol = col('unit purchase price', 'purchase price', 'unit cost')
    const priceCol = col('selling price', 'sell price', 'price')
    const canPrice = Boolean(this.session?.perms.includes('product.price'))
    if (nameCol < 0 || qtyCol < 0) {
      return { ok: false, error: 'Excel needs columns: Item Name, Current Stock', snapshot: this.snapshot() }
    }
    const grouped = new Map<string, { name: string; category: string; unit: string; qty: Decimal; cost: string; reorder: string; price: string }>()
    table.slice(1).forEach((row) => {
      const name = String(row[nameCol] || '').trim()
      if (!name) return
      const category = categoryCol >= 0 ? String(row[categoryCol] || '').trim() || 'Grocery' : 'Grocery'
      const unit = unitCol >= 0 ? String(row[unitCol] || '').trim() || 'ea' : 'ea'
      const qty = dec(String(row[qtyCol] || '0').replace(/,/g, '') || '0')
      const key = `${name.toLowerCase()}|${category.toLowerCase()}|${unit.toLowerCase()}`
      const current = grouped.get(key)
      const addQty = qty.gt(0) ? qty : dec(0)
      const price = canPrice && priceCol >= 0 ? parseUsd(String(row[priceCol] || '')) : ''
      if (!current) {
        grouped.set(key, {
          name,
          category,
          unit,
          qty: addQty,
          cost: costCol >= 0 ? parseUsd(String(row[costCol] || '0')) : '0',
          reorder: minCol >= 0 ? String(row[minCol] || '0').trim() || '0' : '0',
          price
        })
        return
      }
      current.qty = current.qty.plus(addQty)
      if (costCol >= 0 && parseUsd(String(row[costCol] || '0')) !== '0') current.cost = parseUsd(String(row[costCol] || '0'))
      if (canPrice && price && dec(price).gt(0)) current.price = price
    })
    if (!grouped.size) return { ok: false, error: 'No stock rows to import', snapshot: this.snapshot() }
    let imported = 0
    let waiting = 0
    tx(this.db, () => {
      for (const item of grouped.values()) {
        const existing = this.findProductByName(item.name, item.category, item.unit)
        const productId = existing?.id || this.createImportedProduct(item)
        if (existing) {
          this.db.prepare('UPDATE products SET category = ?, unit = ?, reorder_point = ? WHERE id = ?').run(item.category, item.unit, item.reorder, productId)
        }
        const approvePrice = canPrice && dec(item.price || '0').gt(0)
        if (item.qty.gt(0)) {
          const product = this.db.prepare('SELECT sku FROM products WHERE id = ?').get(productId) as { sku: string }
          this.postReceipt({
            productId,
            sku: product.sku,
            qty: item.qty,
            cost: item.cost,
            price: approvePrice ? item.price : '',
            expiry: '',
            supplierId: existing?.supplier_id || '',
            approvePrice
          })
        } else if (approvePrice) {
          this.db.prepare('UPDATE products SET list_price = ? WHERE id = ?').run(fixed(dec(item.price), 4), productId)
        }
        if (approvePrice) {
          this.db.prepare(`UPDATE inventory_batches SET sell_price_usd = ?, price_status = 'approved' WHERE product_id = ? AND price_status = 'pending'`).run(fixed(dec(item.price), 4), productId)
        } else if (item.qty.gt(0) || !existing) {
          waiting += 1
        }
        imported += 1
      }
    })
    this.audit('stock.import', 'product', '', { imported, source: 'inventory-sheet' })
    this.bump()
    return {
      ok: true,
      snapshot: this.snapshot(),
      toast: waiting
        ? `Imported ${imported} items · waiting for manager selling price`
        : `Imported ${imported} items`,
      data: { imported, errors: [] }
    }
  }

  private createImportedProduct(item: { name: string; category: string; unit: string; reorder: string }): string {
    const id = randomUUID()
    const barcode = this.nextBarcode()
    this.db
      .prepare(
        `INSERT INTO products (id, sku, name_en, name_km, category, unit, list_price, tax_rate, min_age, reorder_point, price_currency, supplier_id)
         VALUES (?, ?, ?, ?, ?, ?, '0.0000', '0', NULL, ?, 'USD', NULL)`
      )
      .run(id, barcode, item.name, item.name, item.category, item.unit, item.reorder || '0')
    this.db.prepare('INSERT INTO product_barcodes (barcode, product_id, symbology) VALUES (?, ?, ?)').run(barcode, id, 'ean13')
    return id
  }

  private findProductByName(name: string, category: string, unit: string): { id: string; sku: string; supplier_id: string | null } | undefined {
    return this.db
      .prepare(
        `SELECT id, sku, supplier_id FROM products
         WHERE active = 1 AND (name_en = ? OR name_km = ?) AND category = ? AND unit = ?
         LIMIT 1`
      )
      .get(name, name, category, unit) as { id: string; sku: string; supplier_id: string | null } | undefined
  }

  private postReceipt(input: {
    productId: string
    sku: string
    qty: Decimal
    cost: string
    price: string
    expiry: string
    supplierId: string
    approvePrice: boolean
  }): { batchId: string; lot: string } {
    const batchId = randomUUID()
    const lot = this.nextLot(input.productId, input.sku)
    const at = new Date().toISOString()
    const sellPrice = input.approvePrice ? fixed(dec(input.price || '0'), 4) : null
    this.db
      .prepare(
        `INSERT INTO inventory_batches (id, product_id, batch_code, expiry_date, unit_cost_usd, sell_price_usd, received_at, supplier_id, price_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(batchId, input.productId, lot, input.expiry || null, fixed(dec(input.cost || '0'), 4), sellPrice, at, input.supplierId || null, input.approvePrice ? 'approved' : 'pending')
    if (input.approvePrice && input.supplierId) {
      this.db.prepare('UPDATE products SET list_price = ?, supplier_id = ? WHERE id = ?').run(sellPrice, input.supplierId, input.productId)
    } else if (input.approvePrice) {
      this.db.prepare('UPDATE products SET list_price = ? WHERE id = ?').run(sellPrice, input.productId)
    } else if (input.supplierId) {
      this.db.prepare('UPDATE products SET supplier_id = ? WHERE id = ?').run(input.supplierId, input.productId)
    }
    this.movement({
      productId: input.productId,
      batchId,
      type: 'grn',
      qty: fixed(input.qty, 3),
      cost: fixed(dec(input.cost || '0'), 4),
      refType: 'grn',
      refId: batchId,
      key: randomUUID()
    })
    return { batchId, lot }
  }

  private sellableOnHand(productId: string): Decimal {
    const batches = this.db
      .prepare(`SELECT id FROM inventory_batches WHERE product_id = ? AND status = 'active' AND COALESCE(price_status, 'approved') = 'approved'`)
      .all(productId) as { id: string }[]
    return batches.reduce((sum, batch) => sum.plus(this.batchOnHand(batch.id)), dec(0))
  }

  private pendingOnHand(productId: string): Decimal {
    const batches = this.db
      .prepare(`SELECT id FROM inventory_batches WHERE product_id = ? AND status = 'active' AND price_status = 'pending'`)
      .all(productId) as { id: string }[]
    return batches.reduce((sum, batch) => sum.plus(this.batchOnHand(batch.id)), dec(0))
  }

  private requireSupplier(id: string): ActionResult {
    if (!id) return { ok: false, error: 'Supplier is required' }
    const row = this.db.prepare('SELECT id FROM suppliers WHERE id = ?').get(id) as { id: string } | undefined
    if (!row) return { ok: false, error: 'Unknown supplier' }
    return { ok: true, snapshot: this.snapshot() }
  }

  private needSale(): ActionResult {
    const gate = this.need('sale.create')
    if (!gate.ok) return gate
    if (!this.session?.shiftId) return { ok: false, error: 'Open the shift first', code: 'SHIFT', snapshot: this.snapshot() }
    return gate
  }

  private holdThanks(change: string): void {
    this.hold = { state: 'thanks', until: Date.now() + 4000, thanks: { change, changeCurrency: 'USD', dwellMs: 4000 } }
  }

  private audit(action: string, entity: string, entityId: string, detail: unknown): void {
    const prev = (this.db.prepare('SELECT row_hash FROM audit_logs ORDER BY id DESC LIMIT 1').get() as { row_hash: string } | undefined)?.row_hash || ''
    const body = JSON.stringify(detail)
    const rowHash = createHash('sha256').update(`${prev}|${action}|${entity}|${entityId}|${body}`).digest('hex')
    this.db
      .prepare(`INSERT INTO audit_logs (actor_id, role_id, action, entity, entity_id, detail, prev_hash, row_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(this.session?.userId || 'system', this.session?.role || 'system', action, entity, entityId, body, prev, rowHash, new Date().toISOString())
  }

  private outbox(entity: string, entityId: string, payload: unknown): void {
    this.db
      .prepare(`INSERT INTO sync_outbox (entity, entity_id, idempotency_key, payload, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(entity, entityId, randomUUID(), JSON.stringify(payload), new Date().toISOString())
  }

  private bump(): void {
    this.seq++
  }
}

function unitDiscount(product: Row): Decimal {
  const kind = String(product.discount_kind || 'none')
  const value = dec(product.discount_value || 0)
  const price = dec(product.list_price)
  if (value.lte(0) || kind === 'none') return dec(0)
  if (kind === 'percent') return price.mul(value.gt(100) ? 100 : value).div(100)
  if (kind === 'amount') return value.gt(price) ? price : value
  return dec(0)
}

function parseUsd(value: string): string {
  const cleaned = value.replace(/[$,\s]/g, '').trim()
  if (!cleaned) return '0'
  const amount = Number(cleaned)
  return Number.isFinite(amount) ? String(amount) : '0'
}

function productRow(row: Row): ProductView {
  const kind = row.discount_kind === 'percent' || row.discount_kind === 'amount' ? row.discount_kind : 'none'
  const sale = dec(row.list_price).minus(unitDiscount(row))
  return {
    id: row.id,
    sku: row.sku,
    nameEn: row.name_en,
    nameKm: row.name_km,
    category: row.category,
    unitPrice: row.list_price,
    discountKind: kind,
    discountValue: String(row.discount_value || '0'),
    salePrice: fixed(sale, 4),
    priceCurrency: 'USD',
    barcode: row.barcode,
    minAge: row.min_age,
    onHand: String(row.on_hand),
    hasPhoto: Boolean(row.photo_file)
  }
}

function paymentLabels(method: string, currency: string): { labelKm: string; labelEn: string } {
  if (method === 'aba') return { labelKm: 'ធនាគារ ABA', labelEn: 'ABA bank' }
  if (method === 'cash' && currency === 'KHR') return { labelKm: 'សាច់ប្រាក់រៀល', labelEn: 'Cash KHR' }
  if (method === 'cash') return { labelKm: 'សាច់ប្រាក់ដុល្លារ', labelEn: 'Cash USD' }
  if (method === 'card') return { labelKm: 'កាត', labelEn: 'Card' }
  return { labelKm: method, labelEn: method }
}

function previewFromDoc(doc: ReceiptDoc): string {
  return [
    doc.storeKm,
    doc.storeEn,
    `វិក្កយបត្រ #${doc.ticketNo}`,
    `Ticket #${doc.ticketNo}`,
    ...doc.lines.flatMap((l) => [`${l.qty} ${l.nameKm} ${l.total}`, `  ${l.nameEn}`]),
    doc.promoKm,
    doc.promoEn,
    `សរុប ${doc.grand}`,
    `Total ${doc.grand}`,
    doc.khrCash,
    ...doc.payments.flatMap((p) => [`${p.labelKm} ${p.amount}`, `${p.labelEn} ${p.amount}`]),
    `ប្រាក់អាប់ ${doc.change}`,
    `Change ${doc.change}`
  ].filter(Boolean).join('\n')
}

function asciiReceipt(doc: ReceiptDoc): Uint8Array {
  const text = previewFromDoc(doc).replace(/[^\x20-\x7e\n]/g, '?') + '\n\n'
  return concatBytes([ESC_INIT, new TextEncoder().encode(text), CUT_PARTIAL])
}
