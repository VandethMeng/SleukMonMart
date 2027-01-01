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
CREATE TABLE IF NOT EXISTS roles (id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS permissions (perm TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS role_permissions (
  role_id TEXT NOT NULL,
  perm TEXT NOT NULL,
  PRIMARY KEY (role_id, perm)
);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  role_id TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  shift_no INTEGER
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
  discount_kind TEXT NOT NULL DEFAULT 'none',
  discount_value TEXT NOT NULL DEFAULT '0',
  photo_file TEXT,
  tax_rate TEXT NOT NULL DEFAULT '0',
  min_age INTEGER,
  reorder_point TEXT NOT NULL DEFAULT '0',
  active INTEGER NOT NULL DEFAULT 1,
  supplier_id TEXT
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
  sell_price_usd TEXT,
  received_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  supplier_id TEXT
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
CREATE TABLE IF NOT EXISTS suppliers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  contact_name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS movements_product ON stock_movements (product_id, occurred_at);
CREATE INDEX IF NOT EXISTS orders_shift ON orders (shift_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_shift_per_terminal ON shifts (terminal_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS payments_order ON payments (order_id);
`

const PERMS: Record<string, string[]> = {
  cashier: [
    'sale.create',
    'cart.park',
    'tender.cash',
    'tender.card_manual',
    'tender.aba',
    'shift.open',
    'shift.close'
  ],
  inventory: ['stock.read', 'label.print', 'stock.grn', 'stock.count'],
  manager: [
    'sale.create',
    'cart.park',
    'cart.recall_any',
    'tender.cash',
    'tender.card_manual',
    'tender.card_edc',
    'tender.aba',
    'tender.khqr_assert',
    'shift.open',
    'shift.close',
    'shift.view_variance',
    'refund.create',
    'report.z',
    'edc.settle',
    'stock.read',
    'label.print',
    'stock.grn',
    'stock.writeoff',
    'stock.count',
    'product.price',
    'product.discount',
    'promo.manage',
    'report.admin',
    'report.export'
  ],
  admin: []
}

export function hashPin(pin: string): string {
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
    admin: [...new Set([...PERMS.manager, 'admin.users', 'report.admin', 'report.export', 'stock.grn', 'stock.writeoff', 'stock.count'])]
  }
}

const ROLE_NAMES: Record<string, string> = {
  cashier: 'Cashier',
  inventory: 'Inventory',
  manager: 'Manager',
  admin: 'Admin'
}

export const BUILTIN_ROLES = ['cashier', 'inventory', 'manager', 'admin']

export const ROLE_LOGINS: { id: string; username: string; name: string; pin: string; role: string; shiftNo: number | null }[] = [
  { id: '33333333-3333-4333-8333-333333333331', username: 'cashier', name: 'Cashier', pin: '1234', role: 'cashier', shiftNo: 1 },
  { id: '33333333-3333-4333-8333-333333333333', username: 'inventory', name: 'Inventory', pin: '1357', role: 'inventory', shiftNo: null },
  { id: '33333333-3333-4333-8333-333333333332', username: 'manager', name: 'Manager', pin: '2468', role: 'manager', shiftNo: null },
  { id: '33333333-3333-4333-8333-333333333334', username: 'admin', name: 'Admin', pin: '3579', role: 'admin', shiftNo: null }
]

export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 24)
}

export const PERM_OPTIONS: { id: string; labelEn: string; labelKm: string }[] = [
  { id: 'sale.create', labelEn: 'Sell', labelKm: 'លក់' },
  { id: 'cart.park', labelEn: 'Park sale', labelKm: 'ផ្អាកការលក់' },
  { id: 'cart.recall_any', labelEn: 'Recall any sale', labelKm: 'ហៅការលក់ណាមួយ' },
  { id: 'tender.cash', labelEn: 'Cash pay', labelKm: 'បង់សាច់ប្រាក់' },
  { id: 'tender.card_manual', labelEn: 'Card slip', labelKm: 'ប័ណ្ណកាត' },
  { id: 'tender.card_edc', labelEn: 'Card terminal', labelKm: 'ម៉ាស៊ីនកាត' },
  { id: 'tender.aba', labelEn: 'ABA pay', labelKm: 'បង់ ABA' },
  { id: 'tender.khqr_assert', labelEn: 'Confirm ABA', labelKm: 'បញ្ជាក់ ABA' },
  { id: 'shift.open', labelEn: 'Open shift', labelKm: 'បើកវេន' },
  { id: 'shift.close', labelEn: 'Close shift', labelKm: 'បិទវេន' },
  { id: 'shift.view_variance', labelEn: 'See cash variance', labelKm: 'មើលលម្អៀងសាច់ប្រាក់' },
  { id: 'refund.create', labelEn: 'Refund', labelKm: 'សងប្រាក់' },
  { id: 'report.z', labelEn: 'X report', labelKm: 'របាយការណ៍វេន' },
  { id: 'edc.settle', labelEn: 'Settle card', labelKm: 'បិទកាត' },
  { id: 'stock.read', labelEn: 'See stock', labelKm: 'មើលស្តុក' },
  { id: 'label.print', labelEn: 'Print label', labelKm: 'បោះពុម្ពស្លាក' },
  { id: 'stock.grn', labelEn: 'Add stock', labelKm: 'បន្ថែមស្តុក' },
  { id: 'stock.writeoff', labelEn: 'Write off', labelKm: 'កាត់ស្តុក' },
  { id: 'stock.count', labelEn: 'Count stock', labelKm: 'រាប់ស្តុក' },
  { id: 'product.price', labelEn: 'Set selling price', labelKm: 'កំណត់តម្លៃលក់' },
  { id: 'product.discount', labelEn: 'Item discount', labelKm: 'បញ្ចុះទំនិញ' },
  { id: 'promo.manage', labelEn: 'Promotions', labelKm: 'ប្រូម៉ូសិន' },
  { id: 'report.admin', labelEn: 'Reports', labelKm: 'របាយការណ៍' },
  { id: 'report.export', labelEn: 'Export', labelKm: 'នាំចេញ' }
]

function migrateAbaPermissions(db: Sql): void {
  db.prepare('INSERT OR IGNORE INTO permissions (perm) VALUES (?)').run('tender.aba')
  db.exec(
    `INSERT OR IGNORE INTO role_permissions (role_id, perm)
     SELECT role_id, 'tender.aba' FROM role_permissions WHERE perm = 'tender.khqr'`
  )
  db.exec(`DELETE FROM role_permissions WHERE perm = 'tender.khqr'`)
}

function ensurePermissions(db: Sql): void {
  const roles = rolePermissions()
  for (const role of Object.keys(roles)) {
    db.prepare('INSERT OR IGNORE INTO roles (id, name) VALUES (?, ?)').run(role, ROLE_NAMES[role] || role)
    db.prepare(`UPDATE roles SET name = ? WHERE id = ? AND (name IS NULL OR name = '')`).run(ROLE_NAMES[role] || role, role)
  }
  for (const perm of new Set([...Object.values(roles).flat(), ...PERM_OPTIONS.map((row) => row.id), 'admin.users'])) {
    db.prepare('INSERT OR IGNORE INTO permissions (perm) VALUES (?)').run(perm)
  }
  for (const [role, perms] of Object.entries(roles)) {
    db.prepare('DELETE FROM role_permissions WHERE role_id = ?').run(role)
    for (const perm of perms) db.prepare('INSERT INTO role_permissions (role_id, perm) VALUES (?, ?)').run(role, perm)
  }
}

export function migrate(db: Sql): void {
  db.exec(SCHEMA)
  const cols = db.prepare('PRAGMA table_info(inventory_batches)').all() as { name: string }[]
  if (!cols.some((col) => col.name === 'sell_price_usd')) {
    db.exec('ALTER TABLE inventory_batches ADD COLUMN sell_price_usd TEXT')
  }
  if (!cols.some((col) => col.name === 'supplier_id')) {
    db.exec('ALTER TABLE inventory_batches ADD COLUMN supplier_id TEXT')
  }
  if (!cols.some((col) => col.name === 'price_status')) {
    db.exec(`ALTER TABLE inventory_batches ADD COLUMN price_status TEXT NOT NULL DEFAULT 'approved'`)
  }
  const productCols = db.prepare('PRAGMA table_info(products)').all() as { name: string }[]
  if (!productCols.some((col) => col.name === 'supplier_id')) {
    db.exec('ALTER TABLE products ADD COLUMN supplier_id TEXT')
  }
  if (!productCols.some((col) => col.name === 'discount_kind')) {
    db.exec(`ALTER TABLE products ADD COLUMN discount_kind TEXT NOT NULL DEFAULT 'none'`)
  }
  if (!productCols.some((col) => col.name === 'discount_value')) {
    db.exec(`ALTER TABLE products ADD COLUMN discount_value TEXT NOT NULL DEFAULT '0'`)
  }
  if (!productCols.some((col) => col.name === 'photo_file')) {
    db.exec('ALTER TABLE products ADD COLUMN photo_file TEXT')
  }
  const userCols = db.prepare('PRAGMA table_info(users)').all() as { name: string }[]
  if (!userCols.some((col) => col.name === 'shift_no')) {
    db.exec('ALTER TABLE users ADD COLUMN shift_no INTEGER')
  }
  const hadUsername = userCols.some((col) => col.name === 'username')
  if (!hadUsername) {
    db.exec(`ALTER TABLE users ADD COLUMN username TEXT NOT NULL DEFAULT ''`)
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS users_username_uq ON users(username) WHERE username != ''`)
  const roleCols = db.prepare('PRAGMA table_info(roles)').all() as { name: string }[]
  if (!roleCols.some((col) => col.name === 'name')) {
    db.exec(`ALTER TABLE roles ADD COLUMN name TEXT NOT NULL DEFAULT ''`)
  }
  db.exec(
    `UPDATE inventory_batches SET sell_price_usd = (
       SELECT list_price FROM products WHERE products.id = inventory_batches.product_id
     ) WHERE sell_price_usd IS NULL OR sell_price_usd = ''`
  )
  const row = db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }
  if (row.n === 0) seed(db)
  ensurePermissions(db)
  migrateAbaPermissions(db)
  ensureRoleLogins(db, !hadUsername)
  ensureSuppliers(db)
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
    db.prepare('INSERT INTO roles (id, name) VALUES (?, ?)').run(role, ROLE_NAMES[role])
  }
  const adminPerms = [...new Set([...PERMS.manager, 'admin.users', 'report.admin', 'report.export', 'stock.grn', 'stock.writeoff', 'stock.count'])]
  PERMS.admin = adminPerms
  const allPerms = new Set<string>([...PERMS.cashier, ...PERMS.inventory, ...PERMS.manager, ...adminPerms])
  for (const perm of allPerms) db.prepare('INSERT INTO permissions (perm) VALUES (?)').run(perm)
  for (const [role, perms] of Object.entries(PERMS)) {
    for (const perm of perms) db.prepare('INSERT INTO role_permissions (role_id, perm) VALUES (?, ?)').run(role, perm)
  }
  for (const person of ROLE_LOGINS) {
    db.prepare('INSERT INTO users (id, username, display_name, pin_hash, role_id, shift_no) VALUES (?, ?, ?, ?, ?, ?)').run(
      person.id,
      person.username,
      person.name,
      hashPin(person.pin),
      person.role,
      person.shiftNo
    )
    db.prepare('INSERT INTO user_store_roles (user_id, role_id) VALUES (?, ?)').run(person.id, person.role)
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
    `INSERT INTO inventory_batches (id, product_id, batch_code, expiry_date, unit_cost_usd, sell_price_usd, received_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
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
    const price = products.find((p) => p[0] === pid)?.[5] || '0'
    batch.run(id, pid, code, exp, cost, price, now)
    move.run(`mv-${pid}`, pid, id, qty, cost, `seed-${pid}`, now, ROLE_LOGINS[0].id)
  }
  const beerPrice = products.find((p) => p[0] === 'p-beer')?.[5] || '0'
  batch.run('batch-beer-a', 'p-beer', 'BEER-SOON', soon, '0.4000', beerPrice, now)
  batch.run('batch-beer-b', 'p-beer', 'BEER-LATER', later, '0.4500', beerPrice, now)
  move.run('mv-beer-a', 'p-beer', 'batch-beer-a', '4.000', '0.4000', 'seed-beer-a', now, ROLE_LOGINS[0].id)
  move.run('mv-beer-b', 'p-beer', 'batch-beer-b', '20.000', '0.4500', 'seed-beer-b', now, ROLE_LOGINS[0].id)
  db.prepare(
    `INSERT INTO promotions (id, name_en, name_km, sku, buy_qty, save_usd) VALUES (?, ?, ?, ?, ?, ?)`
  ).run('promo-water', '2 waters save $0.10', 'ទឹក ២ បញ្ចុះ $0.10', 'WTR-500', '2', '0.1000')
  db.prepare(
    `INSERT INTO promotions (id, name_en, name_km, sku, buy_qty, save_usd) VALUES (?, ?, ?, ?, ?, ?)`
  ).run('promo-cola', '2 colas save $0.05', 'កូកា ២ បញ្ចុះ $0.05', 'COLA-330', '2', '0.0500')
  const insertSupplier = db.prepare(
    `INSERT INTO suppliers (id, name, contact_name, phone, email, address, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  )
  insertSupplier.run('sup-pp-wholesale', 'Phnom Penh Wholesale', 'Sok Dara', '012 345 678', 'wholesale@example.com', 'Phnom Penh', 'Drinks and grocery', now)
  insertSupplier.run('sup-fresh-farm', 'Fresh Farm Supply', 'Chantha Lim', '098 765 432', 'fresh@example.com', 'Kandal', 'Bread, eggs, and fresh goods', now)
}

function uniqueUsername(db: Sql, base: string, exceptId = ''): string {
  const root = normalizeUsername(base) || 'user'
  let name = root
  let n = 1
  while (db.prepare('SELECT id FROM users WHERE username = ? AND id != ?').get(name, exceptId) as { id: string } | undefined) {
    n += 1
    name = `${root}${n}`.slice(0, 24)
  }
  return name
}

function ensureRoleLogins(db: Sql, resetStaff: boolean): void {
  const users = db.prepare('SELECT id, username, display_name FROM users').all() as { id: string; username: string; display_name: string }[]
  for (const user of users) {
    if (user.username) continue
    db.prepare('UPDATE users SET username = ? WHERE id = ?').run(uniqueUsername(db, user.display_name, user.id), user.id)
  }
  for (const person of ROLE_LOGINS) {
    const taken = db.prepare('SELECT id FROM users WHERE username = ? AND id != ?').get(person.username, person.id) as { id: string } | undefined
    if (taken) {
      db.prepare('UPDATE users SET username = ? WHERE id = ?').run(uniqueUsername(db, `${person.username}-old`, taken.id), taken.id)
    }
    const existing = db.prepare('SELECT id, pin_hash FROM users WHERE id = ?').get(person.id) as { id: string; pin_hash: string } | undefined
    if (!existing) {
      db.prepare('INSERT INTO users (id, username, display_name, pin_hash, role_id, shift_no, active) VALUES (?, ?, ?, ?, ?, ?, 1)').run(
        person.id,
        person.username,
        person.name,
        hashPin(person.pin),
        person.role,
        person.shiftNo
      )
    } else if (resetStaff) {
      db.prepare('UPDATE users SET username = ?, display_name = ?, role_id = ?, shift_no = ?, active = 1 WHERE id = ?').run(
        person.username,
        person.name,
        person.role,
        person.shiftNo,
        person.id
      )
    } else {
      db.prepare('UPDATE users SET username = ?, role_id = ?, shift_no = COALESCE(shift_no, ?), active = 1 WHERE id = ?').run(
        person.username,
        person.role,
        person.shiftNo,
        person.id
      )
    }
    db.prepare('INSERT OR IGNORE INTO user_store_roles (user_id, role_id) VALUES (?, ?)').run(person.id, person.role)
    db.prepare('UPDATE user_store_roles SET role_id = ? WHERE user_id = ?').run(person.role, person.id)
  }
  if (resetStaff) {
    const keep = ROLE_LOGINS.map((person) => person.id)
    db.prepare(`UPDATE users SET active = 0 WHERE id NOT IN (${keep.map(() => '?').join(',')})`).run(...keep)
  }
}

function ensureSuppliers(db: Sql): void {
  const wholesale = db.prepare(`SELECT id FROM suppliers WHERE id = 'sup-pp-wholesale'`).get() as { id: string } | undefined
  const farm = db.prepare(`SELECT id FROM suppliers WHERE id = 'sup-fresh-farm'`).get() as { id: string } | undefined
  if (wholesale) {
    db.prepare(`UPDATE products SET supplier_id = 'sup-pp-wholesale' WHERE supplier_id IS NULL OR supplier_id = ''`).run()
  }
  if (farm) {
    db.prepare(`UPDATE products SET supplier_id = 'sup-fresh-farm' WHERE id IN ('p-bread', 'p-egg') AND (supplier_id IS NULL OR supplier_id = '' OR supplier_id = 'sup-pp-wholesale')`).run()
  }
  db.prepare(
    `UPDATE inventory_batches SET supplier_id = (SELECT supplier_id FROM products WHERE products.id = inventory_batches.product_id)
     WHERE supplier_id IS NULL OR supplier_id = ''`
  ).run()
}
