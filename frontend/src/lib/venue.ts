import type { EventState, Guest, Heater, Hall, Relationship, Table } from './types'

export function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

const FIRST = ['Aarav','Vivaan','Aditya','Arjun','Rohan','Kabir','Ishaan','Rahul','Amit','Rajesh','Suresh','Vikram','Nikhil','Karan','Siddharth','Pranav','Ananya','Diya','Priya','Kavya','Meera','Isha','Neha','Pooja','Riya','Sneha','Aditi','Tanvi','Shreya','Nisha','Lata','Sunita','Kamala','Asha','Usha','Gopal','Hari','Mohan','Ramesh','Dinesh']
const LAST = ['Sharma','Mehta','Patil','Kulkarni','Deshpande','Joshi','Iyer','Reddy','Gupta','Verma','Agarwal','Nair','Rao','Bhat','Pawar','Shinde','Jain','Kapoor','Malhotra','Chopra']
const MEALS = ['Vegetarian','Vegetarian','Vegetarian','Non-veg','Non-veg','Jain','Vegan']

/** Builds the banquet hall: stage at the top, main door (cold draught) at the bottom, heaters between rows. */
export function buildHall(tableCount: number, opts: { capacity?: number; winter?: boolean } = {}): { hall: Hall; tables: Table[]; heaters: Heater[] } {
  const capacity = opts.capacity ?? 10, winter = opts.winter ?? true
  const cols = tableCount > 30 ? 8 : tableCount > 16 ? 7 : 5
  const rows = Math.ceil(tableCount / cols)
  const gapX = 4.6, gapY = 4.4
  const width = cols * gapX + 6
  const depth = 9 + rows * gapY + 6
  const hall: Hall = {
    width,
    depth,
    entrance: { x: width / 2, y: depth, width: 4 },
    stage: { x: width / 2, y: 2.2, w: Math.min(14, width * 0.45), d: 3.2 },
    speakers: [{ x: width / 2 - Math.min(14, width * 0.45) / 2 - 1.2, y: 2.4 }, { x: width / 2 + Math.min(14, width * 0.45) / 2 + 1.2, y: 2.4 }],
    winter,
  }
  const tables: Table[] = []
  for (let i = 0; i < tableCount; i++) {
    const row = Math.floor(i / cols), col = i % cols
    const x = 3 + gapX / 2 + col * gapX
    const y = 8.5 + row * gapY
    tables.push({
      id: 'T' + (i + 1), name: 'Table ' + (i + 1), capacity, active: true, x, y,
      accessible: col === 0 || col === cols - 1 || row === 0,
      stageDist: row,
      speakerNear: row === 0 && (col === 0 || col === cols - 1),
      warmth: 0,
    })
  }
  // Heaters: wall heaters down both sides, patio heaters in the aisles between every other row.
  const heaters: Heater[] = []
  let h = 0
  for (let r = 0; winter && r < rows; r += 1) {
    const y = 8.5 + r * gapY
    heaters.push({ id: 'H' + ++h, x: 0.8, y, on: true, kind: 'wall' })
    heaters.push({ id: 'H' + ++h, x: width - 0.8, y, on: true, kind: 'wall' })
  }
  for (let r = 0; winter && r < rows - 1; r += 2) {
    const y = 8.5 + r * gapY + gapY / 2
    for (let c = 1; c < cols; c += 2) heaters.push({ id: 'H' + ++h, x: 3 + c * gapX, y, on: true, kind: 'patio' })
  }
  computeWarmth(hall, tables, heaters)
  return { hall, tables, heaters }
}

/** Warmth = heat from nearby running heaters minus cold air from the main door. */
export function computeWarmth(hall: Hall, tables: Table[], heaters: Heater[]) {
  if (hall.winter === false) { tables.forEach(t => (t.warmth = 1)); return }
  for (const t of tables) {
    let heat = 0
    for (const h of heaters) {
      if (!h.on) continue
      const d = Math.hypot(t.x - h.x, t.y - h.y)
      heat += Math.max(0, 1 - d / (h.kind === 'patio' ? 6 : 5))
    }
    const dDoor = Math.hypot(t.x - hall.entrance.x, t.y - hall.entrance.y)
    const draught = Math.max(0, 1 - dDoor / 9)
    t.warmth = Math.round(Math.max(0, Math.min(1, heat * 0.75 - draught * 0.9 + 0.15)) * 100) / 100
  }
}

export function generateEvent(n: number, seed = 42, type = 'wedding', opts: { capacity?: number; winter?: boolean } = {}): EventState {
  const r = rng(seed)
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)]
  const guests: Guest[] = [], relationships: Relationship[] = []
  let gid = 0, hid = 0
  const add = (o: Partial<Guest> & Pick<Guest, 'name' | 'household' | 'side'>): Guest => {
    const g: Guest = { id: 'G' + String(++gid).padStart(3, '0'), rsvp: 'accepted', age: 'adult', wheelchair: false, feelsCold: false, meal: pick(MEALS), ...o }
    guests.push(g)
    return g
  }
  const H = () => 'H' + ++hid
  if (type !== 'wedding') return generateGeneric(n, r, type, opts)
  const h1 = H(), h2 = H(), h3 = H(), h4 = H(), h5 = H()
  const dad = add({ name: 'Mr. Anil Mehta', household: h1, side: 'bride' })
  const mom = add({ name: 'Mrs. Kiran Mehta', household: h2, side: 'bride' })
  const step = add({ name: 'Mr. Deepak Rao', household: h2, side: 'bride' })
  const gp1 = add({ name: 'Dada Shankar Mehta', household: h3, side: 'bride', age: 'senior', wheelchair: true, feelsCold: true, meal: 'Jain' })
  add({ name: 'Dadi Savitri Mehta', household: h3, side: 'bride', age: 'senior', feelsCold: true, meal: 'Jain' })
  const rajesh = add({ name: 'Uncle Rajesh Patil', household: h4, side: 'groom' })
  const amit = add({ name: 'Amit Patil', household: h5, side: 'groom' })
  relationships.push({ a: dad.id, b: mom.id, type: 'conflict', note: 'Divorced parents' })
  relationships.push({ a: dad.id, b: step.id, type: 'conflict', note: 'Step-family tension' })
  relationships.push({ a: rajesh.id, b: amit.id, type: 'conflict', note: 'Family feud' })
  relationships.push({ a: gp1.id, b: dad.id, type: 'prefer', weight: 6 })
  relationships.push({ a: gp1.id, b: mom.id, type: 'prefer', weight: 6 })

  while (guests.length < n) {
    const hh = H(), last = pick(LAST), side = r() < 0.5 ? 'bride' : 'groom'
    const roll = r(), size = roll < 0.3 ? 1 : roll < 0.6 ? 2 : roll < 0.85 ? 3 : 4
    for (let k = 0; k < size && guests.length < n; k++) {
      const senior = r() < 0.12, child = !senior && k >= 2 && r() < 0.6
      add({
        name: `${pick(FIRST)} ${last}${child ? ' (child)' : ''}`, household: hh, side,
        age: senior ? 'senior' : child ? 'child' : 'adult',
        wheelchair: senior && r() < 0.25,
        feelsCold: senior || child || r() < 0.08,
        meal: child ? 'Child meal' : pick(MEALS),
      })
    }
  }
  for (let k = 0; k < Math.floor(n / 8); k++) {
    const a = pick(guests), b = pick(guests)
    if (a.household !== b.household) relationships.push({ a: a.id, b: b.id, type: 'prefer', weight: 4 + Math.floor(r() * 4) })
  }
  for (let k = 0; k < Math.floor(n / 50); k++) {
    const a = pick(guests), b = pick(guests)
    if (a.household !== b.household) relationships.push({ a: a.id, b: b.id, type: 'conflict', note: 'Organizer note' })
  }
  const cap = opts.capacity ?? 10
  const { hall, tables, heaters } = buildHall(Math.ceil((n * 1.12) / cap), { capacity: cap, winter: opts.winter ?? true })
  return { guests, relationships, tables, heaters, hall }
}

const ORGS = ['Infosys', 'TCS', 'Persistent', 'Zoho', 'Razorpay', 'Freshworks', 'VIT Pune', 'COEP', 'IIT Bombay', 'Startup India']

/** Sample attendees for non-wedding events: groups instead of families, a few VIPs, a couple of known clashes. */
function generateGeneric(n: number, r: () => number, type: string, opts: { capacity?: number; winter?: boolean }): EventState {
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)]
  const guests: Guest[] = [], relationships: Relationship[] = []
  let gid = 0, hid = 0
  const add = (o: Partial<Guest> & Pick<Guest, 'name' | 'household' | 'side'>) => { const g: Guest = { id: 'G' + String(++gid).padStart(3, '0'), rsvp: 'accepted', age: 'adult', wheelchair: false, feelsCold: false, meal: pick(MEALS), ...o }; guests.push(g); return g }
  const vipTitle = type === 'conference' ? 'Keynote' : type === 'corporate' ? 'CEO' : type === 'fest' ? 'Chief guest' : 'Guest of honour'
  const v1 = add({ name: `Dr. Meera Iyer (${vipTitle})`, household: 'H' + ++hid, side: 'bride', age: 'senior', feelsCold: true, wheelchair: true })
  const v2 = add({ name: 'Arjun Kapoor', household: 'H' + ++hid, side: 'bride' })
  const v3 = add({ name: 'Rohan Deshpande', household: 'H' + ++hid, side: 'groom' })
  relationships.push({ a: v2.id, b: v3.id, type: 'conflict', note: 'Competing bids' })
  relationships.push({ a: v1.id, b: v2.id, type: 'prefer', weight: 6 })
  while (guests.length < n) {
    const org = pick(ORGS), hh = 'H' + ++hid, size = r() < 0.55 ? 1 : r() < 0.8 ? 2 : 3
    const side = r() < (type === 'birthday' ? 0.5 : 0.2) ? 'bride' : 'groom'
    for (let k = 0; k < size && guests.length < n; k++) {
      const senior = r() < 0.06
      add({ name: `${pick(FIRST)} ${pick(LAST)}${type === 'birthday' ? '' : ` · ${org}`}`, household: hh, side, age: senior ? 'senior' : 'adult', wheelchair: senior && r() < 0.3, feelsCold: senior || r() < 0.05 })
    }
  }
  for (let k = 0; k < Math.floor(n / 8); k++) { const a = pick(guests), b = pick(guests); if (a.household !== b.household) relationships.push({ a: a.id, b: b.id, type: 'prefer', weight: 4 + Math.floor(r() * 4) }) }
  const cap = opts.capacity ?? 8
  const { hall, tables, heaters } = buildHall(Math.ceil((n * 1.12) / cap), { capacity: cap, winter: opts.winter ?? false })
  return { guests, relationships, tables, heaters, hall }
}
