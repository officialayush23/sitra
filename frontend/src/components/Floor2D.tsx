import { useMemo } from 'react'
import type { Assignments, EventState } from '../lib/types'
import { seatsFor } from '../lib/seats'

interface Props {
  st: EventState
  assignments: Assignments
  movedTables: Set<string>
  movedGuests: Set<string>
  selected: string | null
  onSelect: (id: string) => void
  planKey: string
  stageLabel?: string
}

/** Top-down plan in metres: heat map from heaters, cold draught at the door, seats filling in after each solve. */
export default function Floor2D({ st, assignments, movedTables, movedGuests, selected, onSelect, planKey, stageLabel = 'Stage' }: Props) {
  const { hall } = st
  const seatOrder = useMemo(() => {
    const order = new Map<string, number>()
    const tables = [...st.tables].filter(t => t.active).sort((a, b) => a.y - b.y || a.x - b.x)
    let k = 0
    for (const t of tables) for (const g of seatsFor(st, assignments, t.id)) order.set(g.id, k++)
    return order
  }, [st, assignments])
  const step = Math.max(2, Math.min(12, 2400 / Math.max(1, seatOrder.size)))

  return (
    <svg className="floor2d" viewBox={`-1 -1 ${hall.width + 2} ${hall.depth + 3}`} key={planKey}>
      <defs>
        <radialGradient id="heat"><stop offset="0" stopColor="#f97316" stopOpacity=".45" /><stop offset="1" stopColor="#f97316" stopOpacity="0" /></radialGradient>
        <radialGradient id="cold"><stop offset="0" stopColor="#38bdf8" stopOpacity=".45" /><stop offset="1" stopColor="#38bdf8" stopOpacity="0" /></radialGradient>
      </defs>
      <rect x="0" y="0" width={hall.width} height={hall.depth} rx=".6" fill="var(--card)" stroke="var(--line)" strokeWidth=".08" />
      {st.heaters.filter(h => h.on).map(h => <circle key={'g' + h.id} cx={h.x} cy={h.y} r={h.kind === 'patio' ? 6 : 5} fill="url(#heat)" />)}
      {hall.winter !== false && <circle cx={hall.entrance.x} cy={hall.depth} r="9" fill="url(#cold)" />}
      <rect x={hall.entrance.x - hall.entrance.width / 2} y={hall.depth - 0.15} width={hall.entrance.width} height=".3" fill="#38bdf8" />
      <text x={hall.entrance.x} y={hall.depth + 1.3} fontSize=".75" textAnchor="middle" fill="#0ea5e9">{hall.winter !== false ? 'ENTRANCE · cold draught' : 'ENTRANCE'}</text>

      <rect x={hall.stage.x - hall.stage.w / 2} y={hall.stage.y - hall.stage.d / 2} width={hall.stage.w} height={hall.stage.d} rx="1.6" fill="var(--primary)" />
      <text x={hall.stage.x} y={hall.stage.y + 0.3} fontSize=".9" textAnchor="middle" fill="var(--on-primary)" fontWeight="600">{stageLabel.toUpperCase()}</text>
      {hall.speakers.map((s, i) => <g key={i}><rect x={s.x - 0.35} y={s.y - 0.35} width=".7" height=".7" rx=".15" fill="var(--ink-2)" /><text x={s.x} y={s.y + 1.2} fontSize=".5" textAnchor="middle" fill="var(--ink-3)">speaker</text></g>)}

      {st.heaters.map(h => (
        <g key={h.id}>
          <circle cx={h.x} cy={h.y} r=".38" fill={h.on ? '#f97316' : 'var(--nc)'} stroke="var(--card)" strokeWidth=".08" />
          <text x={h.x} y={h.y + 0.17} fontSize=".42" textAnchor="middle" fill="#fff">{h.on ? '♨' : '×'}</text>
        </g>
      ))}

      {st.tables.map(t => {
        const gs = t.active ? seatsFor(st, assignments, t.id) : []
        const ring = selected === t.id ? 'var(--ink)' : movedTables.has(t.id) ? 'var(--review)' : 'var(--line)'
        return (
          <g key={t.id} className="tbl2d" onClick={() => onSelect(t.id)}>
            <circle className="cloth" cx={t.x} cy={t.y} r="1.15" fill={t.active ? 'var(--soft)' : 'var(--nc-bg)'} stroke={ring} strokeWidth={selected === t.id || movedTables.has(t.id) ? 0.16 : 0.06} />
            {Array.from({ length: t.capacity }, (_, i) => {
              const a = (i / t.capacity) * Math.PI * 2
              const x = t.x + Math.cos(a) * 1.6, y = t.y + Math.sin(a) * 1.6
              const g = gs[i]
              if (!t.active) return null
              if (!g) return <circle key={i} cx={x} cy={y} r=".3" fill="none" stroke="var(--line)" strokeWidth=".06" />
              const color = g.side === 'bride' ? 'var(--bride)' : 'var(--groom)'
              return (
                <g key={i}>
                  <circle className="seat" style={{ animationDelay: `${(seatOrder.get(g.id) ?? 0) * step}ms` }} cx={x} cy={y} r=".32" fill={color} stroke={movedGuests.has(g.id) ? 'var(--review)' : g.feelsCold ? '#38bdf8' : 'none'} strokeWidth=".12">
                    <title>{`${g.name}${g.feelsCold ? ' · feels the cold' : ''}${g.wheelchair ? ' · wheelchair' : ''}`}</title>
                  </circle>
                </g>
              )
            })}
            <text x={t.x} y={t.y - 0.05} fontSize=".55" textAnchor="middle" fontWeight="600" fill="var(--ink)">{t.id}</text>
            <text x={t.x} y={t.y + 0.6} fontSize=".42" textAnchor="middle" fill="var(--ink-3)">{t.active ? `${gs.length}/${t.capacity}` : 'closed'}</text>
            {t.accessible && t.active && <text x={t.x + 0.95} y={t.y - 0.85} fontSize=".55">♿</text>}
            {!t.active && <line x1={t.x - 0.8} y1={t.y - 0.8} x2={t.x + 0.8} y2={t.y + 0.8} stroke="var(--fail)" strokeWidth=".12" />}
          </g>
        )
      })}
    </svg>
  )
}
