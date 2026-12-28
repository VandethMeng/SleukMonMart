import { scryptSync, randomBytes } from 'node:crypto'
import type { Sql } from './sqlite.ts'

export const STORE_ID = '11111111-1111-4111-8111-111111111111'
export const TERMINAL_ID = '22222222-2222-4222-8222-222222222222'

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS store (
  id TEXT PRIMARY KEY,
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  fx_rate TEXT NOT NULL,
  training INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS roles (id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS permissions (perm TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS role_permissions (
  role_id TEXT NOT NULL,
  perm TEXT NOT NULL,
  PRIMARY KEY (role_id, perm)
);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  role_id TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT
);
CREATE TABLE IF NOT EXISTS user_store_roles (
  user_id TEXT NOT NULL,
  role_id TEXT NOT NULL,
  PRIMARY KEY (user_id, role_id)
);
CREATE TABLE IF NOT EXISTS terminals (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE,
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  category TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT 'ea',
  price_currency TEXT NOT NULL,
  list_price TEXT NOT NULL,
  tax_rate TEXT NOT NULL DEFAULT '0',
  min_age INTEGER,
  reorder_point TEXT NOT NULL DEFAULT '0',
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS product_barcodes (
  barcode TEXT PRIMARY KEY,
  product_id TEXT NOT NULL,
  symbology TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS inventory_batches (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL,
  batch_code TEXT,
  expiry_date TEXT,
  unit_cost_usd TEXT NOT NULL,
  received_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
);
CREATE TABLE IF NOT EXISTS stock_movements (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL,
  batch_id TEXT,
  movement_type TEXT NOT NULL,
  qty TEXT NOT NULL,
  unit_cost_usd TEXT,
  ref_type TEXT,
  ref_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  occurred_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS promotions (
  id TEXT PRIMARY KEY,
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  sku TEXT NOT NULL,
  buy_qty TEXT NOT NULL,
  save_usd TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS shifts (
  id TEXT PRIMARY KEY,
  terminal_id TEXT NOT NULL,
  cashier_id TEXT NOT NULL,
  status TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  opening_float_usd TEXT NOT NULL,
  opening_float_khr TEXT NOT NULL,
  counted_usd TEXT,
  counted_khr TEXT,
  expected_usd TEXT,
  expected_khr TEXT,
  variance_usd TEXT,
  variance_khr TEXT,
  close_revealed_at TEXT,
  fx_rate TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  ticket_no INTEGER NOT NULL,
  shift_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  parent_order_id TEXT,
  cashier_id TEXT NOT NULL,
  fx_rate TEXT NOT NULL,
  subtotal_usd TEXT NOT NULL DEFAULT '0.0000',
  tax_usd TEXT NOT NULL DEFAULT '0.0000',
  discount_usd TEXT NOT NULL DEFAULT '0.0000',
  grand_usd TEXT NOT NULL DEFAULT '0.00',
  internal_usd TEXT NOT NULL DEFAULT '0.0000',
  promo_note_en TEXT,
  promo_note_km TEXT,
  park_label TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  device_created_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE TABLE IF NOT EXISTS order_lines (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  line_no INTEGER NOT NULL,
  product_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  qty TEXT NOT NULL,
  unit_price TEXT NOT NULL,
  extended_usd TEXT NOT NULL,
  tax_usd TEXT NOT NULL DEFAULT '0.0000',
  age_verified INTEGER NOT NULL DEFAULT 0,
  UNIQUE (order_id, line_no)
);
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  method TEXT NOT NULL,
  direction TEXT NOT NULL,
  status TEXT NOT NULL,
  tender_currency TEXT NOT NULL,
  amount_tendered TEXT NOT NULL,
  amount_applied_usd TEXT NOT NULL,
  change_amount TEXT NOT NULL DEFAULT '0',
  change_currency TEXT,
  rounding_variance_khr TEXT NOT NULL DEFAULT '0',
  fx_rate TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  original_payment_id TEXT,
  khqr_md5 TEXT,
  khqr_payload TEXT,
  khqr_expires_at TEXT,
  qr_trust_level TEXT,
  brand TEXT,
  rrn TEXT,
  auth_code TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS payment_allocations (
  id TEXT PRIMARY KEY,
  refund_payment_id TEXT NOT NULL,
  original_payment_id TEXT NOT NULL,
  amount_usd TEXT NOT NULL,
  UNIQUE (refund_payment_id, original_payment_id)
);
CREATE TABLE IF NOT EXISTS terminal_transactions (
  id TEXT PRIMARY KEY,
  terminal_id TEXT NOT NULL,
  payment_id TEXT NOT NULL,
  command TEXT NOT NULL,
  status TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  amount_minor INTEGER NOT NULL,
  currency TEXT NOT NULL,
  rrn TEXT,
  auth_code TEXT,
  brand TEXT,
  response_code TEXT,
  response_text TEXT,
  sent_at TEXT,
  resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS print_jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  payload BLOB,
  preview_text TEXT NOT NULL,
  ref_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  printed_at TEXT
);
CREATE TABLE IF NOT EXISTS barcode_labels (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL,
  symbology TEXT NOT NULL,
  payload TEXT NOT NULL,
  width_mm INTEGER NOT NULL,
  height_mm INTEGER NOT NULL,
  copies INTEGER NOT NULL,
  language TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT NOT NULL,
  role_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  detail TEXT NOT NULL,
  prev_hash TEXT,
  row_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL,
  sent_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS counters (
  name TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS movements_product ON stock_movements (product_id, occurred_at);
CREATE INDEX IF NOT EXISTS orders_shift ON orders (shift_id, status);
CREATE INDEX IF NOT EXISTS payments_order ON payments (order_id);
`

const PERMS: Record<string, string[]> = {
  cashier: [
    'sale.create',
    'cart.park',
    'tender.cash',
    'tender.card_manual',
    'tender.khqr',
    'shift.open',
    'shift.close'
  ],
  inventory: ['stock.read', 'label.print'],
  manager: [
    'sale.create',
    'cart.park',
    'cart.recall_any',
    'tender.cash',
    'tender.card_manual',
    'tender.card_edc',
    'tender.khqr',
    'tender.khqr_assert',
    'shift.open',
    'shift.close',
    'shift.view_variance',
    'refund.create',
    'report.z',
    'edc.settle',
    'stock.read',
    'label.print'
  ],
  admin: []
}

function hashPin(pin: string): string {
  const salt = randomBytes(16).toString('hex')
  const hash = scryptSync(pin, salt, 32).toString('hex')
  return `${salt}:${hash}`
}

export function verifyPin(pin: string, stored: string): boolean {
  const [salt, hash] = stored.split(':')
  if (!salt || !hash) return false
  const next = scryptSync(pin, salt, 32)
  const prev = Buffer.from(hash, 'hex')
  if (prev.length !== next.length) return false
  let diff = 0
  for (let i = 0; i < prev.length; i++) diff |= prev[i] ^ next[i]
  return diff === 0
}

function ean13(base12: string): string {
  let sum = 0
  for (let i = 0; i < 12; i++) sum += Number(base12[i]) * (i % 2 === 0 ? 1 : 3)
  return base12 + String((10 - (sum % 10)) % 10)
}

function rolePermissions(): Record<string, string[]> {
  return {
    ...PERMS,
    admin: [...new Set([...PERMS.manager, 'admin.users', 'report.admin', 'stock.grn', 'stock.writeoff', 'stock.count'])]
  }
}

function ensurePermissions(db: Sql): void {
  const roles = rolePermissions()
  for (const role of Object.keys(roles)) db.prepare('INSERT OR IGNORE INTO roles (id) VALUES (?)').run(role)
  for (const perm of new Set(Object.values(roles).flat())) db.prepare('INSERT OR IGNORE INTO permissions (perm) VALUES (?)').run(perm)
  db.prepare('DELETE FROM role_permissions').run()
  for (const [role, perms] of Object.entries(roles)) {
    for (const perm of perms) db.prepare('INSERT INTO role_permissions (role_id, perm) VALUES (?, ?)').run(role, perm)
  }
}

export function migrate(db: Sql): void {
  db.exec(SCHEMA)
  const row = db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }
  if (row.n === 0) seed(db)
  ensurePermissions(db)
}

function seed(db: Sql): void {
  const now = new Date().toISOString()
  db.prepare('INSERT INTO store (id, name_en, name_km, fx_rate, training) VALUES (?, ?, ?, ?, 1)').run(
    STORE_ID,
    'Sleuk Mon Mart',
    'ស្លឹកមន ម៉ាត',
    '4100.0000'
  )
  db.prepare('INSERT INTO terminals (id, code, name) VALUES (?, ?, ?)').run(TERMINAL_ID, 'T1', 'Front counter')
  db.prepare('INSERT INTO counters (name, value) VALUES (?, ?)').run('ticket', 1000)
  for (const role of ['cashier', 'inventory', 'manager', 'admin']) {
    db.prepare('INSERT INTO roles (id) VALUES (?)').run(role)
  }
  const adminPerms = [...new Set([...PERMS.manager, 'admin.users', 'report.admin', 'stock.grn', 'stock.writeoff', 'stock.count'])]
  PERMS.admin = adminPerms
  const allPerms = new Set<string>([...PERMS.cashier, ...PERMS.inventory, ...PERMS.manager, ...adminPerms])
  for (const perm of allPerms) db.prepare('INSERT INTO permissions (perm) VALUES (?)').run(perm)
  for (const [role, perms] of Object.entries(PERMS)) {
    for (const perm of perms) db.prepare('INSERT INTO role_permissions (role_id, perm) VALUES (?, ?)').run(role, perm)
  }
  const people = [
    ['33333333-3333-4333-8333-333333333331', 'Dara', '1234', 'cashier'],
    ['33333333-3333-4333-8333-333333333332', 'Sokha', '2468', 'manager'],
    ['33333333-3333-4333-8333-333333333333', 'Vanna', '1357', 'inventory'],
    ['33333333-3333-4333-8333-333333333334', 'Pisey', '3579', 'admin']
  ]
  for (const [id, name, pin, role] of people) {
    db.prepare('INSERT INTO users (id, display_name, pin_hash, role_id) VALUES (?, ?, ?, ?)').run(id, name, hashPin(pin), role)
    db.prepare('INSERT INTO user_store_roles (user_id, role_id) VALUES (?, ?)').run(id, role)
  }
  const products: [string, string, string, string, string, string, string, number | null, string][] = [
    ['p-water', 'WTR-500', 'Water 500ml', 'ទឹកសុទ្ធ 500ml', 'Drinks', '0.2500', '0', null, '6'],
    ['p-cola', 'COLA-330', 'Cola can', 'កូកា កំប៉ុង', 'Drinks', '0.5000', '0', null, '6'],
    ['p-noodle', 'NDL-01', 'Instant noodle', 'មីភ្លាមៗ', 'Grocery', '0.4000', '0', null, '8'],
    ['p-egg', 'EGG-10', 'Eggs 10 pack', 'ស៊ុត ១០', 'Fresh', '1.8000', '0', null, '4'],
    ['p-beer', 'BEER-ANG', 'Angkor beer', 'ស្រាបៀរអង្គរ', 'Drinks', '0.7500', '0', 18, '12'],
    ['p-rice', 'RICE-1', 'Rice 1kg', 'អង្ករ 1kg', 'Grocery', '1.2000', '0', null, '4'],
    ['p-bread', 'BRD-01', 'Bread loaf', 'នំបុ័ង', 'Fresh', '0.6000', '0', null, '4'],
    ['p-coffee', 'CFE-01', 'Coffee sachet', 'កាហ្វេ', 'Grocery', '0.1500', '0', null, '10'],
    ['p-soap', 'SOAP-01', 'Soap bar', 'សាប៊ូ', 'Household', '0.9000', '0', null, '5'],
    ['p-choc', 'CHOC-01', 'Imported chocolate', 'សូកូឡា', 'Grocery', '2.0000', '0.10', null, '3']
  ]
  const insertP = db.prepare(
    `INSERT INTO products (id, sku, name_en, name_km, category, list_price, tax_rate, min_age, reorder_point, price_currency)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'USD')`
  )
  products.forEach((p, i) => insertP.run(...p))
  const insertB = db.prepare('INSERT INTO product_barcodes (barcode, product_id, symbology) VALUES (?, ?, ?)')
  products.forEach((p, i) => {
    const code = ean13(`885000000${String(i + 1).padStart(3, '0')}`.slice(0, 12))
    insertB.run(code, p[0], 'ean13')
  })
  const batch = db.prepare(
    `INSERT INTO inventory_batches (id, product_id, batch_code, expiry_date, unit_cost_usd, received_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
  const move = db.prepare(
    `INSERT INTO stock_movements (id, product_id, batch_id, movement_type, qty, unit_cost_usd, ref_type, idempotency_key, occurred_at, created_by)
     VALUES (?, ?, ?, 'grn', ?, ?, 'seed', ?, ?, ?)`
  )
  const soon = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
  const later = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10)
  const stocks: [string, string, string, string, string][] = [
    ['p-water', '24.000', '0.1200', later, 'B-W'],
    ['p-cola', '24.000', '0.2800', later, 'B-C'],
    ['p-noodle', '30.000', '0.2200', later, 'B-N'],
    ['p-egg', '12.000', '1.4000', soon, 'B-E'],
    ['p-rice', '10.000', '0.9000', later, 'B-R'],
    ['p-bread', '8.000', '0.3500', soon, 'B-BR'],
    ['p-coffee', '40.000', '0.0700', later, 'B-CF'],
    ['p-soap', '3.000', '0.5000', later, 'B-S'],
    ['p-choc', '6.000', '1.2000', later, 'B-CH']
  ]
  for (const [pid, qty, cost, exp, code] of stocks) {
    const id = `batch-${pid}`
    batch.run(id, pid, code, exp, cost, now)
    move.run(`mv-${pid}`, pid, id, qty, cost, `seed-${pid}`, now, people[0][0])
  }
  batch.run('batch-beer-a', 'p-beer', 'BEER-SOON', soon, '0.4000', now)
  batch.run('batch-beer-b', 'p-beer', 'BEER-LATER', later, '0.4500', now)
  move.run('mv-beer-a', 'p-beer', 'batch-beer-a', '4.000', '0.4000', 'seed-beer-a', now, people[0][0])
  move.run('mv-beer-b', 'p-beer', 'batch-beer-b', '20.000', '0.4500', 'seed-beer-b', now, people[0][0])
  db.prepare(
    `INSERT INTO promotions (id, name_en, name_km, sku, buy_qty, save_usd) VALUES (?, ?, ?, ?, ?, ?)`
  ).run('promo-water', '2 waters save $0.10', 'ទឹក ២ បញ្ចុះ $0.10', 'WTR-500', '2', '0.1000')
  void now
}
