import { useMemo, useState, type ReactNode } from 'react'

export type ChartPoint = {
  id: string
  label: string
  value: number
  color?: string
  hint?: string
}

const PALETTE = ['#1c6b45', '#c9842a', '#2f6f8f', '#9d3b32', '#6b4c9a', '#3d7a4a', '#b5651d', '#3f5c4d']

export function chartColor(index: number, fallback?: string): string {
  return fallback || PALETTE[index % PALETTE.length]
}

function niceMax(value: number): number {
  if (value <= 0) return 1
  const pad = value * 1.08
  const mag = 10 ** Math.floor(Math.log10(pad))
  return Math.ceil(pad / mag) * mag
}

function formatValue(value: number, money?: boolean): string {
  if (money) return `$${value.toFixed(2)}`
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

function percent(value: number, total: number): string {
  if (total <= 0) return '0%'
  return `${Math.round((value / total) * 100)}%`
}

export function StatGrid({ children }: { children: ReactNode }) {
  return <div className="stat-grid">{children}</div>
}

export function StatCard({
  label,
  value,
  tone
}: {
  label: string
  value: string
  tone?: 'net' | 'warn' | 'plain'
}) {
  return (
    <div className={`stat-card${tone && tone !== 'plain' ? ` ${tone}` : ''}`}>
      <span className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</span>
      <b className="text-2xl font-bold tracking-tight">{value}</b>
    </div>
  )
}

export function FilterChip({
  label,
  clearLabel,
  onClear
}: {
  label: string
  clearLabel: string
  onClear: () => void
}) {
  return (
    <div className="filter-chip">
      <span>{label}</span>
      <button type="button" onClick={onClear}>{clearLabel}</button>
    </div>
  )
}

export function BarChart({
  title,
  points,
  money,
  selected,
  onSelect,
  empty,
  hoverHint = 'Tap to filter'
}: {
  title: string
  points: ChartPoint[]
  money?: boolean
  selected?: string
  onSelect?: (id: string) => void
  empty: string
  hoverHint?: string
}) {
  const [hover, setHover] = useState('')
  const max = niceMax(Math.max(0, ...points.map((point) => point.value)))
  const active = points.find((point) => point.id === (hover || selected))
  if (!points.length) return <p className="hint">{empty}</p>
  return (
    <section className="chart-card">
      <div className="chart-head">
        <h3>{title}</h3>
        {active ? <span className="chart-readout">{active.label}: {formatValue(active.value, money)}{active.hint ? ` · ${active.hint}` : ''}</span> : <span className="chart-readout muted">{hoverHint}</span>}
      </div>
      <div className="hbar-chart" role="img" aria-label={title}>
        {points.map((point, index) => {
          const width = Math.max(point.value > 0 ? 3 : 0, (point.value / max) * 100)
          const on = point.id === selected || point.id === hover
          return (
            <button
              key={point.id}
              type="button"
              className={`hbar-row${on ? ' on' : ''}${point.value <= 0 ? ' zero' : ''}`}
              onMouseEnter={() => setHover(point.id)}
              onMouseLeave={() => setHover('')}
              onFocus={() => setHover(point.id)}
              onBlur={() => setHover('')}
              onClick={() => onSelect?.(selected === point.id ? '' : point.id)}
              title={`${point.label}: ${formatValue(point.value, money)}`}
            >
              <span className="hbar-label">{point.label}</span>
              <span className="hbar-track">
                <span className="hbar-fill" style={{ width: `${width}%`, background: chartColor(index, point.color) }} />
              </span>
              <span className="hbar-value">{formatValue(point.value, money)}</span>
            </button>
          )
        })}
      </div>
    </section>
  )
}

export function LineChart({
  title,
  points,
  money,
  selected,
  onSelect,
  empty,
  hoverHint = 'Tap to filter'
}: {
  title: string
  points: ChartPoint[]
  money?: boolean
  selected?: string
  onSelect?: (id: string) => void
  empty: string
  hoverHint?: string
}) {
  const [hover, setHover] = useState('')
  const width = 720
  const height = 248
  const pad = { l: 52, r: 18, t: 22, b: 40 }
  const max = niceMax(Math.max(0, ...points.map((point) => point.value)))
  const innerW = width - pad.l - pad.r
  const innerH = height - pad.t - pad.b
  const coords = points.map((point, index) => {
    const x = pad.l + (points.length === 1 ? innerW / 2 : (index / (points.length - 1)) * innerW)
    const y = pad.t + innerH - (point.value / max) * innerH
    return { ...point, x, y }
  })
  const line = coords.map((point, index) => `${index ? 'L' : 'M'}${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ')
  const area = coords.length
    ? `${line} L${coords[coords.length - 1].x.toFixed(1)},${(pad.t + innerH).toFixed(1)} L${coords[0].x.toFixed(1)},${(pad.t + innerH).toFixed(1)} Z`
    : ''
  const active = coords.find((point) => point.id === (hover || selected))
  const labelStep = points.length > 8 ? Math.ceil(points.length / 6) : 1
  if (!points.length) return <p className="hint">{empty}</p>
  return (
    <section className="chart-card">
      <div className="chart-head">
        <h3>{title}</h3>
        {active ? <span className="chart-readout">{active.label}: {formatValue(active.value, money)}</span> : <span className="chart-readout muted">{hoverHint}</span>}
      </div>
      <svg className="line-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={title}>
        <defs>
          <linearGradient id={`area-${title.replace(/\s+/g, '-')}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#1c6b45" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#1c6b45" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {[0, 0.25, 0.5, 0.75, 1].map((tick) => {
          const y = pad.t + innerH - tick * innerH
          return (
            <g key={tick}>
              <line x1={pad.l} x2={width - pad.r} y1={y} y2={y} stroke="#e6dccb" />
              <text x={pad.l - 8} y={y + 4} textAnchor="end" fontSize="11" fill="#5d6b62" fontFamily="Inter, sans-serif">{formatValue(max * tick, money)}</text>
            </g>
          )
        })}
        {area ? <path d={area} fill={`url(#area-${title.replace(/\s+/g, '-')})`} /> : null}
        {coords.length > 1 ? <path d={line} fill="none" stroke="#1c6b45" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" /> : null}
        {coords.map((point, index) => {
          const on = point.id === selected || point.id === hover
          const showLabel = index % labelStep === 0 || index === coords.length - 1
          return (
            <g key={point.id}>
              <circle
                cx={point.x}
                cy={point.y}
                r={on ? 7 : 5}
                fill={on ? '#c9842a' : '#1c6b45'}
                stroke="#f4efe4"
                strokeWidth="2"
                onMouseEnter={() => setHover(point.id)}
                onMouseLeave={() => setHover('')}
                onClick={() => onSelect?.(selected === point.id ? '' : point.id)}
                style={{ cursor: onSelect ? 'pointer' : 'default' }}
              />
              {on || coords.length === 1 ? (
                <text x={point.x} y={point.y - 12} textAnchor="middle" fontSize="12" fontWeight="700" fill="#14241c" fontFamily="Inter, sans-serif">
                  {formatValue(point.value, money)}
                </text>
              ) : null}
              {showLabel ? (
                <text x={point.x} y={height - 14} textAnchor="middle" fontSize="11" fill="#5d6b62" fontFamily="Inter, Kantumruy Pro, sans-serif">{point.label}</text>
              ) : null}
            </g>
          )
        })}
      </svg>
    </section>
  )
}

export function DonutChart({
  title,
  points,
  money,
  selected,
  onSelect,
  empty,
  hoverHint = 'Tap to filter',
  totalLabel = 'Total'
}: {
  title: string
  points: ChartPoint[]
  money?: boolean
  selected?: string
  onSelect?: (id: string) => void
  empty: string
  hoverHint?: string
  totalLabel?: string
}) {
  const [hover, setHover] = useState('')
  const total = points.reduce((sum, point) => sum + point.value, 0)
  const active = points.find((point) => point.id === (hover || selected))
  const slices = useMemo(() => {
    const radius = 58
    const circ = 2 * Math.PI * radius
    let offset = 0
    return points.map((point, index) => {
      const length = total > 0 ? (point.value / total) * circ : 0
      const gap = points.length > 1 ? 3 : 0
      const slice = {
        ...point,
        color: chartColor(index, point.color),
        dash: `${Math.max(0, length - gap)} ${circ}`,
        offset: -offset
      }
      offset += length
      return slice
    })
  }, [points, total])
  if (!points.length || total <= 0) return <p className="hint">{empty}</p>
  return (
    <section className="chart-card donut-card">
      <div className="chart-head">
        <h3>{title}</h3>
        {active ? <span className="chart-readout">{active.label}: {formatValue(active.value, money)} · {percent(active.value, total)}</span> : <span className="chart-readout muted">{hoverHint}</span>}
      </div>
      <div className="donut-wrap">
        <svg viewBox="0 0 180 180" className="donut-chart" role="img" aria-label={title}>
          <circle cx="90" cy="90" r="58" fill="none" stroke="#e6dccb" strokeWidth="18" />
          {slices.map((slice) => {
            const on = !selected || selected === slice.id || hover === slice.id
            return (
              <circle
                key={slice.id}
                cx="90"
                cy="90"
                r="58"
                fill="none"
                stroke={slice.color}
                strokeWidth={hover === slice.id || selected === slice.id ? 22 : 18}
                strokeDasharray={slice.dash}
                strokeDashoffset={slice.offset}
                strokeLinecap="butt"
                transform="rotate(-90 90 90)"
                opacity={on ? 1 : 0.35}
                onMouseEnter={() => setHover(slice.id)}
                onMouseLeave={() => setHover('')}
                onClick={() => onSelect?.(selected === slice.id ? '' : slice.id)}
                style={{ cursor: onSelect ? 'pointer' : 'default' }}
              />
            )
          })}
          <text x="90" y="84" textAnchor="middle" fontSize="12" fill="#5d6b62" fontFamily="Inter, Kantumruy Pro, sans-serif">{active ? active.label : totalLabel}</text>
          <text x="90" y="106" textAnchor="middle" fontSize="16" fontWeight="700" fill="#14241c" fontFamily="Inter, sans-serif">{formatValue(active ? active.value : total, money)}</text>
        </svg>
        <ul className="chart-legend">
          {slices.map((slice) => (
            <li key={slice.id}>
              <button
                type="button"
                className={selected === slice.id ? 'on' : ''}
                onMouseEnter={() => setHover(slice.id)}
                onMouseLeave={() => setHover('')}
                onClick={() => onSelect?.(selected === slice.id ? '' : slice.id)}
              >
                <i style={{ background: slice.color }} />
                <span>{slice.label}</span>
                <em>{percent(slice.value, total)}</em>
                <b>{formatValue(slice.value, money)}</b>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}

export function ChartGrid({ children, columns = 2 }: { children: ReactNode; columns?: 1 | 2 | 3 }) {
  return <div className={`chart-grid cols-${columns}`}>{children}</div>
}
