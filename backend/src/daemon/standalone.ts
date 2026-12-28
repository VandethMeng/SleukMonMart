import net from 'node:net'
import { join } from 'node:path'
import { DeviceBridge } from './devices.ts'

const bridge = new DeviceBridge(join(process.cwd(), process.cwd().endsWith('backend') ? '..' : '.', 'data'))
const port = Number(process.env.DAEMON_PORT || 39711)

const server = net.createServer((socket) => {
  let buf = ''
  socket.on('data', (chunk) => {
    buf += chunk.toString('utf8')
    let nl = buf.indexOf('\n')
    while (nl >= 0) {
      const line = buf.slice(0, nl)
      buf = buf.slice(nl + 1)
      void handle(line, socket)
      nl = buf.indexOf('\n')
    }
  })
})

async function handle(line: string, socket: net.Socket): Promise<void> {
  let id: unknown = null
  try {
    const msg = JSON.parse(line) as { id: number; method: string; params?: Record<string, unknown> }
    id = msg.id
    const params = msg.params || {}
    let result: unknown
    if (msg.method === 'printer.print') {
      const bytes = Uint8Array.from(Buffer.from(String(params.bytesBase64 || ''), 'base64'))
      result = { status: await bridge.print(bytes) }
    } else if (msg.method === 'printer.status') {
      result = { status: await bridge.printerStatus() }
    } else if (msg.method === 'drawer.kick') {
      result = { status: await bridge.kick() }
    } else if (msg.method === 'label.print') {
      await bridge.label(String(params.body || ''))
      result = { status: 'printed' }
    } else if (msg.method === 'edc.request') {
      result = await bridge.edc({
        command: params.command as 'SALE',
        amountMinor: Number(params.amountMinor),
        currency: String(params.currency),
        key: String(params.key),
        rrn: params.rrn ? String(params.rrn) : undefined
      })
    } else if (msg.method === 'edc.setSim') {
      bridge.setSim(params.sim as 'approve')
      result = { sim: bridge.sim }
    } else if (msg.method === 'health') {
      result = { ok: true, sim: bridge.sim }
    } else {
      throw new Error(`Unknown method ${msg.method}`)
    }
    socket.write(JSON.stringify({ id, result }) + '\n')
  } catch (error) {
    socket.write(JSON.stringify({ id, error: error instanceof Error ? error.message : 'daemon error' }) + '\n')
  }
}

server.listen(port, '127.0.0.1', () => {
  console.log(`hardware daemon listening on 127.0.0.1:${port}`)
})
