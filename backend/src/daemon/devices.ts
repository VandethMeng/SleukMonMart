import net from 'node:net'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  DLE_EOT_OFFLINE,
  DLE_EOT_PAPER,
  DRAWER_PIN2,
  coverOpen,
  paperFromStatus
} from '@sleuk/shared/escpos.ts'
import type { EdcSim } from '@sleuk/shared/types.ts'

export interface EdcResponse {
  status: 'approved' | 'declined' | 'timeout_unknown'
  rrn?: string
  auth?: string
  brand?: string
  responseCode: string
  responseText: string
}

export interface EdcRequest {
  command: 'SALE' | 'INQUIRY' | 'VOID' | 'REFUND'
  amountMinor: number
  currency: string
  key: string
  rrn?: string
}

const memory = new Map<string, EdcResponse>()

export class DeviceBridge {
  sim: EdcSim = 'approve'
  printer: 'ready' | 'paper' | 'offline' = 'ready'
  dataDir: string

  constructor(dataDir: string) {
    this.dataDir = dataDir
    mkdirSync(join(dataDir, 'receipts'), { recursive: true })
    mkdirSync(join(dataDir, 'labels'), { recursive: true })
  }

  setSim(sim: EdcSim): void {
    this.sim = sim
  }

  async printerStatus(): Promise<'ready' | 'paper' | 'offline'> {
    const host = process.env.PRINTER_HOST
    if (!host) return this.printer
    try {
      const buf = await tcpRoundtrip(host, Number(process.env.PRINTER_PORT || 9100), DLE_EOT_PAPER, 400)
      const paper = paperFromStatus(buf[0] ?? 0x12)
      if (paper === 'out') return 'paper'
      const off = await tcpRoundtrip(host, Number(process.env.PRINTER_PORT || 9100), DLE_EOT_OFFLINE, 400)
      if (coverOpen(off[0] ?? 0)) return 'offline'
      return 'ready'
    } catch {
      return 'offline'
    }
  }

  async print(bytes: Uint8Array): Promise<'printed' | 'paper' | 'offline'> {
    const status = await this.printerStatus()
    if (status !== 'ready') return status
    const host = process.env.PRINTER_HOST
    const file = join(this.dataDir, 'receipts', `${Date.now()}.bin`)
    writeFileSync(file, bytes)
    if (!host) return 'printed'
    try {
      await tcpRoundtrip(host, Number(process.env.PRINTER_PORT || 9100), bytes, 4000)
      return 'printed'
    } catch {
      return 'offline'
    }
  }

  async kick(): Promise<'ok' | 'fail'> {
    const host = process.env.PRINTER_HOST
    if (!host) {
      writeFileSync(join(this.dataDir, 'receipts', `${Date.now()}-drawer.bin`), DRAWER_PIN2)
      return 'ok'
    }
    try {
      await tcpRoundtrip(host, Number(process.env.PRINTER_PORT || 9100), DRAWER_PIN2, 1500)
      return 'ok'
    } catch {
      return 'fail'
    }
  }

  async label(body: string): Promise<void> {
    const file = join(this.dataDir, 'labels', `${Date.now()}.txt`)
    writeFileSync(file, body)
    const host = process.env.LABELER_HOST
    if (!host) return
    await tcpRoundtrip(host, Number(process.env.LABELER_PORT || 9100), new TextEncoder().encode(body), 4000)
  }

  async edc(req: EdcRequest): Promise<EdcResponse> {
    const host = process.env.EDC_HOST
    if (host) return liveEdc(host, Number(process.env.EDC_PORT || 9101), req)
    return simEdc(this, req)
  }
}

function simEdc(bridge: DeviceBridge, req: EdcRequest): Promise<EdcResponse> {
  const wait = req.command === 'INQUIRY' ? 200 : 700
  return new Promise((resolve) => {
    setTimeout(() => {
      if (req.command === 'INQUIRY') {
        const prior = memory.get(req.key)
        if (bridge.sim === 'inquiry_found' || (prior && bridge.sim === 'approve')) {
          const found = prior ?? approve(req)
          memory.set(req.key, found)
          resolve(found)
          return
        }
        if (bridge.sim === 'inquiry_absent' || bridge.sim === 'decline') {
          resolve({ status: 'declined', responseCode: '25', responseText: 'Not found' })
          return
        }
        resolve({ status: 'timeout_unknown', responseCode: 'TO', responseText: 'Inquiry timeout' })
        return
      }
      if (bridge.sim === 'decline') {
        resolve({ status: 'declined', responseCode: '51', responseText: 'Declined' })
        return
      }
      if (bridge.sim === 'timeout' || bridge.sim === 'inquiry_found' || bridge.sim === 'inquiry_absent') {
        memory.set(req.key, approve(req))
        resolve({ status: 'timeout_unknown', responseCode: 'TO', responseText: 'Host timeout' })
        return
      }
      const ok = approve(req)
      memory.set(req.key, ok)
      resolve(ok)
    }, wait)
  })
}

function approve(req: EdcRequest): EdcResponse {
  const n = Math.floor(Math.random() * 900000 + 100000)
  return {
    status: 'approved',
    rrn: String(n),
    auth: String(n).slice(0, 6),
    brand: 'VISA',
    responseCode: '00',
    responseText: req.command === 'VOID' ? 'Voided' : 'Approved'
  }
}

function frame(fields: string[]): Uint8Array {
  const body = new TextEncoder().encode(fields.join(String.fromCharCode(0x1c)))
  const withEtx = new Uint8Array(body.length + 1)
  withEtx.set(body, 0)
  withEtx[body.length] = 0x03
  let lrc = 0
  for (const b of withEtx) lrc ^= b
  const out = new Uint8Array(withEtx.length + 2)
  out[0] = 0x02
  out.set(withEtx, 1)
  out[out.length - 1] = lrc
  return out
}

function liveEdc(host: string, port: number, req: EdcRequest): Promise<EdcResponse> {
  const fields = [req.command, req.currency, String(req.amountMinor), req.key, req.rrn || '']
  return new Promise((resolve) => {
    const socket = net.connect({ host, port })
    const chunks: Buffer[] = []
    const timer = setTimeout(() => {
      socket.destroy()
      resolve({ status: 'timeout_unknown', responseCode: 'TO', responseText: 'Socket timeout' })
    }, 65000)
    socket.on('connect', () => socket.write(frame(fields)))
    socket.on('data', (buf) => {
      chunks.push(buf)
      const all = Buffer.concat(chunks)
      const etx = all.indexOf(0x03)
      if (all[0] === 0x02 && etx > 0 && all.length > etx + 1) {
        clearTimeout(timer)
        socket.end()
        const body = all.subarray(1, etx).toString('ascii').split(String.fromCharCode(0x1c))
        const code = body[1] || '96'
        if (code === '00') {
          resolve({
            status: 'approved',
            responseCode: code,
            responseText: body[2] || 'Approved',
            auth: body[3],
            rrn: body[4],
            brand: body[5] || 'CARD'
          })
        } else if (code === 'TO' || code === '91') {
          resolve({ status: 'timeout_unknown', responseCode: code, responseText: body[2] || 'Timeout' })
        } else {
          resolve({ status: 'declined', responseCode: code, responseText: body[2] || 'Declined' })
        }
      }
    })
    socket.on('error', () => {
      clearTimeout(timer)
      resolve({ status: 'timeout_unknown', responseCode: 'TO', responseText: 'EDC unreachable' })
    })
  })
}

function tcpRoundtrip(host: string, port: number, bytes: Uint8Array, timeoutMs: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port })
    const chunks: Buffer[] = []
    const timer = setTimeout(() => {
      socket.destroy()
      if (chunks.length) resolve(Buffer.concat(chunks))
      else reject(new Error('timeout'))
    }, timeoutMs)
    socket.on('connect', () => socket.write(bytes))
    socket.on('data', (buf) => chunks.push(buf))
    socket.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    socket.on('close', () => {
      clearTimeout(timer)
      resolve(Buffer.concat(chunks))
    })
  })
}
