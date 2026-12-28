import { createHash, randomUUID } from 'node:crypto'
import QRCode from 'qrcode'
import Decimal from 'decimal.js'
import type { Sql } from './sqlite.ts'
import { tx } from './sqlite.ts'
import { STORE_ID, TERMINAL_ID, verifyPin } from './schema.ts'
import type { Hardware } from './hardware.ts'
import {
  appliedRemaining,
  dec,
  fixed,
  formatKhr,
  formatUsd,
  grandUsd,
  khrExactFromUsd,
  quoteCash,
  roundKhr100,
  taxInclusive
} from '@sleuk/shared/money.ts'
import { CUT_PARTIAL, DRAWER_PIN2, ESC_INIT, concatBytes, packMono, receiptBytes } from '@sleuk/shared/escpos.ts'
import { buildKhqr } from '@sleuk/shared/khqr.ts'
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
  AdminSalesReport,
  AdminImportReport
} from '@sleuk/shared/types.ts'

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
  private card: CdpSnapshot['card'] | null = null
  private hwState: HardwareStatus
  rasterize: ((doc: ReceiptDoc) => Promise<{ width: number; height: number; rgbaBase64: string } | null>) | null = null
  promotionPlugins: { id: string; apply: (lines: { sku: string; qty: string; extendedUsd: string }[]) => { discountUsd: string; noteEn: string; noteKm: string } | null }[] = []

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
    if (this.khqr && Date.parse(this.khqr.expiresAt) <= Date.now()) {
      this.db.prepare(`UPDATE payments SET status = 'expired' WHERE id = ? AND status = 'pending'`).run(this.khqr.paymentId)
      this.khqr = null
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
    const store = this.db.prepare('SELECT * FROM store WHERE id = ?').get(STORE_ID) as Row
    const shift = this.session?.shiftId
      ? (this.db.prepare(
          `SELECT s.*, u.display_name AS cashier_name FROM shifts s JOIN users u ON u.id = s.cashier_id WHERE s.id = ?`
        ).get(this.session.shiftId) as Row)
      : null
    const pending = this.db.prepare('SELECT COUNT(*) AS n FROM sync_outbox WHERE sent_at IS NULL').get() as { n: number }
    return {
      seq: this.seq,
      now: new Date().toISOString(),
      training: store.training === 1,
      storeNameEn: store.name_en,
      storeNameKm: store.name_km,
      fxRate: store.fx_rate,
      user: this.session
        ? { id: this.session.userId, name: this.session.name, role: this.session.role, perms: this.session.perms }
        : null,
      shift: shift
        ? {
            id: shift.id,
            openedAt: shift.opened_at,
            cashierName: shift.cashier_name,
            openingFloatUsd: shift.opening_float_usd,
            openingFloatKhr: shift.opening_float_khr
          }
        : null,
      order: this.session?.orderId ? this.orderView(this.session.orderId) : null,
      parked: this.parked(),
      syncPending: pending.n,
      hardware: this.hwState,
      lowStock: this.lowStock(),
      recovery: this.recovery()
    }
  }

  cdp(): CdpSnapshot {
    const store = this.db.prepare('SELECT * FROM store WHERE id = ?').get(STORE_ID) as Row
    const order = this.session?.orderId ? this.orderView(this.session.orderId) : null
    const base: CdpSnapshot = {
      seq: ++this.cdpSeq,
      terminalId: TERMINAL_ID,
      state: 'idle',
      orderId: order?.id ?? null,
      grandUsd: order?.dueUsd ?? order?.grandUsd ?? null,
      grandKhrExact: order?.dueKhrExact ?? null,
      dueKhrCash: order?.dueKhrCash ?? null,
      subtotalUsd: order?.subtotalUsd ?? null,
      discountUsd: order && Number(order.discountUsd) > 0 ? order.discountUsd : null,
      lines: (order?.lines ?? []).map((l) => ({
        nameEn: l.nameEn,
        nameKm: l.nameKm,
        qty: l.qty,
        lineUsd: l.extendedUsd
      })),
      promoNote:
        order && Number(order.discountUsd) > 0 && order.promoNoteEn
          ? { en: order.promoNoteEn, km: order.promoNoteKm || order.promoNoteEn }
          : null,
      promo: { en: 'Welcome', km: 'សូមស្វាគមន៍' }
    }
    if (this.hold?.state === 'thanks') return { ...base, state: 'thanks', thanks: this.hold.thanks }
    if (this.hold?.state === 'cash') return { ...base, state: 'cash', cash: this.hold.cash }
    if (this.hold?.state === 'card') return { ...base, state: 'card', card: this.hold.card }
    if (this.khqr) {
      return {
        ...base,
        state: 'khqr',
        khqr: { svg: this.khqr.svg, expiresAt: this.khqr.expiresAt, amount: this.khqr.amount, currency: 'USD' }
      }
    }
    if (this.card) return { ...base, state: 'card', card: this.card }
    if (order && order.lines.length) return { ...base, state: 'cart' }
    return base
  }

  login(pin: string): ActionResult {
    if (Date.now() < this.pinLockedUntil) return { ok: false, error: 'Till locked for 60 seconds', code: 'PIN' }
    const users = this.db.prepare('SELECT * FROM users WHERE active = 1').all() as Row[]
    for (const user of users) {
      if (!verifyPin(pin, user.pin_hash)) continue
      this.db.prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?').run(user.id)
      const perms = (
        this.db.prepare(
          `SELECT rp.perm FROM user_store_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id WHERE ur.user_id = ?`
        ).all(user.id) as { perm: string }[]
      ).map((p) => p.perm)
      const shift = this.db
        .prepare(`SELECT id FROM shifts WHERE terminal_id = ? AND status = 'open'`)
        .get(TERMINAL_ID) as { id: string } | undefined
      this.session = { userId: user.id, name: user.display_name, role: user.role_id, perms, shiftId: shift?.id ?? null, orderId: null }
      if (shift) {
        const open = this.db
          .prepare(`SELECT id FROM orders WHERE shift_id = ? AND status IN ('open','tendering') ORDER BY created_at DESC LIMIT 1`)
          .get(shift.id) as { id: string } | undefined
        this.session.orderId = open?.id ?? null
      }
      this.pinFails = 0
      this.audit('login', 'user', user.id, { name: user.display_name })
      this.bump()
      return { ok: true, snapshot: this.snapshot(), toast: `Signed in ${user.display_name}` }
    }
    this.pinFails += 1
    if (this.pinFails >= 5) this.pinLockedUntil = Date.now() + 60_000
    return { ok: false, error: 'Wrong PIN', code: 'PIN' }
  }

  exportSession(): { userId: string; name: string; role: RoleId; perms: string[]; shiftId: string | null; orderId: string | null } | null {
    return this.session ? { ...this.session, perms: [...this.session.perms] } : null
  }

  importSession(session: { userId: string; name: string; role: RoleId; perms: string[]; shiftId: string | null; orderId: string | null } | null): void {
    this.session = session ? { ...session, perms: [...session.perms] } : null
  }

  logout(): ActionResult {
    this.session = null
    this.khqr = null
    this.card = null
    this.bump()
    return { ok: true, snapshot: this.snapshot() }
  }

  openShift(usd: string, khr: string): ActionResult {
    const s = this.need('shift.open')
    if (!s.ok) return s
    if (this.session!.shiftId) return { ok: false, error: 'Shift already open', snapshot: this.snapshot() }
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
    const openSale = this.db
      .prepare(`SELECT COUNT(*) AS n FROM orders WHERE shift_id = ? AND status IN ('open','tendering')`)
      .get(shift) as { n: number }
    if (openSale.n > 0) return { ok: false, error: 'Park or finish the open sale first', snapshot: this.snapshot() }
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
    return {
      ok: true,
      snapshot: this.snapshot(),
      toast: `Variance ${formatUsd(varianceUsd)} / ${formatKhr(varianceKhr)}`,
      data: { expectedUsd: expected.usd, expectedKhr: expected.khr, varianceUsd, varianceKhr }
    }
  }

  listProducts(): ProductView[] {
    return (this.db.prepare(
      `SELECT p.*, b.barcode,
        (SELECT COALESCE(SUM(CAST(qty AS REAL)), 0) FROM stock_movements m WHERE m.product_id = p.id) AS on_hand
       FROM products p JOIN product_barcodes b ON b.product_id = p.id
       WHERE p.active = 1 ORDER BY p.category, p.name_en`
    ).all() as Row[]).map(productRow)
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
         WHERE p.name_en LIKE ? OR p.name_km LIKE ? OR p.sku LIKE ? LIMIT 8`
      )
      .all(like, like, like) as Row[]).map(productRow)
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
    if (product.min_age && !ageOk) {
      return {
        ok: false,
        error: `ID check, ${product.min_age}+`,
        code: 'AGE',
        product: { id: product.id, nameEn: product.name_en, nameKm: product.name_km, minAge: product.min_age },
        snapshot: this.snapshot()
      }
    }
    const order = this.ensureOrder()
    const existing = this.db
      .prepare(`SELECT * FROM order_lines WHERE order_id = ? AND product_id = ?`)
      .get(order.id, product.id) as Row | undefined
    if (existing) {
      const nextQty = dec(existing.qty).plus(qty)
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
    const qty = dec(qtyRaw)
    if (qty.lte(0)) {
      this.db.prepare('DELETE FROM order_lines WHERE id = ?').run(lineId)
    } else {
      const product = this.db.prepare('SELECT * FROM products WHERE id = ?').get(line.product_id) as Row
      this.writeLine(lineId, product, qty, line.age_verified === 1)
    }
    this.recompute(line.order_id)
    this.bump()
    return { ok: true, snapshot: this.snapshot() }
  }

  voidLine(lineId: string): ActionResult {
    return this.setQty(lineId, '0')
  }

  park(label: string): ActionResult {
    const gate = this.need('cart.park')
    if (!gate.ok) return gate
    const orderId = this.session?.orderId
    if (!orderId) return { ok: false, error: 'Nothing to park' }
    const paid = this.approvedApplied(orderId)
    if (dec(paid).gt(0)) return { ok: false, error: 'Tender already started', snapshot: this.snapshot() }
    this.db.prepare(`UPDATE orders SET status = 'parked', park_label = ? WHERE id = ?`).run(label.trim() || 'Held', orderId)
    this.session!.orderId = null
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: 'Sale parked' }
  }

  recall(orderId: string): ActionResult {
    const gate = this.needSale()
    if (!gate.ok) return gate
    if (this.session?.orderId) {
      const lines = this.db.prepare('SELECT COUNT(*) AS n FROM order_lines WHERE order_id = ?').get(this.session.orderId) as { n: number }
      if (lines.n > 0) return { ok: false, error: 'Park the current sale first', snapshot: this.snapshot() }
      this.db.prepare(`UPDATE orders SET status = 'voided' WHERE id = ?`).run(this.session.orderId)
    }
    const order = this.db.prepare(`SELECT * FROM orders WHERE id = ? AND status = 'parked'`).get(orderId) as Row | undefined
    if (!order) return { ok: false, error: 'Parked sale not found' }
    this.db.prepare(`UPDATE orders SET status = 'open' WHERE id = ?`).run(orderId)
    this.session!.orderId = orderId
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: 'Sale recalled' }
  }

  voidOrder(): ActionResult {
    const gate = this.needSale()
    if (!gate.ok) return gate
    const orderId = this.session?.orderId
    if (!orderId) return { ok: false, error: 'No sale' }
    if (dec(this.approvedApplied(orderId)).gt(0)) return { ok: false, error: 'Refund the tender instead of voiding it', snapshot: this.snapshot() }
    this.db.prepare('DELETE FROM order_lines WHERE order_id = ?').run(orderId)
    this.db.prepare(`UPDATE orders SET status = 'voided' WHERE id = ?`).run(orderId)
    this.session!.orderId = null
    this.audit('order.void', 'order', orderId, {})
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: 'Sale cleared' }
  }

  quote(amount: string, currency: Currency): ActionResult<ReturnType<typeof quoteCash>> {
    const order = this.currentOrder()
    if (!order) return { ok: false, error: 'No sale' }
    const due = this.dueUsd(order.id, order.grand_usd)
    const q = quoteCash(due, amount || '0', currency, order.fx_rate)
    return { ok: true, snapshot: this.snapshot(), data: q }
  }

  payCash(amount: string, currency: Currency, idempotencyKey: string): ActionResult {
    const gate = this.need('tender.cash')
    if (!gate.ok) return gate
    return this.withOrder((order) => {
      const existing = this.paymentByKey(idempotencyKey)
      if (existing) return { ok: true, snapshot: this.snapshot(), toast: 'Payment already recorded' }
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
        void this.afterSale(order.id, true)
      }
      this.bump()
      return { ok: true, snapshot: this.snapshot(), toast: q.completes ? 'Paid' : 'Partial cash recorded' }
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
        void this.afterSale(order.id, false)
      }
      this.bump()
      return { ok: true, snapshot: this.snapshot(), toast: 'Card recorded' }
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
    return { ok: true, snapshot: this.snapshot(), toast: 'Card resolved from slip' }
  }

  async startKhqr(idempotencyKey: string): Promise<ActionResult> {
    const gate = this.need('tender.khqr')
    if (!gate.ok) return gate
    const order = this.currentOrder()
    if (!order) return { ok: false, error: 'No sale' }
    if (this.khqr) return { ok: false, error: 'QR already on the customer screen', snapshot: this.snapshot() }
    const due = this.dueUsd(order.id, order.grand_usd)
    if (dec(due).lte(0)) return { ok: false, error: 'Nothing due' }
    const built = buildKhqr({
      merchantName: 'Sleuk Mon Mart',
      merchantCity: 'Phnom Penh',
      amount: dec(due).toFixed(2),
      currency: 'USD',
      billNumber: idempotencyKey.replace(/-/g, '').slice(0, 20)
    })
    const svg = await QRCode.toString(built.payload, { type: 'svg', margin: 1, width: 280 })
    const paymentId = randomUUID()
    const expires = new Date(Date.now() + 120_000).toISOString()
    this.db
      .prepare(
        `INSERT INTO payments (id, order_id, method, direction, status, tender_currency, amount_tendered, amount_applied_usd,
         change_amount, rounding_variance_khr, fx_rate, idempotency_key, khqr_md5, khqr_payload, khqr_expires_at, created_at)
         VALUES (?, ?, 'khqr', 'in', 'pending', 'USD', ?, ?, '0', '0', ?, ?, ?, ?, ?, ?)`
      )
      .run(paymentId, order.id, fixed(dec(due), 4), fixed(dec(due), 4), order.fx_rate, idempotencyKey, built.md5, built.payload, expires, new Date().toISOString())
    this.khqr = { paymentId, svg, expiresAt: expires, amount: dec(due).toFixed(2) }
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: 'QR on customer display' }
  }

  cancelKhqr(): ActionResult {
    if (!this.khqr) return { ok: true, snapshot: this.snapshot() }
    this.db.prepare(`UPDATE payments SET status = 'expired' WHERE id = ? AND status = 'pending'`).run(this.khqr.paymentId)
    this.khqr = null
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: 'QR cancelled' }
  }

  assertKhqr(): ActionResult {
    const gate = this.need('tender.khqr_assert')
    if (!gate.ok) return gate
    if (!this.khqr) return { ok: false, error: 'No QR in progress' }
    const payment = this.db.prepare('SELECT * FROM payments WHERE id = ?').get(this.khqr.paymentId) as Row
    const order = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(payment.order_id) as Row
    this.assertStock(order.id)
    tx(this.db, () => {
      this.db.prepare(`UPDATE payments SET status = 'approved', qr_trust_level = 'cashier_asserted' WHERE id = ?`).run(payment.id)
      this.audit('tender.khqr_assert', 'payment', payment.id, { md5: payment.khqr_md5 })
      if (this.settled(order.id, order.grand_usd)) this.completeOrder(order.id)
    })
    this.khqr = null
    if (this.session && this.session.orderId === order.id) this.session.orderId = null
    this.holdThanks(formatUsd('0'))
    void this.afterSale(order.id, false)
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: 'QR marked paid' }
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

  adminStock(): ActionResult<AdminStockRow[]> {
    const gate = this.need('report.admin')
    if (!gate.ok) return gate
    const rows = this.db
      .prepare(
        `SELECT p.id, p.sku, p.name_en, p.name_km, p.category, p.list_price, p.reorder_point,
          COALESCE((SELECT SUM(CAST(qty AS REAL)) FROM stock_movements m WHERE m.product_id = p.id), 0) AS on_hand,
          (SELECT b.expiry_date FROM inventory_batches b WHERE b.product_id = p.id AND b.status = 'active' ORDER BY (b.expiry_date IS NULL), b.expiry_date LIMIT 1) AS next_expiry
         FROM products p WHERE p.active = 1 ORDER BY p.category, p.name_en`
      )
      .all() as Row[]
    return {
      ok: true,
      snapshot: this.snapshot(),
      data: rows.map((row) => ({
        id: row.id,
        sku: row.sku,
        nameEn: row.name_en,
        nameKm: row.name_km,
        category: row.category,
        priceUsd: fixed(dec(row.list_price), 2),
        onHand: fixed(dec(row.on_hand), 3),
        reorderPoint: String(row.reorder_point),
        nextExpiry: row.next_expiry,
        low: dec(row.on_hand).lte(dec(row.reorder_point))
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
        `SELECT b.id, b.received_at, b.batch_code, b.expiry_date, b.unit_cost_usd,
          p.sku, p.name_en, p.name_km,
          COALESCE((SELECT SUM(CAST(m.qty AS REAL)) FROM stock_movements m WHERE m.batch_id = b.id AND m.movement_type = 'grn'), 0) AS qty,
          COALESCE((SELECT u.display_name FROM stock_movements m JOIN users u ON u.id = m.created_by WHERE m.batch_id = b.id AND m.movement_type = 'grn' LIMIT 1), '') AS received_by
         FROM inventory_batches b JOIN products p ON p.id = b.product_id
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
        nameEn: row.name_en,
        nameKm: row.name_km,
        qty: fixed(lineQty, 3),
        unitCostUsd: fixed(dec(row.unit_cost_usd || 0), 4),
        costUsd: fixed(lineCost, 2),
        expiry: row.expiry_date,
        receivedBy: row.received_by || ''
      }
    })
    return {
      ok: true,
      snapshot: this.snapshot(),
      data: { receiptCount: mapped.length, qty: fixed(qty, 3), costUsd: fixed(cost, 2), rows: mapped }
    }
  }

  stockList(): Row[] {
    this.need('stock.read')
    return this.db
      .prepare(
        `SELECT p.id, p.sku, p.name_en, p.name_km, p.category, p.reorder_point, p.list_price,
          COALESCE((SELECT SUM(CAST(qty AS REAL)) FROM stock_movements m WHERE m.product_id = p.id), 0) AS on_hand,
          (SELECT b.expiry_date FROM inventory_batches b WHERE b.product_id = p.id AND b.status = 'active' ORDER BY (b.expiry_date IS NULL), b.expiry_date LIMIT 1) AS next_expiry
         FROM products p WHERE p.active = 1 ORDER BY p.category, p.name_en`
      )
      .all() as Row[]
  }

  receive(input: { productId: string; qty: string; cost: string; expiry: string; batchCode: string }): ActionResult {
    const gate = this.need('stock.grn')
    if (!gate.ok) return gate
    const qty = dec(input.qty)
    if (qty.lte(0)) return { ok: false, error: 'Quantity must be positive' }
    const product = this.db.prepare('SELECT id FROM products WHERE id = ? AND active = 1').get(input.productId)
    if (!product) return { ok: false, error: 'Unknown product' }
    const batchId = randomUUID()
    const at = new Date().toISOString()
    tx(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO inventory_batches (id, product_id, batch_code, expiry_date, unit_cost_usd, received_at) VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(batchId, input.productId, input.batchCode || batchId.slice(0, 8), input.expiry || null, fixed(dec(input.cost || '0'), 4), at)
      this.movement({
        productId: input.productId,
        batchId,
        type: 'grn',
        qty: fixed(qty, 3),
        cost: fixed(dec(input.cost || '0'), 4),
        refType: 'grn',
        refId: batchId,
        key: randomUUID()
      })
      this.audit('stock.grn', 'batch', batchId, input)
    })
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: 'Stock received' }
  }

  createProduct(input: {
    sku: string
    nameEn: string
    nameKm: string
    category: string
    price: string
    barcode: string
    qty: string
    cost: string
    expiry: string
    batchCode: string
  }): ActionResult {
    const gate = this.need('stock.grn')
    if (!gate.ok) return gate
    const sku = input.sku.trim().toUpperCase()
    const nameEn = input.nameEn.trim()
    const nameKm = input.nameKm.trim() || nameEn
    if (!sku || !nameEn) return { ok: false, error: 'SKU and name are required' }
    if (this.db.prepare('SELECT id FROM products WHERE sku = ?').get(sku)) return { ok: false, error: 'SKU already exists' }
    const barcode = input.barcode.trim() || `2${Date.now()}`.slice(0, 13)
    if (this.db.prepare('SELECT barcode FROM product_barcodes WHERE barcode = ?').get(barcode)) return { ok: false, error: 'Barcode already exists' }
    const qty = dec(input.qty || '0')
    if (qty.lt(0)) return { ok: false, error: 'Quantity cannot be negative' }
    const id = randomUUID()
    const at = new Date().toISOString()
    tx(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO products (id, sku, name_en, name_km, category, list_price, tax_rate, min_age, reorder_point, price_currency)
           VALUES (?, ?, ?, ?, ?, ?, '0', NULL, '0', 'USD')`
        )
        .run(id, sku, nameEn, nameKm, input.category.trim() || 'Grocery', fixed(dec(input.price || '0'), 4))
      this.db.prepare('INSERT INTO product_barcodes (barcode, product_id, symbology) VALUES (?, ?, ?)').run(barcode, id, 'code128')
      if (qty.gt(0)) {
        const batchId = randomUUID()
        this.db
          .prepare(
            `INSERT INTO inventory_batches (id, product_id, batch_code, expiry_date, unit_cost_usd, received_at) VALUES (?, ?, ?, ?, ?, ?)`
          )
          .run(batchId, id, input.batchCode.trim() || 'OPEN', input.expiry || null, fixed(dec(input.cost || '0'), 4), at)
        this.movement({
          productId: id,
          batchId,
          type: 'grn',
          qty: fixed(qty, 3),
          cost: fixed(dec(input.cost || '0'), 4),
          refType: 'grn',
          refId: batchId,
          key: randomUUID()
        })
      }
      this.audit('stock.product', 'product', id, input)
    })
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: 'Item added' }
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
    const product = this.db.prepare('SELECT p.*, b.barcode FROM products p JOIN product_barcodes b ON b.product_id = p.id WHERE p.id = ?').get(productId) as Row
    const { zplLabel, tsplLabel } = await import('@sleuk/shared/escpos.ts')
    const zpl = zplLabel({
      widthDots: 399,
      heightDots: 240,
      sku: product.sku,
      name: product.name_en,
      code: product.barcode,
      price: dec(product.list_price).toFixed(2),
      expiry: ''
    })
    const tspl = tsplLabel({ sku: product.sku, code: product.barcode, price: dec(product.list_price).toFixed(2) })
    this.db
      .prepare(
        `INSERT INTO barcode_labels (id, product_id, symbology, payload, width_mm, height_mm, copies, language, body, created_at)
         VALUES (?, ?, 'ean13', ?, 50, 30, ?, 'zpl', ?, ?)`
      )
      .run(randomUUID(), productId, product.barcode, copies, zpl, new Date().toISOString())
    await this.hw.label(zpl + '\n' + tspl)
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: `Label sent ×${copies}` }
  }

  async setSim(sim: EdcSim): Promise<ActionResult> {
    const gate = this.need('edc.settle')
    if (!gate.ok) return gate
    await this.hw.setSim(sim)
    this.hwState.sim = this.hw.getSim()
    this.bump()
    return { ok: true, snapshot: this.snapshot(), toast: `Terminal training: ${sim}` }
  }

  outboxBatch(limit = 50): Row[] {
    return this.db.prepare('SELECT * FROM sync_outbox WHERE sent_at IS NULL ORDER BY seq LIMIT ?').all(limit) as Row[]
  }

  markSent(keys: string[]): void {
    const stmt = this.db.prepare('UPDATE sync_outbox SET sent_at = ?, attempts = attempts + 1 WHERE idempotency_key = ?')
    for (const key of keys) stmt.run(new Date().toISOString(), key)
    this.bump()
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
        void this.afterSale(orderId, false)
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
    if (kick) {
      this.db
        .prepare(`INSERT INTO print_jobs (id, kind, status, payload, preview_text, ref_id, created_at) VALUES (?, 'drawer_kick', 'queued', ?, '', ?, ?)`)
        .run(randomUUID(), DRAWER_PIN2, orderId, at)
    }
    this.db
      .prepare(`INSERT INTO print_jobs (id, kind, status, payload, preview_text, ref_id, created_at) VALUES (?, 'receipt', 'queued', ?, ?, ?, ?)`)
      .run(randomUUID(), bytes, previewFromDoc(doc), orderId, at)
    this.outbox('order', orderId, { id: orderId, ticket: doc.ticketNo })
    await this.flushPrint()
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
      lines: lines.map((l) => ({ nameEn: l.name_en, nameKm: l.name_km, qty: String(Number(l.qty)), total: formatUsd(l.extended_usd) })),
      subtotal: formatUsd(order.subtotal_usd),
      discount: formatUsd(order.discount_usd),
      tax: formatUsd(order.tax_usd),
      grand: formatUsd(order.grand_usd),
      khrCash: formatKhr(dueKhr.toFixed(0)),
      payments: payments.map((p) => ({
        label: `${p.method} ${p.tender_currency}`,
        amount: p.tender_currency === 'KHR' ? formatKhr(p.amount_tendered) : formatUsd(p.amount_tendered)
      })),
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
  }

  private assertStock(orderId: string): void {
    const lines = this.db.prepare('SELECT product_id, qty, name_en FROM order_lines WHERE order_id = ?').all(orderId) as Row[]
    for (const line of lines) {
      if (this.onHand(line.product_id).lt(dec(line.qty))) throw new Error(`Not enough stock: ${line.name_en}`)
    }
  }

  private consume(productId: string, qtyRaw: string, type: string, refType: string, refId: string): void {
    let left = dec(qtyRaw)
    const batches = this.db
      .prepare(
        `SELECT id, unit_cost_usd FROM inventory_batches WHERE product_id = ? AND status = 'active' ORDER BY (expiry_date IS NULL), expiry_date, received_at`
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
    let discount = dec(promo.usd)
    if (discount.gt(subtotal)) discount = subtotal
    const internal = subtotal.minus(discount)
    this.db
      .prepare(
        `UPDATE orders SET subtotal_usd = ?, tax_usd = ?, discount_usd = ?, internal_usd = ?, grand_usd = ?, promo_note_en = ?, promo_note_km = ? WHERE id = ?`
      )
      .run(fixed(subtotal, 4), fixed(tax, 4), fixed(discount, 4), fixed(internal, 4), grandUsd(fixed(internal, 4)), promo.en, promo.km, orderId)
  }

  private promoFor(lines: Row[]): { usd: string; en: string | null; km: string | null } {
    const promos = this.db.prepare('SELECT * FROM promotions WHERE active = 1').all() as Row[]
    let total = dec(0)
    let en: string | null = null
    let km: string | null = null
    for (const promo of promos) {
      const qty = lines.filter((l) => l.sku === promo.sku).reduce<Decimal>((sum, line) => sum.plus(String(line.qty)), dec(0))
      const pairs = qty.div(promo.buy_qty).floor()
      if (pairs.gt(0)) {
        total = total.plus(pairs.mul(promo.save_usd))
        en = promo.name_en
        km = promo.name_km
      }
    }
    for (const plugin of this.promotionPlugins) {
      const extra = plugin.apply(lines.map((line) => ({ sku: line.sku, qty: line.qty, extendedUsd: line.extended_usd })))
      if (!extra) continue
      total = total.plus(extra.discountUsd)
      en = extra.noteEn
      km = extra.noteKm
    }
    return { usd: fixed(total, 4), en, km }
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
      subtotalUsd: order.subtotal_usd,
      taxUsd: order.tax_usd,
      discountUsd: order.discount_usd,
      grandUsd: order.grand_usd,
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
    if (!this.session?.shiftId) return []
    return (this.db
      .prepare(
        `SELECT o.id, o.park_label, o.grand_usd, (SELECT COUNT(*) FROM order_lines l WHERE l.order_id = o.id) AS lines
         FROM orders o WHERE o.shift_id = ? AND o.status = 'parked' ORDER BY o.created_at`
      )
      .all(this.session.shiftId) as Row[]).map((r) => ({ id: r.id, label: r.park_label || 'Held', grandUsd: r.grand_usd, lines: r.lines }))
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
    if (!this.session) return { ok: false, error: 'Sign in first', code: 'AUTH' }
    if (!this.session.perms.includes(perm)) return { ok: false, error: 'Not allowed for this role', code: 'FORBIDDEN', snapshot: this.snapshot() }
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

function productRow(row: Row): ProductView {
  return {
    id: row.id,
    sku: row.sku,
    nameEn: row.name_en,
    nameKm: row.name_km,
    category: row.category,
    unitPrice: row.list_price,
    priceCurrency: 'USD',
    barcode: row.barcode,
    minAge: row.min_age,
    onHand: String(row.on_hand)
  }
}

function previewFromDoc(doc: ReceiptDoc): string {
  return [doc.storeKm, doc.storeEn, `#${doc.ticketNo}`, ...doc.lines.map((l) => `${l.qty} ${l.nameKm} ${l.total}`), doc.grand, doc.khrCash, doc.change].join('\n')
}

function asciiReceipt(doc: ReceiptDoc): Uint8Array {
  const text = previewFromDoc(doc).replace(/[^\x20-\x7e\n]/g, '?') + '\n\n'
  return concatBytes([ESC_INIT, new TextEncoder().encode(text), CUT_PARTIAL])
}
