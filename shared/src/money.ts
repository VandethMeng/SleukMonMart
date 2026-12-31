import Decimal from 'decimal.js'

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP })

export type Currency = 'USD' | 'KHR'

export function dec(value: string | number | Decimal): Decimal {
  return value instanceof Decimal ? value : new Decimal(value)
}

export function fixed(value: Decimal, scale: number): string {
  return value.toDecimalPlaces(scale, Decimal.ROUND_HALF_UP).toFixed(scale)
}

export function roundKhr100(exact: Decimal): Decimal {
  const neg = exact.isNeg()
  const abs = exact.abs()
  const rem = abs.mod(100)
  const rounded = rem.gte(50) ? abs.plus(new Decimal(100).minus(rem)) : abs.minus(rem)
  return neg ? rounded.neg() : rounded
}

export function khrExactFromUsd(usd: string, rate: string): string {
  return fixed(dec(usd).mul(dec(rate)), 0)
}

export function khrCashFromUsd(usd: string, rate: string): string {
  return fixed(roundKhr100(dec(khrExactFromUsd(usd, rate))), 0)
}

export function grandUsd(internal: string): string {
  return fixed(dec(internal), 2)
}

export interface CashQuote {
  appliedUsd: string
  change: string
  changeCurrency: Currency
  roundingVarianceKhr: string
  dueKhrExact: string
  dueKhrCash: string
  completes: boolean
}

/**
 * USD is the document currency. KHR cash rounding applies only when the
 * tender settles the remaining due in riel. Remainder 50 rounds away from zero.
 */
export function quoteCash(
  remainingUsd: string,
  tenderedRaw: string,
  currency: Currency,
  rate: string
): CashQuote {
  const remaining = dec(remainingUsd)
  const tendered = dec(tenderedRaw)
  const fx = dec(rate)
  if (remaining.lt(0) || tendered.lt(0) || fx.lte(0)) {
    throw new Error('Invalid cash quote')
  }
  const dueKhrExact = remaining.mul(fx).toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
  const dueKhrCash = roundKhr100(dueKhrExact)
  const base = {
    dueKhrExact: fixed(dueKhrExact, 0),
    dueKhrCash: fixed(dueKhrCash, 0)
  }
  if (currency === 'USD') {
    if (tendered.gte(remaining)) {
      return {
        ...base,
        appliedUsd: fixed(remaining, 4),
        change: fixed(tendered.minus(remaining), 4),
        changeCurrency: 'USD',
        roundingVarianceKhr: '0.0000',
        completes: remaining.eq(0) ? tendered.eq(0) : true
      }
    }
    return {
      ...base,
      appliedUsd: fixed(tendered, 4),
      change: '0.0000',
      changeCurrency: 'USD',
      roundingVarianceKhr: '0.0000',
      completes: false
    }
  }
  if (tendered.gte(dueKhrCash) && remaining.gt(0)) {
    return {
      ...base,
      appliedUsd: fixed(remaining, 4),
      change: fixed(tendered.minus(dueKhrCash), 0),
      changeCurrency: 'KHR',
      roundingVarianceKhr: fixed(dueKhrCash.minus(dueKhrExact), 4),
      completes: true
    }
  }
  if (remaining.eq(0)) {
    return {
      ...base,
      appliedUsd: '0.0000',
      change: fixed(tendered, 0),
      changeCurrency: 'KHR',
      roundingVarianceKhr: '0.0000',
      completes: true
    }
  }
  const applied = Decimal.min(remaining, tendered.div(fx).toDecimalPlaces(4, Decimal.ROUND_HALF_UP))
  return {
    ...base,
    appliedUsd: fixed(applied, 4),
    change: '0.0000',
    changeCurrency: 'KHR',
    roundingVarianceKhr: '0.0000',
    completes: false
  }
}

export function taxInclusive(gross: string, rate: string): string {
  const g = dec(gross)
  const r = dec(rate)
  if (r.lte(0)) return '0.0000'
  const net = g.div(r.plus(1))
  return fixed(g.minus(net), 4)
}

export function formatUsd(value: string): string {
  return `$${dec(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)}`
}

/** Round subtotal and grand to cents, then set discount so the three amounts add up. */
export function tillTotals(subtotal: string, grand: string): { subtotal: string; discount: string; grand: string } {
  const sub = fixed(dec(subtotal), 2)
  const due = fixed(dec(grand), 2)
  const discount = fixed(dec(sub).minus(due), 2)
  return {
    subtotal: sub,
    discount: dec(discount).lt(0) ? '0.00' : discount,
    grand: due
  }
}

export function formatKhr(value: string): string {
  const n = dec(value).toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
  const sign = n.isNeg() ? '-' : ''
  const digits = n.abs().toFixed(0)
  return `${sign}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}៛`
}

export function appliedRemaining(grand: string, applied: string): string {
  const left = dec(grand).minus(dec(applied))
  return fixed(left.lt(0) ? new Decimal(0) : left, 4)
}
