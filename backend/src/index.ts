import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'
import cors from '@fastify/cors'
import { migrate } from './schema.ts'
import { openDatabase } from './sqlite.ts'
import { connectDaemon, localHardware, type Hardware } from './hardware.ts'
import { PosService } from './service.ts'
import { ExtensionRegistry } from './extensions/host.ts'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../..')
const dataDir = join(repoRoot, 'data')
mkdirSync(dataDir, { recursive: true })

const db = openDatabase(join(dataDir, 'pos.sqlite'))
migrate(db)

const hardware: Hardware = (await connectDaemon()) ?? localHardware(dataDir)
const service = new PosService(db, hardware)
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

const app = Fastify({ logger: false })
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
    service.tick()
    return service.cdp()
  })
)

app.post('/api/auth/login', async (req, reply) => {
  const pin = String((req.body as { pin?: string })?.pin || '')
  return serial(() => {
    service.importSession(null)
    const result = service.login(pin)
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
    activeToken = null
    return result
  })
)

app.get('/api/snapshot', async (req) => authed(req as { token?: string }, () => ({ ok: true, snapshot: service.snapshot() })))
app.get('/api/products', async (req) => authed(req as { token?: string }, () => ({ ok: true, products: service.listProducts() })))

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
app.get('/api/admin/stock', async (req) => authed(req as { token?: string }, () => service.adminStock()))
app.get('/api/admin/sales', async (req) => authed(req as { token?: string }, () => service.adminSales()))
app.get('/api/admin/imports', async (req) => authed(req as { token?: string }, () => service.adminImports()))
app.get('/api/orders/recent', async (req) => authed(req as { token?: string }, () => ({ ok: true, orders: service.recentOrders() })))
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

app.post('/api/stock/receive', async (req) => {
  const body = req.body as { productId: string; qty: string; cost: string; expiry: string; batchCode: string }
  return authed(req as { token?: string }, () => service.receive(body))
})

app.post('/api/stock/product', async (req) => {
  const body = req.body as {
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
  }
  return authed(req as { token?: string }, () => service.createProduct(body))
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
await app.listen({ port, host: '127.0.0.1' })
console.log(`POS backend http://127.0.0.1:${port}`)
console.log(`extensions: ${loaded.join(', ')}`)
