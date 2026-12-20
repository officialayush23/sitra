// SITRA seating solver: constraint-aware assignment with minimum-disruption re-optimization.
// Households are seated as units. Hard rules: capacity, conflicts, accessibility, inactive tables.
// Soft rules: seniors near stage, friend preferences, side cohesion, balance, guest movement.
(function (root) {
  const HARD = 100000;

  function rng(seed) {
    let s = seed >>> 0;
    return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  }

  function buildUnits(guests) {
    const map = new Map();
    for (const g of guests) {
      if (g.rsvp !== 'accepted') continue;
      const k = g.household;
      if (!map.has(k)) map.set(k, { id: k, guests: [], size: 0, side: g.side, seniors: 0, wheelchair: false, noise: false });
      const u = map.get(k);
      u.guests.push(g); u.size++;
      if (g.age === 'senior') u.seniors++;
      if (g.wheelchair) u.wheelchair = true;
      if (g.noiseSensitive) u.noise = true;
    }
    return [...map.values()];
  }

  function makeModel(state) {
    const units = buildUnits(state.guests);
    const tables = state.tables.filter(t => t.active);
    const uIndex = new Map(units.map((u, i) => [u.id, i]));
    const gUnit = new Map();
    units.forEach((u, i) => u.guests.forEach(g => gUnit.set(g.id, i)));
    const conflicts = [], prefs = [];
    for (const r of state.relationships) {
      const a = gUnit.get(r.a), b = gUnit.get(r.b);
      if (a === undefined || b === undefined || a === b) continue;
      (r.type === 'conflict' ? conflicts : prefs).push([a, b, r.weight || 5]);
    }
    const neigh = units.map(() => []);
    for (const [a, b, w] of conflicts) { neigh[a].push([b, -1, w]); neigh[b].push([a, -1, w]); }
    for (const [a, b, w] of prefs) { neigh[a].push([b, 1, w]); neigh[b].push([a, 1, w]); }
    return { units, tables, uIndex, conflicts, prefs, neigh };
  }

  // Cost of a single unit sitting at table index ti (unary terms).
  function unaryCost(m, ui, ti, prevTable, wDisrupt) {
    const u = m.units[ui], t = m.tables[ti];
    let c = 0;
    if (u.wheelchair && !t.accessible) c += HARD;
    if (u.seniors) c += u.seniors * t.stageDist * 3;
    if (u.noise) c += t.speakerNear ? 40 : 0;
    if (wDisrupt && prevTable !== undefined && prevTable !== null && prevTable !== t.id) c += wDisrupt * u.size;
    return c;
  }

  function totalCost(m, assign, load, sides, prev, wDisrupt) {
    let c = 0;
    for (let i = 0; i < m.units.length; i++) c += unaryCost(m, i, assign[i], prev[i], wDisrupt);
    for (let t = 0; t < m.tables.length; t++) {
      const over = load[t] - m.tables[t].capacity;
      if (over > 0) c += HARD * over;
      c += sideMix(sides[t]);
      c += emptyish(load[t], m.tables[t].capacity);
    }
    for (const [a, b] of m.conflicts) if (assign[a] === assign[b]) c += HARD;
    for (const [a, b, w] of m.prefs) if (assign[a] !== assign[b]) c += w * 4;
    return c;
  }
  const sideMix = s => Math.min(s.bride, s.groom) * 2;
  const emptyish = (l, cap) => (l > 0 && l < cap * 0.4) ? (cap * 0.4 - l) * 3 : 0;

  function solve(state, opts = {}) {
    const t0 = Date.now();
    const m = makeModel(state);
    const N = m.units.length, T = m.tables.length;
    const rand = rng(opts.seed || 7);
    const wDisrupt = opts.previous ? (opts.disruptWeight || 25) : 0;
    const tIdx = new Map(m.tables.map((t, i) => [t.id, i]));
    const prev = m.units.map(u => {
      if (!opts.previous) return null;
      const tid = opts.previous[u.guests[0].id];
      return tid === undefined ? null : tid;
    });
    const assign = new Array(N).fill(-1);
    const load = new Array(T).fill(0);
    const sides = m.tables.map(() => ({ bride: 0, groom: 0 }));
    const put = (i, t, sign) => { load[t] += sign * m.units[i].size; sides[t][m.units[i].side] += sign * m.units[i].size; };

    const placeCost = (i, t) => {
      let c = unaryCost(m, i, t, prev[i], wDisrupt);
      const over = load[t] + m.units[i].size - m.tables[t].capacity;
      if (over > 0) c += HARD * over;
      for (const [j, kind, w] of m.neigh[i]) {
        if (assign[j] !== t) { if (kind === 1 && assign[j] >= 0) c += w * 4; continue; }
        c += kind === -1 ? HARD : 0;
      }
      const s = sides[t], side = m.units[i].side;
      const ns = { bride: s.bride, groom: s.groom }; ns[side] += m.units[i].size;
      c += sideMix(ns) - sideMix(s);
      return c;
    };

    // Keep unaffected guests where they were, then place the rest (hardest first).
    const order = [...Array(N).keys()];
    if (opts.previous) {
      for (const i of order) {
        const ti = prev[i] !== null ? tIdx.get(prev[i]) : undefined;
        if (ti !== undefined && load[ti] + m.units[i].size <= m.tables[ti].capacity) { assign[i] = ti; put(i, ti, 1); }
      }
    }
    order.sort((a, b) => difficulty(m, b) - difficulty(m, a));
    for (const i of order) {
      if (assign[i] >= 0) continue;
      let best = 0, bc = Infinity;
      for (let t = 0; t < T; t++) { const c = placeCost(i, t); if (c < bc) { bc = c; best = t; } }
      assign[i] = best; put(i, best, 1);
    }

    // Local search: unit moves and swaps with simulated annealing.
    let cur = totalCost(m, assign, load, sides, prev, wDisrupt);
    let bestCost = cur, bestAssign = assign.slice();
    const iters = opts.iterations || 60000;
    let temp = opts.previous ? 4 : 30;
    for (let k = 0; k < iters && N > 0; k++) {
      const i = Math.floor(rand() * N), from = assign[i];
      if (rand() < 0.5) {
        const to = Math.floor(rand() * T); if (to === from) continue;
        put(i, from, -1); assign[i] = to; put(i, to, 1);
        const nc = totalCost(m, assign, load, sides, prev, wDisrupt);
        if (nc <= cur || rand() < Math.exp((cur - nc) / temp)) cur = nc;
        else { put(i, to, -1); assign[i] = from; put(i, from, 1); }
      } else {
        const j = Math.floor(rand() * N), tj = assign[j]; if (tj === from) continue;
        put(i, from, -1); put(j, tj, -1); assign[i] = tj; assign[j] = from; put(i, tj, 1); put(j, from, 1);
        const nc = totalCost(m, assign, load, sides, prev, wDisrupt);
        if (nc <= cur || rand() < Math.exp((cur - nc) / temp)) cur = nc;
        else { put(i, tj, -1); put(j, from, -1); assign[i] = from; assign[j] = tj; put(i, from, 1); put(j, tj, 1); }
      }
      if (cur < bestCost) { bestCost = cur; bestAssign = assign.slice(); }
      temp = Math.max(0.05, temp * 0.9998);
      if (N > 120 && k > iters / 2 && Date.now() - t0 > 4000) break;
    }

    const result = {};
    m.units.forEach((u, i) => u.guests.forEach(g => { result[g.id] = m.tables[bestAssign[i]].id; }));
    const validation = validate(state, result);
    return {
      status: validation.hardViolations === 0 ? 'FEASIBLE' : 'INFEASIBLE',
      assignments: result,
      score: Math.round(bestCost >= HARD ? bestCost % HARD : bestCost),
      validation,
      ms: Date.now() - t0,
    };
  }

  function difficulty(m, i) {
    const u = m.units[i];
    return u.size * 2 + (u.wheelchair ? 50 : 0) + m.neigh[i].filter(n => n[1] === -1).length * 10 + u.seniors * 3;
  }

  // Independent validator: never trust the optimizer's own bookkeeping.
  function validate(state, assignments) {
    const active = new Map(state.tables.filter(t => t.active).map(t => [t.id, t]));
    const loads = {};
    const issues = [];
    let unassigned = 0;
    for (const g of state.guests) {
      if (g.rsvp !== 'accepted') continue;
      const t = assignments[g.id];
      if (!t || !active.has(t)) { unassigned++; issues.push(`${g.name} has no valid table`); continue; }
      loads[t] = (loads[t] || 0) + 1;
      if (g.wheelchair && !active.get(t).accessible) issues.push(`${g.name} needs an accessible table`);
    }
    for (const [t, l] of Object.entries(loads)) if (l > active.get(t).capacity) issues.push(`${active.get(t).name} over capacity (${l}/${active.get(t).capacity})`);
    const byId = new Map(state.guests.map(g => [g.id, g]));
    for (const r of state.relationships) {
      if (r.type !== 'conflict') continue;
      const a = byId.get(r.a), b = byId.get(r.b);
      if (!a || !b || a.rsvp !== 'accepted' || b.rsvp !== 'accepted') continue;
      if (assignments[r.a] && assignments[r.a] === assignments[r.b]) issues.push(`${a.name} and ${b.name} must not share a table`);
    }
    return { hardViolations: issues.length, unassigned, issues };
  }

  function diff(oldA, newA) {
    const moved = [], added = [], removed = [];
    for (const [g, t] of Object.entries(newA)) {
      if (!(g in oldA)) added.push([g, t]);
      else if (oldA[g] !== t) moved.push([g, oldA[g], t]);
    }
    for (const g of Object.keys(oldA)) if (!(g in newA)) removed.push([g, oldA[g]]);
    return { moved, added, removed, unchanged: Object.keys(newA).length - moved.length - added.length };
  }

  const api = { solve, validate, diff, rng };
  if (typeof module !== 'undefined') module.exports = api; else root.SitraSolver = api;
})(this);
