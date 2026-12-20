// Browser mirror of backend/agent.py (the LangGraph agent). Same nodes, same routing, same
// pattern understanding, used when no backend is reachable so the app always works.
import { computeWarmth } from './venue'
import { diff as planDiff, solve } from './solver'
import type { Assignments, Diff, EventState, Guest, SolveResult, Table } from './types'

export interface TraceStep { node: string; ms: number; note: string }
export interface AgentProposal { label: string; note: string; r: SolveResult; d: Diff; reasons: Record<string, string> }
export interface AgentReply {
  reply: string
  intent: string
  engine: string
  action: 'approve' | 'reject' | null
  trace: TraceStep[]
  clarify: boolean
  proposal?: AgentProposal
  event?: EventState
}

export const GRAPH = {
  nodes: ['understand', 'resolve', 'clarify', 'answer', 'decide', 'apply', 'optimize', 'validate', 'explain', 'respond'],
  edges: [['understand', 'resolve'], ['resolve', 'clarify'], ['resolve', 'answer'], ['resolve', 'decide'], ['resolve', 'apply'],
    ['apply', 'optimize'], ['optimize', 'validate'], ['validate', 'explain'],
    ['clarify', 'respond'], ['answer', 'respond'], ['decide', 'respond'], ['explain', 'respond']] as [string, string][],
}

const CHANGE = new Set(['add_rule', 'cancel', 'close_table', 'open_table', 'heater_off', 'heater_on', 'walk_ins', 'wheelchair', 'feels_cold'])
const NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, 'a couple of': 2, 'a few': 3 }

const norm = (n: string) => n.toLowerCase().replace(/\s*\(child\)/, '').replace(/^(mr\.?|mrs\.?|ms\.?|dr\.?|uncle|aunty|aunt|dada|dadi|nana|nani)\s+/, '').trim()
const accepted = (e: EventState) => e.guests.filter(g => g.rsvp === 'accepted')

export function resolveName(phrase: string, guests: Guest[]) {
  const p = phrase.trim().toLowerCase().replace(/^[.,!?'"]+|[.,!?'"]+$/g, '').replace(/'s$/, '')
  const exact = guests.filter(g => g.name.toLowerCase() === p || norm(g.name) === norm(p))
  if (exact.length) return exact
  const q = norm(p)
  return guests.filter(g => q && g.name.toLowerCase().includes(q))
}

function namesInText(text: string, guests: Guest[]) {
  const t = text.toLowerCase()
  const hits = guests.filter(g => norm(g.name) && t.includes(norm(g.name))).sort((a, b) => norm(b.name).length - norm(a.name).length)
  const out: Guest[] = []
  for (const g of hits) if (!out.some(s => norm(s.name).includes(norm(g.name)))) out.push(g)
  return out
}

interface Parsed { intent: string; args: Record<string, any> }

export function understand(message: string): Parsed {
  const m = message.trim(), low = m.toLowerCase()
  if (/^(approve|yes|yep|confirm|go ahead|looks good|do it|ok(ay)?)\b/.test(low)) return { intent: 'approve', args: {} }
  if (/^(reject|no|nope|undo|don'?t|cancel that|discard)\b/.test(low)) return { intent: 'reject', args: {} }
  const rules: any[] = []
  for (const part of m.split(/(?<!\b(?:Mr|Mrs|Ms|Dr))\.(?:\s|$)|[;\n]|\band also\b/)) {
    const r = part.match(/(?:keep|seat|put|place)\s+(.+?)\s+(?:and|&|with)\s+(.+?)\s+(apart|separate|separately|away|together|at the same table)\b/i)
    if (r) rules.push({ a: r[1], b: r[2], type: /together|same/i.test(r[3]) ? 'prefer' : 'conflict' })
    const r2 = part.match(/(?:don'?t|do not|never)\s+(?:seat|put|place)\s+(.+?)\s+(?:with|next to|near)\s+(.+?)(?:[.!?]|$)/i)
    if (r2) rules.push({ a: r2[1], b: r2[2], type: 'conflict' })
  }
  if (rules.length) return { intent: 'add_rule', args: { rules } }
  const tm = m.match(/\btable\s*#?\s*(\d+)|\bT(\d+)\b/)
  const table = tm ? +(tm[1] ?? tm[2]) : null
  if (low.includes('heater')) {
    const hid = m.match(/\bH(\d+)\b/)
    const on = /\b(back on|fixed|working again|restored|turn(ed)? on|switch(ed)? on)\b/.test(low) && !/\b(not|stopped|isn'?t|no longer)\b/.test(low)
    return { intent: on ? 'heater_on' : 'heater_off', args: { heater: hid ? `H${hid[1]}` : '', near_table: table } }
  }
  if (table !== null && /\b(who|guests)\b.*\b(at|on)\b/.test(low)) return { intent: 'who_at_table', args: { table } }
  if (table !== null && /\b(re-?open|open again|usable again|available again)\b/.test(low)) return { intent: 'open_table', args: { table } }
  if (table !== null && /\b(close|closed|unavailable|leak|leaking|broken|remove|can'?t use|out of service)\b/.test(low)) return { intent: 'close_table', args: { table } }
  const w = low.match(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|a couple of|a few)\s+(?:more\s+|extra\s+|unexpected\s+|new\s+)*(?:walk-?in\s+)?(?:guests|people|relatives|walk-?ins)\b/)
  if (w && /\b(arriv|came|come|turn(ed)? up|show(ed)? up|walk|extra|unexpected|more|add)\w*/.test(low)) return { intent: 'walk_ins', args: { count: /^\d+$/.test(w[1]) ? +w[1] : NUM[w[1]] ?? 2 } }
  if (/\bwheel ?chair\b/.test(low)) return { intent: 'wheelchair', args: {} }
  if (/\b(feels? (the )?cold|is cold|freezing|shivering|needs? (a )?warm)\b/.test(low)) return { intent: 'feels_cold', args: {} }
  if (/\b(cancel+ed|cancel|can'?t come|cannot come|won'?t come|not coming|dropped out|declined|backed out|stuck in fog|missed (the|their) (train|flight))\b/.test(low))
    return { intent: 'cancel', args: { whole_family: /\b(family|household|all of them|whole)\b/.test(low) } }
  if (/\b(where('?s| is| are)|find|seat(ed)? where|which table)\b/.test(low)) return { intent: 'where_is', args: {} }
  if (/\b(meal|meals|jain|veg|vegan|non-?veg|catering|food)\b/.test(low)) { const meal = low.match(/\b(jain|vegan|non-?veg|vegetarian|veg|child)\b/); return { intent: 'meals', args: { meal: meal?.[1] ?? '' } } }
  if (/\b(cold|chilly|draught|draft|warm(est)?)\b/.test(low)) return { intent: 'cold_tables', args: {} }
  if (/\b(status|summary|overview|how many|how's it|how is it)\b/.test(low)) return { intent: 'summary', args: {} }
  if (/\b(help|what can you|how do i|hi|hello|namaste)\b/.test(low)) return { intent: 'help', args: {} }
  return { intent: 'unknown', args: {} }
}

export function runLocalAgent(message: string, event: EventState, approved: Assignments): AgentReply {
  const trace: TraceStep[] = []
  const step = <T,>(node: string, fn: () => T, note: (r: T) => string = () => ''): T => {
    const t0 = performance.now(); const r = fn(); trace.push({ node, ms: Math.round(performance.now() - t0), note: note(r) }); return r
  }
  const p = step('understand', () => understand(message), r => `${r.intent} via patterns`)
  const guests = accepted(event)
  const clarify: string[] = []
  const res: Record<string, any> = {}

  step('resolve', () => {
    const { intent, args } = p
    if (intent === 'add_rule') {
      res.pairs = []
      for (const r of args.rules) {
        const A = resolveName(r.a, guests), B = resolveName(r.b, guests)
        for (const [label, hits] of [[r.a, A], [r.b, B]] as const) {
          if (!hits.length) clarify.push(`I couldn't find “${label}” on the guest list.`)
          else if (hits.length > 1) clarify.push(`“${label}” could be ${hits.length} guests: ${hits.slice(0, 4).map(h => h.name).join(', ')}${hits.length > 4 ? '…' : ''}. Which one?`)
        }
        if (A.length === 1 && B.length === 1) res.pairs.push({ a: A[0], b: B[0], type: r.type })
      }
    } else if (['cancel', 'wheelchair', 'feels_cold', 'where_is'].includes(intent)) {
      let people = namesInText(message, intent === 'where_is' ? event.guests : guests)
      if (!people.length) {
        const fam = message.match(/\b([A-Z][a-z]+)s?\s+(?:family|household)/)
        if (fam) {
          const sur = fam[1].toLowerCase()
          const hh = new Set(guests.filter(g => norm(g.name).split(' ').slice(-1)[0] === sur).map(g => g.household))
          if (hh.size === 1) people = guests.filter(g => hh.has(g.household))
          else if (hh.size > 1) clarify.push(`There are ${hh.size} ${fam[1]} families. Name one person from the family you mean.`)
        }
      }
      if (intent === 'cancel' && args.whole_family && people.length) { const hh = new Set(people.map(g => g.household)); people = guests.filter(g => hh.has(g.household)) }
      if (!people.length && !clarify.length) clarify.push('Which guest do you mean? Say their full name.')
      res.people = people
    } else if (['close_table', 'open_table', 'who_at_table'].includes(intent)) {
      const t = event.tables.find(t => t.id === `T${args.table}`)
      if (!t) clarify.push(`There's no T${args.table} in this hall.`)
      else if (intent === 'close_table' && !t.active) clarify.push(`${t.id} is already closed.`)
      else if (intent === 'open_table' && t.active) clarify.push(`${t.id} is already open.`)
      res.table = t
    } else if (intent === 'heater_off' || intent === 'heater_on') {
      const on = intent === 'heater_on'
      const cands = event.heaters.filter(h => h.on !== on)
      let h = args.heater ? cands.find(c => c.id === String(args.heater).toUpperCase()) : undefined
      if (!h && args.near_table) { const t = event.tables.find(t => t.id === `T${args.near_table}`); if (t && cands.length) h = [...cands].sort((a, b) => Math.hypot(a.x - t.x, a.y - t.y) - Math.hypot(b.x - t.x, b.y - t.y))[0] }
      if (!h && !args.heater && cands.length) {
        if (on) h = cands[0]
        else {
          const T = new Map(event.tables.map(t => [t.id, t])), coldAt: Record<string, number> = {}
          guests.forEach(g => { if (g.feelsCold && approved[g.id]) coldAt[approved[g.id]] = (coldAt[approved[g.id]] ?? 0) + 1 })
          const score = (hh: typeof cands[number]) => Object.entries(coldAt).reduce((s, [tid, c]) => s + (Math.hypot(T.get(tid)!.x - hh.x, T.get(tid)!.y - hh.y) < 5 ? c : 0), 0)
          h = [...cands].sort((a, b) => score(b) - score(a))[0]
        }
      }
      if (!h) clarify.push(`I couldn't find a heater to switch ${on ? 'on' : 'off'}.`)
      res.heater = h
    } else if (intent === 'walk_ins') {
      if (!(args.count > 0 && args.count <= 40)) clarify.push('How many extra guests arrived?')
      res.count = args.count
    }
  }, () => (clarify.length ? `${clarify.length} question(s)` : 'ok'))

  const route = clarify.length ? 'clarify' : CHANGE.has(p.intent) ? 'apply' : p.intent === 'approve' || p.intent === 'reject' ? 'decide' : 'answer'
  const base: AgentReply = { reply: '', intent: p.intent, engine: 'browser agent + patterns', action: null, trace, clarify: route === 'clarify' }

  if (route === 'clarify') { base.reply = step('clarify', () => clarify.join(' ')) }
  else if (route === 'decide') {
    base.action = p.intent as 'approve' | 'reject'
    base.reply = step('decide', () => (p.intent === 'approve' ? 'Approved. That plan is now the live seating.' : 'Rejected. The approved plan stays as it was.'), () => p.intent)
  } else if (route === 'answer') {
    base.reply = step('answer', () => answer(p, res, event, approved), () => p.intent)
  } else {
    const applied = step('apply', () => apply(p, res, event), r => r.label)
    const weight = ['heater_off', 'heater_on', 'feels_cold'].includes(p.intent) ? 5 : 10
    const r = step('optimize', () => solve(applied.event, { previous: approved, disruptWeight: weight }), r => r.status)
    const d = step('validate', () => planDiff(approved, r.assignments), () => `${r.validation.hardViolations} violations`)
    const out = step('explain', () => explain(event, applied.event, d, r, applied.note, p.intent), () => `${d.moved.length} moved`)
    base.reply = out.reply
    base.proposal = { label: applied.label, note: applied.note, r, d, reasons: out.reasons }
    base.event = applied.event
  }
  step('respond', () => null)
  return base
}

function answer(p: Parsed, res: Record<string, any>, event: EventState, approved: Assignments): string {
  const T = new Map(event.tables.map(t => [t.id, t]))
  const guests = accepted(event)
  switch (p.intent) {
    case 'where_is': return (res.people as Guest[]).map(g => g.rsvp !== 'accepted' ? `${g.name} has cancelled.` : approved[g.id] ? `${g.name} is at ${T.get(approved[g.id])!.name} (${Math.round(T.get(approved[g.id])!.warmth * 100)}% warmth${T.get(approved[g.id])!.stageDist === 0 ? ', near the stage' : ''}).` : `${g.name} doesn't have a seat yet.`).join(' ')
    case 'who_at_table': { const t = res.table as Table; const at = guests.filter(g => approved[g.id] === t.id).map(g => g.name); return !t.active ? `${t.name} is closed.` : at.length ? `${t.name} has ${at.length} of ${t.capacity}: ${at.join(', ')}.` : `${t.name} is empty.` }
    case 'meals': {
      const c: Record<string, number> = {}; guests.forEach(g => { if (approved[g.id]) c[g.meal] = (c[g.meal] ?? 0) + 1 })
      const want = String(p.args.meal || '').toLowerCase()
      if (want) { const k = Object.keys(c).find(k => k.toLowerCase().replace('-', '').includes(want.replace('-', ''))); return k ? `${c[k]} ${k} meals are needed.` : `No ${want} meals are needed.` }
      return 'Meals: ' + Object.entries(c).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${v} ${k}`).join(', ') + '.'
    }
    case 'cold_tables': return 'Coldest tables: ' + event.tables.filter(t => t.active).sort((a, b) => a.warmth - b.warmth).slice(0, 4).map(t => `${t.id} (${Math.round(t.warmth * 100)}%)`).join(', ') + '. I keep grandparents, children and anyone who feels the cold away from these.'
    case 'summary': return `${guests.length} confirmed guests on ${event.tables.filter(t => t.active).length} tables. ${event.heaters.filter(h => h.on).length} of ${event.heaters.length} heaters running. Every hard rule is checked before anything is approved.`
    case 'help': return 'Tell me what changed and I\'ll re-plan: “heater near table 4 tripped”, “the Bhat family cancelled”, “close table 7”, “5 extra guests arrived”, “Om Joshi needs a wheelchair”, “keep Rajesh Patil and Anil Mehta apart”. Ask “where is Dadi Savitri Mehta?” or “how many Jain meals?”. Say “approve” or “reject” for a proposal.'
    default: return 'I didn\'t catch that. Try “the heater near table 3 tripped” or “where is Amit Patil sitting?”.'
  }
}

function apply(p: Parsed, res: Record<string, any>, event: EventState): { event: EventState; label: string; note: string } {
  const ev: EventState = JSON.parse(JSON.stringify(event))
  const byId = new Map(ev.guests.map(g => [g.id, g]))
  switch (p.intent) {
    case 'add_rule': {
      for (const x of res.pairs) ev.relationships.push({ a: x.a.id, b: x.b.id, type: x.type, weight: 9, note: 'Organizer rule' })
      return { event: ev, label: 'Rule: ' + res.pairs.map((x: any) => `${x.a.name} ${x.type === 'conflict' ? 'apart from' : 'with'} ${x.b.name}`).join('; '), note: res.pairs.map((x: any) => `${x.a.name} and ${x.b.name} ${x.type === 'conflict' ? 'must not share a table' : 'should sit together'}`).join('; ') }
    }
    case 'cancel': { const names = (res.people as Guest[]).map(g => { byId.get(g.id)!.rsvp = 'declined'; return g.name }); return { event: ev, label: `${names.length} guest${names.length > 1 ? 's' : ''} cancelled`, note: `${names.slice(0, 4).join(', ')}${names.length > 4 ? '…' : ''} cancelled` } }
    case 'close_table': ev.tables.find(t => t.id === res.table.id)!.active = false; return { event: ev, label: `${res.table.id} unavailable`, note: `${res.table.name} closed` }
    case 'open_table': ev.tables.find(t => t.id === res.table.id)!.active = true; return { event: ev, label: `${res.table.id} reopened`, note: `${res.table.name} reopened` }
    case 'heater_off': case 'heater_on': {
      const h = ev.heaters.find(h => h.id === res.heater.id)!; h.on = p.intent === 'heater_on'; computeWarmth(ev.hall, ev.tables, ev.heaters)
      return { event: ev, label: `Heater ${h.id} ${h.on ? 'back on' : 'tripped'}`, note: `Heater ${h.id} ${h.on ? 'is back on' : 'tripped'}` }
    }
    case 'walk_ins': {
      const base = ev.guests.length
      for (let k = 0; k < res.count; k++) ev.guests.push({ id: `W${base + k + 1}`, name: `Walk-in guest ${k + 1}`, household: k < 2 ? `HW${base}` : `HW${base}-${k}`, side: k % 2 ? 'groom' : 'bride', rsvp: 'accepted', age: 'adult', wheelchair: false, feelsCold: false, meal: 'Vegetarian' })
      return { event: ev, label: `${res.count} walk-in guests`, note: `${res.count} unexpected guests arrived (the first two seated together)` }
    }
    default: {
      const wc = p.intent === 'wheelchair'
      for (const g of res.people as Guest[]) { const x = byId.get(g.id)!; if (wc) { x.wheelchair = true; x.feelsCold = true } else x.feelsCold = true }
      const label = `${(res.people as Guest[]).map(g => g.name).join(', ')} ${wc ? 'needs wheelchair access' : 'feels the cold'}`
      return { event: ev, label, note: label }
    }
  }
}

function explain(before: EventState, ev: EventState, d: Diff, r: SolveResult, note: string, intent = '') {
  const T = new Map(ev.tables.map(t => [t.id, t])), byId = new Map(ev.guests.map(g => [g.id, g]))
  const conflicted = new Set(ev.relationships.filter(x => x.type === 'conflict').flatMap(x => [x.a, x.b]))
  const reasons: Record<string, string> = {}
  for (const [g, a, b] of d.moved) {
    const guest = byId.get(g)!, ta = T.get(a), tb = T.get(b)!
    reasons[g] = ta && !ta.active ? `${a} was closed`
      : guest.wheelchair && tb.accessible && ta && !ta.accessible ? 'Moved to an accessible table'
      : guest.feelsCold && ta && tb.warmth > ta.warmth ? `Warmer table (${Math.round(ta.warmth * 100)}% → ${Math.round(tb.warmth * 100)}%)`
      : conflicted.has(g) ? 'Kept apart from a conflicting guest' : 'Made room while keeping the household together'
  }
  for (const [g, t] of d.added) reasons[g] = `Seated at ${t} (${Math.round((T.get(t)?.warmth ?? 0) * 100)}% warmth)`
  if (r.status !== 'FEASIBLE') return { reasons: {}, reply: `${note}, but I can't find a valid seating: ${r.validation.issues[0]} Nothing has changed.` }
  const ok = r.validation.hardViolations === 0, mv = d.moved.length
  const cold = ev.guests.filter(g => g.feelsCold && g.rsvp === 'accepted' && r.assignments[g.id])
  const warm = cold.filter(g => (T.get(r.assignments[g.id])?.warmth ?? 0) >= 0.5).length
  const reply = `${note}. ` + (mv || d.added.length ? `I re-planned: ${mv} guest${mv !== 1 ? 's' : ''} move, ${d.unchanged} stay put${d.added.length ? `, ${d.added.length} newly seated` : ''}. ` : 'No one needs to move. ')
    + (intent.startsWith('heater') && cold.length ? `${warm} of ${cold.length} cold-sensitive guests are at warm tables. ` : '')
    + (ok ? 'Every hard rule still holds. ' : `Warning: ${r.validation.issues[0]}. `) + 'Say approve or reject.'
  void before
  return { reasons, reply }
}
