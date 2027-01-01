import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'
import cors from '@fastify/cors'
import { migrate } from './schema.ts'
import { openDatabase } from './sqlite.ts'
import { connectDaemon, localHardware, type Hardware } from './hardware.ts'
import { PosService } from './service.ts'
import { ExtensionRegistry } from './extensions/host.ts'
import { renderReceipt } from './receipt-render.ts'
import { toCsv } from './export.ts'
import { toXlsx } from './xlsx.ts'
import type { ExportTable } from './export.ts'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../..')
const dataDir = join(repoRoot, 'data')
mkdirSync(dataDir, { recursive: true })

const db = openDatabase(join(dataDir, 'pos.sqlite'))
migrate(db)

const hardware: Hardware = (await connectDaemon()) ?? localHardware(dataDir)
const service = new PosService(db, hardware)
mkdirSync(join(dataDir, 'receipts'), { recursive: true })
mkdirSync(join(dataDir, 'product-photos'), { recursive: true })
service.photoDir = join(dataDir, 'product-photos')
service.rasterize = async (doc) => {
  const rendered = await renderReceipt(doc)
  writeFileSync(join(dataDir, 'receipts', `ticket-${doc.ticketNo}.png`), rendered.png)
  return {
    width: rendered.width,
    height: rendered.height,
    rgbaBase64: Buffer.from(rendered.rgba).toString('base64')
  }
}
const registry = new ExtensionRegistry(service)

type Session = NonNullable<ReturnType<PosService['exportSession']>>
const sessions = new Map<string, Session>()
let activeToken: string | null = null

let chain: Promise<unknown> = Promise.resolve()
function serial<T>(fn: () => T | Promise<T>): Promise<T> {
  const run = chain.then(fn, fn)
  chain = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

function bearer(header?: string): string | null {
  if (!header?.startsWith('Bearer ')) return null
  return header.slice(7)
}

const app = Fastify({ logger: false, bodyLimit: 8 * 1024 * 1024 })
await app.register(cors, { origin: true })

const loaded = await registry.load(app, join(repoRoot, 'backend', 'extensions'))
for (const hook of registry.routeHooks) hook(app)

app.get('/api/health', async () => ({
  ok: true,
  hardware: hardware.mode,
  extensions: loaded
}))

app.get('/api/extensions', async () => registry.catalog())

app.get('/api/cdp', async () =>
  serial(() => {
    if (activeToken && sessions.has(activeToken)) service.importSession(sessions.get(activeToken)!)
    else service.importSession(null)
    service.tick()
    const snap = service.cdp()
    if (activeToken) {
      const next = service.exportSession()
      if (next) sessions.set(activeToken, next)
    }
    return snap
  })
)

app.post('/api/auth/login', async (req, reply) => {
  const body = req.body as { username?: string; pin?: string }
  const username = String(body?.username || '')
  const pin = String(body?.pin || '')
  return serial(() => {
    service.importSession(null)
    const result = service.login(username, pin)
    if (!result.ok) return reply.code(401).send(result)
    const token = randomUUID()
    const session = service.exportSession()
    if (session) sessions.set(token, session)
    activeToken = token
    return { ...result, token }
  })
})

app.addHook('preHandler', async (req, reply) => {
  if (!req.url.startsWith('/api/')) return
  if (req.url.startsWith('/api/health') || req.url.startsWith('/api/extensions') || req.url.startsWith('/api/cdp') || req.url.startsWith('/api/auth/login')) return
  const token = bearer(req.headers.authorization)
  if (!token || !sessions.has(token)) return reply.code(401).send({ ok: false, error: 'Sign in first', code: 'AUTH' })
  ;(req as { token?: string }).token = token
})

function authed<T>(req: { token?: string }, fn: () => T | Promise<T>): Promise<T> {
  return serial(async () => {
    const token = req.token!
    service.importSession(sessions.get(token) ?? null)
    const result = await fn()
    const next = service.exportSession()
    if (next) sessions.set(token, next)
    else sessions.delete(token)
    activeToken = token
    return result
  })
}

app.post('/api/auth/logout', async (req) =>
  authed(req as { token?: string }, () => {
    const result = service.logout()
    if (result.ok) activeToken = null
    return result
  })
)

app.get('/api/snapshot', async (req) => authed(req as { token?: string }, () => ({ ok: true, snapshot: service.snapshot() })))
app.get('/api/products', async (req) =>
  authed(req as { token?: string }, () => {
    const session = service.exportSession()
    if (!session?.perms.includes('sale.create') && !session?.perms.includes('stock.read')) {
      return { ok: false, error: 'Not allowed for this role', code: 'FORBIDDEN' }
    }
    return { ok: true, products: service.listProducts() }
  })
)

app.post('/api/shift/open', async (req) => {
  const body = req.body as { usd?: string; khr?: string }
  return authed(req as { token?: string }, () => service.openShift(body.usd || '0', body.khr || '0'))
})

app.post('/api/shift/close', async (req) => {
  const body = req.body as { usd?: string; khr?: string }
  return authed(req as { token?: string }, () => service.closeShift(body.usd || '0', body.khr || '0'))
})

app.post('/api/sale/scan', async (req) => {
  const body = req.body as { code?: string; qty?: string }
  return authed(req as { token?: string }, () => service.scan(body.code || '', body.qty || '1'))
})

app.post('/api/sale/add', async (req) => {
  const body = req.body as { productId?: string; qty?: string }
  return authed(req as { token?: string }, () => service.addProduct(body.productId || '', body.qty || '1'))
})

app.post('/api/sale/age', async (req) => {
  const body = req.body as { productId?: string; qty?: string }
  return authed(req as { token?: string }, () => service.confirmAge(body.productId || '', body.qty || '1'))
})

app.post('/api/sale/qty', async (req) => {
  const body = req.body as { lineId?: string; qty?: string }
  return authed(req as { token?: string }, () => service.setQty(body.lineId || '', body.qty || '0'))
})

app.post('/api/sale/park', async (req) => {
  const body = req.body as { label?: string }
  return authed(req as { token?: string }, () => service.park(body.label || 'Held'))
})

app.post('/api/sale/recall', async (req) => {
  const body = req.body as { orderId?: string }
  return authed(req as { token?: string }, () => service.recall(body.orderId || ''))
})

app.post('/api/sale/void', async (req) => authed(req as { token?: string }, () => service.voidOrder()))

app.post('/api/cash/quote', async (req) => {
  const body = req.body as { amount?: string; currency?: 'USD' | 'KHR' }
  return authed(req as { token?: string }, () => service.quote(body.amount || '0', body.currency === 'KHR' ? 'KHR' : 'USD'))
})

app.post('/api/tenders/:id', async (req, reply) => {
  const id = (req.params as { id: string }).id
  const tender = registry.tenders.get(id)
  if (!tender) return reply.code(404).send({ ok: false, error: `Unknown tender ${id}` })
  const input = (req.body || {}) as Record<string, string>
  if (!input.idempotencyKey) input.idempotencyKey = randomUUID()
  return authed(req as { token?: string }, async () => {
    const session = service.exportSession()
    if (!session?.perms.includes(tender.permission)) {
      return { ok: false, error: 'Not allowed for this role', code: 'FORBIDDEN', snapshot: service.snapshot() }
    }
    return tender.capture(service, input)
  })
})

app.post('/api/khqr/cancel', async (req) => authed(req as { token?: string }, () => service.cancelKhqr()))
app.post('/api/khqr/assert', async (req) => authed(req as { token?: string }, () => service.assertKhqr()))
app.post('/api/aba/cancel', async (req) => authed(req as { token?: string }, () => service.cancelKhqr()))
app.post('/api/aba/confirm', async (req) => authed(req as { token?: string }, () => service.assertKhqr()))

app.post('/api/card/inquiry', async (req) => {
  const body = req.body as { paymentId?: string }
  return authed(req as { token?: string }, () => service.inquiry(body.paymentId || ''))
})

app.post('/api/card/resolve', async (req) => {
  const body = req.body as { paymentId?: string; rrn?: string; auth?: string; brand?: string }
  return authed(req as { token?: string }, () =>
    service.resolveCard({ paymentId: body.paymentId || '', rrn: body.rrn || '', auth: body.auth || '', brand: body.brand || 'CARD' })
  )
})

app.get('/api/report/x', async (req) => authed(req as { token?: string }, () => service.xReport()))
app.get('/api/dashboard', async (req) => authed(req as { token?: string }, () => service.roleDashboard()))
app.get('/api/admin/stock', async (req) => authed(req as { token?: string }, () => service.adminStock()))
app.get('/api/promotions', async (req) => authed(req as { token?: string }, () => service.listPromotions()))
app.post('/api/promotions', async (req) => {
  const body = req.body as { id?: string; sku?: string; buyQty?: string; saveUsd?: string; nameEn?: string; nameKm?: string; active?: boolean }
  return authed(req as { token?: string }, () =>
    service.savePromotion({
      id: body.id,
      sku: body.sku || '',
      buyQty: body.buyQty || '',
      saveUsd: body.saveUsd || '',
      nameEn: body.nameEn || '',
      nameKm: body.nameKm || '',
      active: body.active
    })
  )
})
app.post('/api/promotions/active', async (req) => {
  const body = req.body as { id?: string; active?: boolean }
  return authed(req as { token?: string }, () => service.setPromotionActive(body.id || '', Boolean(body.active)))
})
app.get('/api/admin/sales', async (req) => authed(req as { token?: string }, () => service.adminSales()))
app.get('/api/admin/imports', async (req) => authed(req as { token?: string }, () => service.adminImports()))
app.get('/api/admin/shifts', async (req) => authed(req as { token?: string }, () => service.adminShifts()))
app.get('/api/admin/staff', async (req) => authed(req as { token?: string }, () => service.listStaff()))
app.post('/api/admin/users', async (req) => {
  const body = req.body as { id?: string; username?: string; name?: string; pin?: string; role?: string; shiftNo?: string | number | null; active?: boolean }
  return authed(req as { token?: string }, () => service.saveUser(body || {}))
})
app.post('/api/admin/roles', async (req) => {
  const body = req.body as { id?: string; name?: string; perms?: string[] }
  return authed(req as { token?: string }, () => service.saveRole(body || {}))
})
app.get('/api/admin/export', async (req, reply) => {
  const query = req.query as { kind?: string; format?: string }
  return authed(req as { token?: string }, () => {
    const result = service.adminExport(query.kind || 'products')
    if (!result.ok || !result.data) {
      return reply.code(result.ok ? 400 : result.code === 'FORBIDDEN' ? 403 : 401).send(result)
    }
    const format = query.format === 'xls' || query.format === 'xlsx' ? 'xlsx' : 'csv'
    const slug = query.kind === 'outofstock' ? 'out-of-stock' : query.kind === 'purchase' ? 'purchase-list' : 'products'
    const body = format === 'xlsx' ? toXlsx(result.data) : toCsv(result.data)
    return reply
      .header('Content-Type', format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="sleuk-${slug}.${format}"`)
      .send(body)
  })
})
app.get('/api/orders/recent', async (req) =>
  authed(req as { token?: string }, () => {
    const session = service.exportSession()
    if (!session?.perms.includes('report.z')) return { ok: false, error: 'Not allowed for this role', code: 'FORBIDDEN' }
    return { ok: true, orders: service.recentOrders() }
  })
)
app.post('/api/orders/:id/refund', async (req) => {
  const id = (req.params as { id: string }).id
  return authed(req as { token?: string }, () => service.refundOrder(id))
})

app.get('/api/stock', async (req) =>
  authed(req as { token?: string }, () => {
    const session = service.exportSession()
    if (!session?.perms.includes('stock.read')) return { ok: false, error: 'Not allowed for this role', code: 'FORBIDDEN' }
    return { ok: true, rows: service.stockList() }
  })
)

app.get('/api/stock/lookup', async (req) => {
  const query = req.query as { code?: string }
  return authed(req as { token?: string }, () => service.lookupStockCode(query.code || ''))
})
app.get('/api/stock/changes', async (req) => authed(req as { token?: string }, () => service.stockChanges()))
app.get('/api/stock/suppliers', async (req) => authed(req as { token?: string }, () => service.listSuppliers()))
app.post('/api/stock/suppliers', async (req) => {
  const body = req.body as {
    id?: string
    name: string
    contactName: string
    phone: string
    email: string
    address: string
    notes: string
  }
  return authed(req as { token?: string }, () => service.saveSupplier(body))
})

app.post('/api/stock/receive', async (req) => {
  const body = req.body as { productId: string; qty: string; cost: string; price: string; expiry: string; batchCode: string; supplierId: string }
  return authed(req as { token?: string }, () => service.receive(body))
})

app.get('/api/stock/receive-template', async (req, reply) =>
  authed(req as { token?: string }, () => {
    const result = service.receiveTemplate()
    if (!result.ok || !result.data) {
      return reply.code(result.code === 'FORBIDDEN' ? 403 : 401).send(result)
    }
    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', 'attachment; filename="sleuk-stock-import.xlsx"')
      .send(toXlsx(result.data as ExportTable))
  })
)

app.post('/api/stock/receive-import', async (req) => {
  const body = req.body as { filename?: string; dataBase64?: string }
  return authed(req as { token?: string }, () => service.importStock(body.filename || 'stock.xlsx', body.dataBase64 || ''))
})

app.post('/api/stock/product', async (req) => {
  const body = req.body as {
    sku?: string
    nameEn: string
    nameKm: string
    category: string
    price: string
    barcode: string
    qty: string
    cost: string
    expiry: string
    batchCode: string
    supplierId: string
  }
  return authed(req as { token?: string }, () => service.createProduct(body))
})

app.post('/api/receipt/print', async (req) => {
  const body = req.body as { orderId?: string }
  return authed(req as { token?: string }, () => service.printReceipt(body.orderId || ''))
})

app.post('/api/stock/photo', async (req) => {
  const body = req.body as { productId?: string; mime?: string; dataBase64?: string }
  return authed(req as { token?: string }, () => service.saveProductPhoto(body.productId || '', body.mime || '', body.dataBase64 || ''))
})

app.get('/api/stock/photo/:id', async (req, reply) => {
  const id = (req.params as { id: string }).id
  return authed(req as { token?: string }, () => {
    const photo = service.productPhoto(id)
    if (!photo.ok) return reply.code(photo.code === 'FORBIDDEN' ? 403 : 404).send(photo)
    return reply.header('Content-Type', photo.mime).send(photo.bytes)
  })
})

app.get('/api/stock/pending-prices', async (req) => authed(req as { token?: string }, () => service.pendingPrices()))

app.post('/api/stock/price', async (req) => {
  const body = req.body as { productId?: string; price?: string }
  return authed(req as { token?: string }, () => service.setSellingPrice(body.productId || '', body.price || ''))
})

app.post('/api/stock/discount', async (req) => {
  const body = req.body as { productId?: string; kind?: string; value?: string }
  return authed(req as { token?: string }, () => service.setItemDiscount(body.productId || '', body.kind || 'none', body.value || '0'))
})

app.post('/api/stock/writeoff', async (req) => {
  const body = req.body as { productId: string; qty: string; reason: 'damage' | 'shrink' | 'expiry_writeoff' }
  return authed(req as { token?: string }, () => service.writeOff(body))
})

app.post('/api/stock/count', async (req) => {
  const body = req.body as { productId: string; counted: string }
  return authed(req as { token?: string }, () => service.cycleCount(body.productId, body.counted))
})

app.post('/api/labels', async (req) => {
  const body = req.body as { productId: string; copies?: number }
  return authed(req as { token?: string }, () => service.printLabel(body.productId, body.copies || 1))
})

app.post('/api/edc/sim', async (req) => {
  const body = req.body as { sim: 'approve' | 'decline' | 'timeout' | 'inquiry_found' | 'inquiry_absent' }
  return authed(req as { token?: string }, () => service.setSim(body.sim))
})

setInterval(() => {
  void serial(async () => {
    if (activeToken && sessions.has(activeToken)) service.importSession(sessions.get(activeToken)!)
    service.tick()
    await service.flushPrint()
    await service.refreshHardware()
  })
}, 1500)

const port = Number(process.env.PORT || 8787)
const host = process.env.HOST || '127.0.0.1'
await app.listen({ port, host })
console.log(`POS backend http://${host}:${port}`)
console.log(`extensions: ${loaded.join(', ')}`)
