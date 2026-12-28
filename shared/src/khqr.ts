import { createHash } from 'node:crypto'

function tlv(tag: string, value: string): string {
  return `${tag}${value.length.toString().padStart(2, '0')}${value}`
}

export function crc16Ccitt(payload: string): string {
  let crc = 0xffff
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8
    for (let b = 0; b < 8; b++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0')
}

export interface KhqrInput {
  merchantName: string
  merchantCity: string
  bakongAccountId?: string
  amount: string
  currency: 'USD' | 'KHR'
  billNumber: string
  merchantCategoryCode?: string
}

/** EMV merchant-presented dynamic QR. Local CRC. Not a substitute for a bank-certified Bakong account. */
export function buildKhqr(input: KhqrInput): { payload: string; md5: string } {
  const merchantAccount = tlv(
    '38',
    [
      tlv('00', 'kh.gov.nbc.bakong'),
      tlv('01', input.bakongAccountId || 'training@sleuk'),
      tlv('02', 'DEVBKKHPXXX')
    ].join('')
  )
  const additional = tlv('62', [tlv('01', input.billNumber.slice(0, 25)), tlv('07', 'T1')].join(''))
  const body = [
    tlv('00', '01'),
    tlv('01', '12'),
    merchantAccount,
    tlv('52', input.merchantCategoryCode || '5411'),
    tlv('53', input.currency === 'USD' ? '840' : '116'),
    tlv('54', input.amount),
    tlv('58', 'KH'),
    tlv('59', input.merchantName.slice(0, 25)),
    tlv('60', input.merchantCity.slice(0, 15)),
    additional,
    '6304'
  ].join('')
  const payload = body + crc16Ccitt(body)
  const md5 = createHash('md5').update(payload).digest('hex')
  return { payload, md5 }
}
