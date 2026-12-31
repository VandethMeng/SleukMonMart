import { inflateRawSync } from 'node:zlib'

function u16(buf: Buffer, offset: number): number {
  return buf.readUInt16LE(offset)
}

function u32(buf: Buffer, offset: number): number {
  return buf.readUInt32LE(offset)
}

function unzip(buf: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>()
  let eocd = -1
  for (let i = buf.length - 22; i >= 0; i--) {
    if (u32(buf, i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('Not an Excel file')
  const entries = u16(buf, eocd + 10)
  let offset = u32(buf, eocd + 16)
  for (let i = 0; i < entries; i++) {
    if (u32(buf, offset) !== 0x02014b50) throw new Error('Bad Excel file')
    const method = u16(buf, offset + 10)
    const compressed = u32(buf, offset + 20)
    const nameLen = u16(buf, offset + 28)
    const extraLen = u16(buf, offset + 30)
    const commentLen = u16(buf, offset + 32)
    const local = u32(buf, offset + 42)
    const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString('utf8')
    const localNameLen = u16(buf, local + 26)
    const localExtraLen = u16(buf, local + 28)
    const dataStart = local + 30 + localNameLen + localExtraLen
    const packed = buf.subarray(dataStart, dataStart + compressed)
    const data = method === 0 ? Buffer.from(packed) : method === 8 ? inflateRawSync(packed) : null
    if (!data) throw new Error('Unsupported Excel compression')
    files.set(name.replace(/\\/g, '/'), data)
    offset += 46 + nameLen + extraLen + commentLen
  }
  return files
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function textNodes(xml: string): string {
  return [...xml.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((match) => decodeXml(match[1])).join('')
}

function sharedStrings(xml: string): string[] {
  return [...xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((match) => textNodes(match[1]))
}

function colIndex(cellRef: string): number {
  const letters = cellRef.replace(/\d+/g, '')
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

function excelDate(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const serial = Number(value)
  if (!Number.isFinite(serial) || serial < 20000 || serial > 80000) return value
  const utc = Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000
  return new Date(utc).toISOString().slice(0, 10)
}

function parseSheet(xml: string, strings: string[]): string[][] {
  const rows: string[][] = []
  for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = []
    for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = cellMatch[1]
      const body = cellMatch[2]
      const ref = /r="([A-Z]+[0-9]+)"/.exec(attrs)?.[1]
      const type = /t="([^"]+)"/.exec(attrs)?.[1] || ''
      let value = ''
      if (type === 'inlineStr' || type === 'str') value = textNodes(body) || decodeXml(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] || '')
      else if (type === 's') value = strings[Number(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] || '0')] || ''
      else value = decodeXml(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] || '')
      const index = ref ? colIndex(ref) : cells.length
      cells[index] = value.trim()
    }
    if (cells.some((cell) => cell)) rows.push(cells.map((cell) => cell || ''))
  }
  return rows
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const input = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (quoted) {
      if (ch === '"' && input[i + 1] === '"') {
        cell += '"'
        i += 1
      } else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') {
      row.push(cell.trim())
      cell = ''
    } else if (ch === '\n') {
      row.push(cell.trim())
      if (row.some((value) => value)) rows.push(row)
      row = []
      cell = ''
    } else if (ch !== '\r') cell += ch
  }
  row.push(cell.trim())
  if (row.some((value) => value)) rows.push(row)
  return rows
}

function parseSpreadsheetMl(xml: string): string[][] {
  const rows: string[][] = []
  for (const rowMatch of xml.matchAll(/<Row\b[^>]*>([\s\S]*?)<\/Row>/gi)) {
    const cells = [...rowMatch[1].matchAll(/<Data\b[^>]*>([\s\S]*?)<\/Data>/gi)].map((match) => decodeXml(match[1]).trim())
    if (cells.some((cell) => cell)) rows.push(cells)
  }
  return rows
}

export function readTable(filename: string, data: Buffer): string[][] {
  const name = filename.toLowerCase()
  if (name.endsWith('.csv') || (!name.endsWith('.xlsx') && !name.endsWith('.xls') && data.subarray(0, 2).toString() !== 'PK')) {
    const text = data.toString('utf8')
    if (text.includes('<Workbook') || text.includes('<worksheet')) return text.includes('<Workbook') ? parseSpreadsheetMl(text) : parseSheet(text, [])
    return parseCsv(text)
  }
  if (data.subarray(0, 2).toString() !== 'PK') {
    const text = data.toString('utf8')
    return text.includes('<Workbook') ? parseSpreadsheetMl(text) : parseCsv(text)
  }
  const files = unzip(data)
  const sheet = files.get('xl/worksheets/sheet1.xml')
  if (!sheet) throw new Error('Excel sheet is missing')
  const strings = files.get('xl/sharedStrings.xml')
  return parseSheet(sheet.toString('utf8'), strings ? sharedStrings(strings.toString('utf8')) : [])
}

export function normalizeExpiry(value: string): string {
  return excelDate(value.trim())
}
