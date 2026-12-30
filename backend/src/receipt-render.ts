import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCanvas, GlobalFonts, loadImage, type SKRSContext2D } from '@napi-rs/canvas'
import type { ReceiptDoc } from '@sleuk/shared/types.ts'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../..')
const WIDTH = 576
const PAD = 28
const INK = '#14241c'
const MUTED = '#4d5b52'
const RULE = '#c8bba3'

let fontsReady = false

function ensureFonts(): void {
  if (fontsReady) return
  GlobalFonts.registerFromPath(join(repoRoot, 'frontend/public/fonts/KantumruyPro-Regular.ttf'), 'Kantumruy Pro')
  GlobalFonts.registerFromPath(join(repoRoot, 'frontend/public/fonts/Inter-Regular.ttf'), 'Inter')
  fontsReady = true
}

function setFont(ctx: SKRSContext2D, size: number, face: 'km' | 'en' = 'km'): void {
  ctx.font = `${size}px "${face === 'en' ? 'Inter' : 'Kantumruy Pro'}"`
}

function wrap(ctx: SKRSContext2D, text: string, maxWidth: number): string[] {
  if (!text) return []
  const words = text.split(/\s+/)
  const lines: string[] = []
  let current = ''
  for (const word of words) {
    const next = current ? `${current} ${word}` : word
    if (ctx.measureText(next).width <= maxWidth) current = next
    else {
      if (current) lines.push(current)
      current = word
    }
  }
  if (current) lines.push(current)
  return lines.length ? lines : [text]
}

function drawRule(ctx: SKRSContext2D, y: number): number {
  ctx.strokeStyle = RULE
  ctx.lineWidth = 2
  ctx.setLineDash([7, 6])
  ctx.beginPath()
  ctx.moveTo(PAD, y)
  ctx.lineTo(WIDTH - PAD, y)
  ctx.stroke()
  ctx.setLineDash([])
  return y + 18
}

function drawCenter(ctx: SKRSContext2D, text: string, y: number, size: number, color = INK, face: 'km' | 'en' = 'km'): number {
  setFont(ctx, size, face)
  ctx.fillStyle = color
  ctx.textAlign = 'center'
  ctx.fillText(text, WIDTH / 2, y)
  return y + size + 8
}

function drawPair(
  ctx: SKRSContext2D,
  km: string,
  en: string,
  y: number,
  sizeKm: number,
  sizeEn: number,
  align: 'left' | 'center' = 'left'
): number {
  ctx.textAlign = align
  const x = align === 'center' ? WIDTH / 2 : PAD
  setFont(ctx, sizeKm, 'km')
  ctx.fillStyle = INK
  ctx.fillText(km, x, y)
  y += sizeKm + 4
  setFont(ctx, sizeEn, 'en')
  ctx.fillStyle = MUTED
  ctx.fillText(en, x, y)
  return y + sizeEn + 10
}

function drawAmountRow(ctx: SKRSContext2D, km: string, en: string, amount: string, y: number, strong = false): number {
  const sizeKm = strong ? 28 : 22
  const sizeEn = strong ? 18 : 16
  ctx.textAlign = 'left'
  setFont(ctx, sizeKm, 'km')
  ctx.fillStyle = INK
  ctx.fillText(km, PAD, y)
  ctx.textAlign = 'right'
  setFont(ctx, sizeKm, 'en')
  ctx.fillText(amount, WIDTH - PAD, y)
  y += sizeKm + 3
  ctx.textAlign = 'left'
  setFont(ctx, sizeEn, 'en')
  ctx.fillStyle = MUTED
  ctx.fillText(en, PAD, y)
  return y + sizeEn + (strong ? 14 : 10)
}

export async function renderReceipt(doc: ReceiptDoc): Promise<{ width: number; height: number; rgba: Uint8Array; png: Buffer }> {
  ensureFonts()
  const height = 2400
  const canvas = createCanvas(WIDTH, height)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, WIDTH, height)
  ctx.textBaseline = 'top'

  let y = 22
  try {
    const logo = await loadImage(readFileSync(join(repoRoot, 'frontend/public/logo.jpg')))
    const size = 84
    const x = (WIDTH - size) / 2
    ctx.save()
    ctx.beginPath()
    ctx.arc(WIDTH / 2, y + size / 2, size / 2, 0, Math.PI * 2)
    ctx.clip()
    ctx.drawImage(logo, x, y, size, size)
    ctx.restore()
    y += size + 14
  } catch {
    y += 8
  }

  y = drawCenter(ctx, doc.storeKm, y, 34)
  y = drawCenter(ctx, doc.storeEn, y, 22, MUTED, 'en')
  y = drawRule(ctx, y + 4)

  if (doc.reprint) {
    y = drawCenter(ctx, 'បោះពុម្ពឡើងវិញ', y, 18)
    y = drawCenter(ctx, 'Reprint', y, 14, MUTED, 'en')
  }

  y = drawPair(ctx, 'បង្កាន់ដៃលក់', 'Sales receipt', y, 22, 16, 'center')
  const when = new Date(doc.at)
  const stamp = Number.isNaN(when.getTime()) ? doc.at : when.toLocaleString('en-GB', { hour12: false })
  y = drawPair(ctx, `លេខវិក្កយបត្រ #${doc.ticketNo}`, `Ticket #${doc.ticketNo}`, y, 20, 15)
  y = drawPair(ctx, `អ្នកគិតលុយ ${doc.cashier}`, `Cashier ${doc.cashier}`, y, 20, 15)
  y = drawPair(ctx, 'កាលបរិច្ឆេទ', 'Date', y, 18, 14)
  setFont(ctx, 16, 'en')
  ctx.fillStyle = MUTED
  ctx.textAlign = 'left'
  ctx.fillText(stamp, PAD, y - 4)
  y += 22
  y = drawRule(ctx, y)

  for (const line of doc.lines) {
    setFont(ctx, 22, 'km')
    ctx.textAlign = 'left'
    ctx.fillStyle = INK
    const nameWidth = WIDTH - PAD * 2 - 110
    const kmLines = wrap(ctx, `${line.qty}  ${line.nameKm}`, nameWidth)
    ctx.fillText(kmLines[0] || line.nameKm, PAD, y)
    ctx.textAlign = 'right'
    setFont(ctx, 22, 'en')
    ctx.fillText(line.total, WIDTH - PAD, y)
    y += 26
    setFont(ctx, 16, 'en')
    ctx.fillStyle = MUTED
    ctx.textAlign = 'left'
    const enLines = wrap(ctx, line.nameEn, nameWidth)
    ctx.fillText(enLines[0] || line.nameEn, PAD + 28, y)
    y += 28
  }

  y = drawRule(ctx, y)
  if (doc.promoKm || doc.promoEn) {
    y = drawPair(ctx, doc.promoKm || 'ប្រូម៉ូសិន', doc.promoEn || 'Promotion', y, 18, 14)
  }
  y = drawAmountRow(ctx, 'សរុបរង', 'Subtotal', doc.subtotal, y)
  y = drawAmountRow(ctx, 'បញ្ចុះតម្លៃ', 'Discount', doc.discount, y)
  y = drawAmountRow(ctx, 'ពន្ធរួម', 'Tax included', doc.tax, y)
  y = drawAmountRow(ctx, 'សរុប', 'Total', doc.grand, y, true)
  y = drawAmountRow(ctx, 'រៀល', 'KHR', doc.khrCash, y)
  y = drawRule(ctx, y)

  for (const payment of doc.payments) {
    y = drawAmountRow(ctx, payment.labelKm, payment.labelEn, payment.amount, y)
  }
  y = drawAmountRow(ctx, 'ប្រាក់អាប់', 'Change', doc.change, y)
  y = drawRule(ctx, y + 2)
  y = drawCenter(ctx, 'អរគុណ', y, 26)
  y = drawCenter(ctx, 'Thank you', y, 18, MUTED, 'en')
  y = drawCenter(ctx, 'សូមអញ្ជើញមកម្តងទៀត', y + 4, 16)
  y = drawCenter(ctx, 'Please come again', y, 14, MUTED, 'en')

  const used = Math.min(height, Math.ceil(y + 24))
  const cropped = createCanvas(WIDTH, used)
  const out = cropped.getContext('2d')
  out.drawImage(canvas, 0, 0)
  const image = out.getImageData(0, 0, WIDTH, used)
  return {
    width: WIDTH,
    height: used,
    rgba: new Uint8Array(image.data),
    png: cropped.toBuffer('image/png')
  }
}
