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
      <main className="customer customer-idle">
        <img className="customer-logo" src="/logo.jpg" alt="Sleuk Morn Coffee" />
        <p>សូមស្វាគមន៍ · Welcome</p>
      </main>
    )
  }

  if (cdp.state === 'cart') {
    return (
      <main className="customer customer-sale">
        <header className="customer-head">
          <div className="customer-brand">
            <img src="/logo.jpg" alt="Sleuk Morn Coffee" />
            <strong>Your items</strong>
          </div>
          <span>{cdp.lines.length} {cdp.lines.length === 1 ? 'item' : 'items'}</span>
        </header>
        <section className="customer-body">
          <div className="customer-items">
            <ul>
              {cdp.lines.map((line, i) => (
                <li key={`${line.nameEn}-${i}`}>
                  <span className="customer-qty">{line.qty}</span>
                  <span className="customer-name">
                    <b>{line.nameKm}</b>
                    <small>{line.nameEn}</small>
                  </span>
                  <span className="customer-price">{formatUsd(line.lineUsd)}</span>
                </li>
              ))}
            </ul>
            {cdp.promoNote ? (
              <aside className="promo-float">
                <span>Promotion</span>
                <b>{cdp.promoNote.km}</b>
                <small>{cdp.promoNote.en}</small>
                {cdp.discountUsd ? <em>−{formatUsd(cdp.discountUsd)}</em> : null}
              </aside>
            ) : null}
          </div>
          <aside className="customer-total">
            <p>Total</p>
            <div className="amount">{cdp.grandUsd ? formatUsd(cdp.grandUsd) : ''}</div>
            {cdp.discountUsd ? <p className="customer-save">Saved {formatUsd(cdp.discountUsd)}</p> : null}
            <p className="customer-khr">{cdp.dueKhrCash ? `Cash ${formatKhr(cdp.dueKhrCash)}` : ''}</p>
          </aside>
        </section>
      </main>
    )
  }

  if (cdp.state === 'cash' && cdp.cash) {
    return (
      <main className="customer customer-idle">
        <p className="customer-kicker">ប្រាក់អាប់ · Change</p>
        <div className="amount">
          {cdp.cash.changeCurrency === 'KHR' ? formatKhr(cdp.cash.change) : formatUsd(cdp.cash.change)}
        </div>
      </main>
    )
  }

  if (cdp.state === 'card' && cdp.card) {
    return (
      <main className="customer customer-idle">
        <p className="customer-kicker">Card</p>
        <div className="amount">{formatUsd(cdp.card.amountUsd)}</div>
        <p>{cdp.card.message}</p>
      </main>
    )
  }

  if (cdp.state === 'khqr' && cdp.khqr) {
    return (
      <main className="customer customer-idle">
        <div className="qr" dangerouslySetInnerHTML={{ __html: cdp.khqr.svg }} />
        <div className="amount">{formatUsd(cdp.khqr.amount)}</div>
        <p>{left}s</p>
      </main>
    )
  }

  return (
    <main className="customer customer-idle">
      <p className="customer-kicker">អរគុណ</p>
      <h1>Thank you</h1>
      {cdp.thanks?.change ? <div className="amount">{cdp.thanks.change}</div> : null}
    </main>
  )
}
