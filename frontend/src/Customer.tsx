import { useEffect, useState } from 'react'
import type { CdpSnapshot } from '@sleuk/shared/types.ts'
import { formatKhr, formatUsd } from '@sleuk/shared/money.ts'
import { api } from './api'

export function Customer() {
  const [cdp, setCdp] = useState<CdpSnapshot | null>(null)
  const [left, setLeft] = useState(0)

  useEffect(() => {
    let alive = true
    const pull = async () => {
      try {
        const next = await api.cdp()
        if (alive) setCdp(next)
      } catch {
        /* backend restart */
      }
    }
    void pull()
    const timer = setInterval(() => void pull(), 400)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    if (!cdp?.khqr) return
    const tick = () => setLeft(Math.max(0, Math.ceil((Date.parse(cdp.khqr!.expiresAt) - Date.now()) / 1000)))
    tick()
    const timer = setInterval(tick, 250)
    return () => clearInterval(timer)
  }, [cdp?.khqr?.expiresAt])

  if (!cdp || cdp.state === 'idle') {
    return (
      <main className="customer">
        <div>
          <h1>ស្លឹកមន ម៉ាត</h1>
          <p>{cdp?.promo.km || 'សូមស្វាគមន៍'}</p>
          <p>{cdp?.promo.en || 'Welcome'}</p>
        </div>
      </main>
    )
  }

  if (cdp.state === 'cart') {
    return (
      <main className="customer">
        <div>
          <ul>
            {cdp.lines.map((line, i) => (
              <li key={i}>
                <span>{line.qty} × {line.nameKm}</span>
                <span>{formatUsd(line.lineUsd)}</span>
              </li>
            ))}
          </ul>
          <div className="amount">{cdp.grandUsd ? formatUsd(cdp.grandUsd) : ''}</div>
          <p>{cdp.dueKhrCash ? `Cash ${formatKhr(cdp.dueKhrCash)}` : ''}</p>
        </div>
      </main>
    )
  }

  if (cdp.state === 'cash' && cdp.cash) {
    return (
      <main className="customer">
        <div>
          <p>ប្រាក់អាប់ / Change</p>
          <div className="amount">
            {cdp.cash.changeCurrency === 'KHR' ? formatKhr(cdp.cash.change) : formatUsd(cdp.cash.change)}
          </div>
        </div>
      </main>
    )
  }

  if (cdp.state === 'card' && cdp.card) {
    return (
      <main className="customer">
        <div>
          <h1>{formatUsd(cdp.card.amountUsd)}</h1>
          <p>{cdp.card.message}</p>
        </div>
      </main>
    )
  }

  if (cdp.state === 'khqr' && cdp.khqr) {
    return (
      <main className="customer">
        <div>
          <div className="qr" dangerouslySetInnerHTML={{ __html: cdp.khqr.svg }} />
          <div className="amount">{formatUsd(cdp.khqr.amount)}</div>
          <p>{left}s</p>
        </div>
      </main>
    )
  }

  return (
    <main className="customer">
      <div>
        <h1>អរគុណ / Thank you</h1>
        {cdp.thanks?.change ? <div className="amount">{cdp.thanks.change}</div> : null}
      </div>
    </main>
  )
}
