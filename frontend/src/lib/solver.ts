// Browser solver (mirrors backend/solver.py). Households are seated as units.
// Hard rules: capacity, conflicts, wheelchair access, closed tables.
// Soft rules: cold-sensitive guests at warm tables, seniors near stage, friends together,
// side cohesion, no near-empty tables, and (when re-planning) moving as few guests as possible.
import { rng } from './venue'
import { api } from './api'
import type { Assignments, Diff, EventState, SolveResult, Validation } from './types'

const HARD = 100000

interface Unit { id: string; guests: string[]; size: number; side: 'bride' | 'groom'; seniors: number; cold: number; wheelchair: boolean }

function buildModel(st: EventState) {
  const map = new Map<string, Unit>()
  for (const g of st.guests) {
    if (g.rsvp !== 'accepted') continue
    let u = map.get(g.household)
    if (!u) { u = { id: g.household, guests: [], size: 0, side: g.side, seniors: 0, cold: 0, wheelchair: false }; map.set(g.household, u) }
    u.guests.push(g.id); u.size++
    if (g.age === 'senior') u.seniors++
    if (g.feelsCold) u.cold++
    if (g.wheelchair) u.wheelchair = true
  }
  const units = [...map.values()]
  const tables = st.tables.filter(t => t.active)
  const gUnit = new Map<string, number>()
  units.forEach((u, i) => u.guests.forEach(g => gUnit.set(g, i)))
  const conflicts: [number, number][] = [], prefs: [number, number, number][] = []
  for (const r of st.relationships) {
    const a = gUnit.get(r.a), b = gUnit.get(r.b)
    if (a === undefined || b === undefined || a === b) continue
    if (r.type === 'conflict') conflicts.push([a, b]); else prefs.push([a, b, r.weight ?? 5])
  }
  return { units, tables, conflicts, prefs }
}

export function solve(st: EventState, opts: { previous?: Assignments; disruptWeight?: number; seed?: number; iterations?: number } = {}): SolveResult {
  const t0 = performance.now()
  const m = buildModel(st)
  const N = m.units.length, T = m.tables.length
  const seats = m.tables.reduce((s, t) => s + t.capacity, 0), people = m.units.reduce((s, u) => s + u.size, 0)
  if (people > seats) return { status: 'INFEASIBLE', assignments: opts.previous ?? {}, score: 0, breakdown: { warmth: 0, social: 0, stage: 0, disruption: 0 },
    validation: { hardViolations: 1, unassigned: people - seats, issues: [`Not enough seats: ${people} guests for ${seats} seats. Reopen a table or add one.`] }, ms: Math.round(performance.now() - t0), engine: 'browser' }
  const rand = rng(opts.seed ?? 7)
  const wD = opts.previous ? opts.disruptWeight ?? 10 : 0
  const tIdx = new Map(m.tables.map((t, i) => [t.id, i]))
  const prevT = m.units.map(u => (opts.previous ? opts.previous[u.guests[0]] ?? null : null))

  const unary = (i: number, ti: number) => {
    const u = m.units[i], t = m.tables[ti]
    let w = 0, s = 0, d = 0
    if (u.wheelchair && !t.accessible) w += HARD
    w += u.cold * Math.max(0, 0.6 - t.warmth) * 60 + u.cold * (1 - t.warmth) * 6
    s += u.seniors * t.stageDist * 2
    if (u.seniors && t.speakerNear) s += 20
    if (wD && prevT[i] && prevT[i] !== t.id) d += wD * u.size
    return { w, s, d }
  }
  const unaryCost: number[][] = m.units.map((_, i) => m.tables.map((_, ti) => { const c = unary(i, ti); return c.w + c.s + c.d }))

  const assign = new Array<number>(N).fill(-1)
  const load = new Array<number>(T).fill(0)
  const sides = m.tables.map(() => ({ bride: 0, groom: 0 }))
  const put = (i: number, t: number, sign: number) => { load[t] += sign * m.units[i].size; sides[t][m.units[i].side] += sign * m.units[i].size }
  const neigh: [number, number, number][][] = m.units.map(() => [])
  for (const [a, b] of m.conflicts) { neigh[a].push([b, -1, 0]); neigh[b].push([a, -1, 0]) }
  for (const [a, b, w] of m.prefs) { neigh[a].push([b, 1, w]); neigh[b].push([a, 1, w]) }

  const sideMix = (s: { bride: number; groom: number }) => Math.min(s.bride, s.groom) * 2
  const sparse = (l: number, cap: number) => (l > 0 && l < cap * 0.4 ? (cap * 0.4 - l) * 3 : 0)
  const total = () => {
    let c = 0
    for (let i = 0; i < N; i++) c += unaryCost[i][assign[i]]
    for (let t = 0; t < T; t++) {
      const over = load[t] - m.tables[t].capacity
      if (over > 0) c += HARD * over
      c += sideMix(sides[t]) + sparse(load[t], m.tables[t].capacity)
    }
    for (const [a, b] of m.conflicts) if (assign[a] === assign[b]) c += HARD
    for (const [a, b, w] of m.prefs) if (assign[a] !== assign[b]) c += w * 4
    return c
  }
  const placeCost = (i: number, t: number) => {
    let c = unaryCost[i][t]
    const over = load[t] + m.units[i].size - m.tables[t].capacity
    if (over > 0) c += HARD * over
    for (const [j, kind, w] of neigh[i]) {
      if (assign[j] < 0) continue
      if (assign[j] === t && kind === -1) c += HARD
      if (assign[j] !== t && kind === 1) c += w * 4
    }
    return c
  }

  if (opts.previous) {
    for (let i = 0; i < N; i++) {
      const ti = prevT[i] ? tIdx.get(prevT[i]!) : undefined
      if (ti !== undefined && load[ti] + m.units[i].size <= m.tables[ti].capacity) { assign[i] = ti; put(i, ti, 1) }
    }
  }
  const difficulty = (i: number) => m.units[i].size * 2 + (m.units[i].wheelchair ? 50 : 0) + neigh[i].filter(n => n[1] === -1).length * 10 + m.units[i].cold * 2
  const order = [...Array(N).keys()].sort((a, b) => difficulty(b) - difficulty(a))
  for (const i of order) {
    if (assign[i] >= 0) continue
    let best = 0, bc = Infinity
    for (let t = 0; t < T; t++) { const c = placeCost(i, t); if (c < bc) { bc = c; best = t } }
    assign[i] = best; put(i, best, 1)
  }

  let cur = total(), bestCost = cur, bestAssign = assign.slice()
  let temp = opts.previous ? 4 : 30
  const iters = opts.iterations ?? 60000
  for (let k = 0; k < iters && N > 1; k++) {
    const i = Math.floor(rand() * N), from = assign[i]
    if (rand() < 0.5) {
      const to = Math.floor(rand() * T); if (to === from) continue
      put(i, from, -1); assign[i] = to; put(i, to, 1)
      const nc = total()
      if (nc <= cur || rand() < Math.exp((cur - nc) / temp)) cur = nc
      else { put(i, to, -1); assign[i] = from; put(i, from, 1) }
    } else {
      const j = Math.floor(rand() * N), tj = assign[j]; if (tj === from) continue
      put(i, from, -1); put(j, tj, -1); assign[i] = tj; assign[j] = from; put(i, tj, 1); put(j, from, 1)
      const nc = total()
      if (nc <= cur || rand() < Math.exp((cur - nc) / temp)) cur = nc
      else { put(i, tj, -1); put(j, from, -1); assign[i] = from; assign[j] = tj; put(i, from, 1); put(j, tj, 1) }
    }
    if (cur < bestCost) { bestCost = cur; bestAssign = assign.slice() }
    temp = Math.max(0.05, temp * 0.9998)
  }

  const assignments: Assignments = {}
  const breakdown = { warmth: 0, social: 0, stage: 0, disruption: 0 }
  m.units.forEach((u, i) => {
    u.guests.forEach(g => (assignments[g] = m.tables[bestAssign[i]].id))
    const c = unary(i, bestAssign[i])
    breakdown.warmth += c.w % HARD; breakdown.stage += c.s; breakdown.disruption += c.d
  })
  for (const [a, b, w] of m.prefs) if (bestAssign[a] !== bestAssign[b]) breakdown.social += w * 4
  const validation = validate(st, assignments)
  return {
    status: validation.hardViolations === 0 ? 'FEASIBLE' : 'INFEASIBLE',
    assignments, score: Math.round(bestCost % HARD),
    breakdown: { warmth: Math.round(breakdown.warmth), social: breakdown.social, stage: breakdown.stage, disruption: breakdown.disruption },
    validation, ms: Math.round(performance.now() - t0), engine: 'browser',
  }
}

/** Independent validator: never trusts the optimizer's own bookkeeping. */
export function validate(st: EventState, a: Assignments): Validation {
  const active = new Map(st.tables.filter(t => t.active).map(t => [t.id, t]))
  const loads: Record<string, number> = {}
  const issues: string[] = []
  let unassigned = 0
  for (const g of st.guests) {
    if (g.rsvp !== 'accepted') continue
    const t = a[g.id]
    if (!t || !active.has(t)) { unassigned++; issues.push(`${g.name} has no valid table`); continue }
    loads[t] = (loads[t] ?? 0) + 1
    if (g.wheelchair && !active.get(t)!.accessible) issues.push(`${g.name} needs an accessible table`)
  }
  for (const [t, l] of Object.entries(loads)) if (l > active.get(t)!.capacity) issues.push(`${active.get(t)!.name} over capacity (${l}/${active.get(t)!.capacity})`)
  const byId = new Map(st.guests.map(g => [g.id, g]))
  for (const r of st.relationships) {
    if (r.type !== 'conflict') continue
    const ga = byId.get(r.a), gb = byId.get(r.b)
    if (!ga || !gb || ga.rsvp !== 'accepted' || gb.rsvp !== 'accepted') continue
    if (a[r.a] && a[r.a] === a[r.b]) issues.push(`${ga.name} and ${gb.name} must not share a table`)
  }
  return { hardViolations: issues.length, unassigned, issues }
}

export function diff(oldA: Assignments, newA: Assignments): Diff {
  const moved: Diff['moved'] = [], added: Diff['added'] = [], removed: Diff['removed'] = []
  for (const [g, t] of Object.entries(newA)) {
    if (!(g in oldA)) added.push([g, t])
    else if (oldA[g] !== t) moved.push([g, oldA[g], t])
  }
  for (const g of Object.keys(oldA)) if (!(g in newA)) removed.push([g, oldA[g]])
  return { moved, added, removed, unchanged: Object.keys(newA).length - moved.length - added.length }
}

/** Solves on the FastAPI backend (AWS Lambda) when one is configured; otherwise in the browser. */
export async function solveRemoteOrLocal(st: EventState, opts: { previous?: Assignments } = {}): Promise<SolveResult> {
  const r = await api<SolveResult>('/api/v1/solve', { state: st, previous: opts.previous ?? null, time_limit_seconds: 6 }, 45000)
  if (r && r.status === 'FEASIBLE') return { ...r, engine: 'fastapi' }
  return solve(st, opts)
}
