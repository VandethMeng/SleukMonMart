import net from 'node:net'
import { DeviceBridge, type EdcRequest, type EdcResponse } from './daemon/devices.ts'
import type { EdcSim } from '@sleuk/shared/types.ts'

export interface Hardware {
  mode: 'in-process' | 'tcp'
  printerStatus(): Promise<'ready' | 'paper' | 'offline'>
  print(bytes: Uint8Array): Promise<'printed' | 'paper' | 'offline'>
  kick(): Promise<'ok' | 'fail'>
  label(body: string): Promise<void>
  edc(req: EdcRequest): Promise<EdcResponse>
  setSim(sim: EdcSim): Promise<void>
  getSim(): EdcSim
}

export function localHardware(dataDir: string): Hardware {
  const bridge = new DeviceBridge(dataDir)
  return {
    mode: 'in-process',
    printerStatus: () => bridge.printerStatus(),
    print: (bytes) => bridge.print(bytes),
    kick: () => bridge.kick(),
    label: (body) => bridge.label(body),
    edc: (req) => bridge.edc(req),
    setSim: async (sim) => bridge.setSim(sim),
    getSim: () => bridge.sim
  }
}

export function connectDaemon(port = Number(process.env.DAEMON_PORT || 39711)): Promise<Hardware | null> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    let settled = false
    const fail = () => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(null)
    }
    const timer = setTimeout(fail, 350)
    socket.on('error', fail)
    socket.on('connect', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(new TcpHardware(socket))
    })
  })
}

class TcpHardware implements Hardware {
  mode: 'tcp' = 'tcp'
  private seq = 1
  private buf = ''
  private sim: EdcSim = 'approve'
  private waiters = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()

  constructor(private socket: net.Socket) {
    socket.on('data', (chunk) => {
      this.buf += chunk.toString('utf8')
      let nl = this.buf.indexOf('\n')
      while (nl >= 0) {
        const line = this.buf.slice(0, nl)
        this.buf = this.buf.slice(nl + 1)
        const msg = JSON.parse(line) as { id: number; result?: unknown; error?: string }
        const waiter = this.waiters.get(msg.id)
        if (waiter) {
          this.waiters.delete(msg.id)
          if (msg.error) waiter.reject(new Error(msg.error))
          else waiter.resolve(msg.result)
        }
        nl = this.buf.indexOf('\n')
      }
    })
  }

  private call<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    const id = this.seq++
    return new Promise((resolve, reject) => {
      this.waiters.set(id, { resolve: resolve as (v: unknown) => void, reject })
      this.socket.write(JSON.stringify({ id, method, params }) + '\n')
    })
  }

  printerStatus() {
    return this.call<{ status: 'ready' | 'paper' | 'offline' }>('printer.status').then((r) => r.status)
  }
  print(bytes: Uint8Array) {
    return this.call<{ status: 'printed' | 'paper' | 'offline' }>('printer.print', {
      bytesBase64: Buffer.from(bytes).toString('base64')
    }).then((r) => r.status)
  }
  kick() {
    return this.call<{ status: 'ok' | 'fail' }>('drawer.kick').then((r) => r.status)
  }
  label(body: string) {
    return this.call('label.print', { body }).then(() => undefined)
  }
  edc(req: EdcRequest) {
    return this.call<EdcResponse>('edc.request', { ...req })
  }
  async setSim(sim: EdcSim) {
    this.sim = sim
    await this.call('edc.setSim', { sim })
  }
  getSim() {
    return this.sim
  }
}
