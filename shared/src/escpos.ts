export const ESC_INIT = Uint8Array.of(0x1b, 0x40)
export const DRAWER_PIN2 = Uint8Array.of(0x1b, 0x70, 0x00, 0x32, 0x32)
export const DRAWER_PIN5 = Uint8Array.of(0x1b, 0x70, 0x01, 0x32, 0x32)
export const CUT_PARTIAL = Uint8Array.of(0x1d, 0x56, 0x42, 0x00)
export const DLE_EOT_PAPER = Uint8Array.of(0x10, 0x04, 0x04)
export const DLE_EOT_OFFLINE = Uint8Array.of(0x10, 0x04, 0x02)

export function concatBytes(parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(len)
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

export function paperFromStatus(byte: number): 'ok' | 'near' | 'out' {
  if ((byte & 0x60) === 0x60) return 'out'
  if ((byte & 0x0c) === 0x0c) return 'near'
  return 'ok'
}

export function coverOpen(byte: number): boolean {
  return (byte & 0x04) === 0x04
}

/** Pack RGBA into ESC/POS 1-bit, MSB first. Bit 1 is black. Width must be divisible by 8. */
export function packMono(width: number, height: number, rgba: Uint8Array): Uint8Array {
  if (width % 8 !== 0) throw new Error('Raster width must be a multiple of 8')
  const widthBytes = width / 8
  const out = new Uint8Array(widthBytes * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const lum = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]
      if (lum < 160) out[y * widthBytes + (x >> 3)] |= 0x80 >> (x & 7)
    }
  }
  return out
}

export function rasterBands(widthDots: number, packed: Uint8Array, maxRows = 256): Uint8Array[] {
  if (widthDots % 8 !== 0) throw new Error('Raster width must be a multiple of 8')
  const widthBytes = widthDots / 8
  if (packed.length % widthBytes !== 0) throw new Error('Packed raster length does not match width')
  const height = packed.length / widthBytes
  const bands: Uint8Array[] = []
  for (let y = 0; y < height; y += maxRows) {
    const rows = Math.min(maxRows, height - y)
    const slice = packed.subarray(y * widthBytes, (y + rows) * widthBytes)
    const header = Uint8Array.of(
      0x1d,
      0x76,
      0x30,
      0x00,
      widthBytes & 0xff,
      (widthBytes >> 8) & 0xff,
      rows & 0xff,
      (rows >> 8) & 0xff
    )
    const packet = new Uint8Array(header.length + slice.length)
    packet.set(header, 0)
    packet.set(slice, header.length)
    bands.push(packet)
  }
  return bands
}

export function receiptBytes(raster: Uint8Array, widthDots: number, kickDrawer: boolean): Uint8Array {
  const parts: Uint8Array[] = [ESC_INIT, ...rasterBands(widthDots, raster)]
  if (kickDrawer) parts.push(DRAWER_PIN2)
  parts.push(CUT_PARTIAL)
  return concatBytes(parts)
}

export function ecrFrame(fields: string[]): Uint8Array {
  const body = new TextEncoder().encode(fields.join(String.fromCharCode(0x1c)))
  const framed = new Uint8Array(body.length + 1)
  framed.set(body, 0)
  framed[body.length] = 0x03
  let lrc = 0
  for (const b of framed) lrc ^= b
  const out = new Uint8Array(framed.length + 2)
  out[0] = 0x02
  out.set(framed, 1)
  out[out.length - 1] = lrc
  return out
}

export function parseEcrFrame(buf: Uint8Array): string[] | null {
  if (buf.length < 4 || buf[0] !== 0x02) return null
  const etx = buf.indexOf(0x03)
  if (etx < 1 || etx + 1 >= buf.length) return null
  let lrc = 0
  for (let i = 1; i <= etx; i++) lrc ^= buf[i]
  if (lrc !== buf[etx + 1]) return null
  const body = new TextDecoder().decode(buf.subarray(1, etx))
  return body.split(String.fromCharCode(0x1c))
}

export function zplLabel(input: {
  widthDots: number
  heightDots: number
  sku: string
  name: string
  code: string
  price: string
  expiry: string
}): string {
  const name = input.name.replace(/[\^~]/g, ' ').slice(0, 28)
  return [
    '^XA',
    `^PW${input.widthDots}`,
    `^LL${input.heightDots}`,
    '^LH0,0',
    `^FO16,12^A0N,26,26^FD${input.sku} ${name}^FS`,
    `^FO16,48^BY2,2,70^BCN,70,Y,N,N^FD${input.code}^FS`,
    `^FO16,150^A0N,28,28^FDUSD ${input.price}^FS`,
    `^FO220,154^A0N,22,22^FDEXP ${input.expiry}^FS`,
    '^XZ',
    ''
  ].join('\n')
}

export function tsplLabel(input: { sku: string; code: string; price: string }): string {
  return [
    'SIZE 40 mm,30 mm',
    'GAP 2 mm,0 mm',
    'DIRECTION 1',
    'CLS',
    `TEXT 12,10,"0",0,1,1,"${input.sku}"`,
    `BARCODE 12,40,"128",70,1,0,2,2,"${input.code}"`,
    `TEXT 12,130,"0",0,1,1,"USD ${input.price}"`,
    'PRINT 1,1',
    ''
  ].join('\n')
}
