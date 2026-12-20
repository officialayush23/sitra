// SITRA front end: plan generation, live disruptions, approval flow, catering and audit trail.
(function () {
  const S = window.SitraSolver, D = window.SitraData;
  const $ = id => document.getElementById(id);
  let st = null, approved = {}, version = 0, proposal = null, snapshot = null, selected = null;
  const byId = () => new Map(st.guests.map(g => [g.id, g]));
  const clone = o => JSON.parse(JSON.stringify(o));
  const now = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function log(msg, cls) {
    const d = document.createElement('div');
    d.innerHTML = `<time>${now()}</time>${cls ? `<span class="pill ${cls}">${cls === 'pass' ? 'APPROVED' : cls === 'fail' ? 'REJECTED' : cls === 'review' ? 'REVIEW' : 'EVENT'}</span> ` : ''}${msg}`;
    $('log').prepend(d);
  }
  function engine(text, ok) { $('engtxt').textContent = text; $('engdot').style.background = ok ? 'var(--pass)' : 'var(--review)'; }

  // ---------- plan generation ----------
  function generate() {
    const n = +$('size').value;
    st = D.generate(n, 42); proposal = null; selected = null; $('log').innerHTML = '';
    engine('Solving…', false);
    setTimeout(() => {
      const r = S.solve(st);
      approved = r.assignments; version = 1;
      log(`Initial plan for ${confirmed()} guests across ${active()} tables: ${r.status}, ${r.validation.hardViolations} hard-rule violations, solved in ${r.ms} ms.`, 'pass');
      engine(`Solved in ${r.ms} ms`, true);
      fillTableSelect(); render();
    }, 30);
  }
  const confirmed = () => st.guests.filter(g => g.rsvp === 'accepted').length;
  const active = () => st.tables.filter(t => t.active).length;

  // ---------- re-optimization with approval ----------
  function reoptimize(label) {
    engine('Re-optimizing…', false);
    setTimeout(() => {
      const r = S.solve(st, { previous: approved, disruptWeight: 25 });
      const d = S.diff(approved, r.assignments);
      proposal = { label, r, d };
      engine(`Re-optimized in ${r.ms} ms`, true);
      log(`${esc(label)}: proposal moves ${d.moved.length}, seats ${d.added.length} new, releases ${d.removed.length}. Awaiting approval.`, 'review');
      render();
    }, 30);
  }
  function startDisruption() {
    if (!st) return false;
    if (proposal) { alert('Approve or reject the pending proposal first.'); return false; }
    snapshot = clone(st); return true;
  }
  function approve() {
    if (!proposal) return;
    approved = proposal.r.assignments; version++;
    log(`Plan v${version} approved (${esc(proposal.label)}). ${proposal.d.moved.length} guests moved, ${proposal.d.unchanged} unchanged.`, 'pass');
    proposal = null; snapshot = null; fillTableSelect(); render();
  }
  function reject() {
    if (!proposal) return;
    st = snapshot; snapshot = null;
    log(`Proposal rejected (${esc(proposal.label)}). Plan v${version} stays in force.`, 'fail');
    proposal = null; fillTableSelect(); render();
  }

  // ---------- disruptions ----------
  function cancelHousehold() {
    if (!startDisruption()) return;
    const groups = {};
    st.guests.forEach(g => { if (g.rsvp === 'accepted' && !g.name.includes('Mehta') && !g.name.includes('Patil')) (groups[g.household] = groups[g.household] || []).push(g); });
    const cands = Object.values(groups).filter(a => a.length >= 3);
    const h = cands[Math.floor(Math.random() * cands.length)] || Object.values(groups)[0];
    h.forEach(g => { g.rsvp = 'declined'; });
    log(`${h.length} guests of the ${h[0].name.split(' ').slice(-1)[0]} household cancelled.`);
    reoptimize(`${h[0].name.split(' ').slice(-1)[0]} household cancelled (${h.length})`);
  }
  function disableTable() {
    const id = $('tsel').value; if (!id || !startDisruption()) return;
    const t = st.tables.find(t => t.id === id); t.active = false;
    log(`${t.name} marked unavailable.`);
    reoptimize(`${t.name} unavailable`);
  }
  function walkIns() {
    if (!startDisruption()) return;
    const base = st.guests.length, hh = 'HW' + base;
    const mk = (name, household, extra) => st.guests.push(Object.assign({ id: 'W' + (st.guests.length + 1), name, household, side: 'groom', rsvp: 'accepted', age: 'adult', wheelchair: false, noiseSensitive: false, meal: 'Vegetarian' }, extra));
    mk('Varun Kapoor', hh, {}); mk('Simran Kapoor', hh, { meal: 'Jain' });
    mk('Ravi Nair', hh + 'a', { side: 'bride', meal: 'Non-veg' }); mk('Farah Shaikh', hh + 'b', { side: 'bride' }); mk('Om Joshi', hh + 'c', { age: 'senior', meal: 'Jain' });
    log('5 walk-in guests arrived, including the Kapoor couple.');
    reoptimize('5 walk-in guests');
  }
  function needsWheelchair() {
    if (!startDisruption()) return;
    const tables = new Map(st.tables.map(t => [t.id, t]));
    const cands = st.guests.filter(g => g.rsvp === 'accepted' && !g.wheelchair && approved[g.id] && !tables.get(approved[g.id]).accessible);
    if (!cands.length) { snapshot = null; return alert('Everyone is already at an accessible table.'); }
    const g = cands[Math.floor(Math.random() * cands.length)]; g.wheelchair = true;
    log(`${esc(g.name)} now needs wheelchair access (was at ${tables.get(approved[g.id]).name}).`);
    reoptimize(`${g.name} needs wheelchair access`);
  }

  // ---------- plain-language rules ----------
  function addRule() {
    const txt = $('nl').value.trim(); const out = $('nlout');
    const m = txt.match(/(?:keep|seat|put)\s+(.+?)\s+(?:and|&)\s+(.+?)\s+(apart|separate|separately|away|together)\b/i);
    if (!st) { out.innerHTML = 'Generate a plan first.'; return; }
    if (!m) { out.innerHTML = '<span class="pill review">REVIEW</span> Try: “keep Uncle Rajesh Patil and Amit Patil apart” or “seat X and Y together”.'; return; }
    const find = q => st.guests.filter(g => g.rsvp === 'accepted' && g.name.toLowerCase().includes(q.toLowerCase().replace(/^(mr\.?|mrs\.?|ms\.?)\s+/, '')));
    const A = find(m[1]), B = find(m[2]);
    const amb = (q, r) => r.length === 0 ? `No guest matches “${esc(q)}”.` : r.length > 1 ? `“${esc(q)}” matches ${r.length} guests: ${r.slice(0, 4).map(g => esc(g.name)).join(', ')}${r.length > 4 ? '…' : ''}. Be more specific.` : '';
    const problem = amb(m[1], A) || amb(m[2], B);
    if (problem) { out.innerHTML = `<span class="pill review">CLARIFY</span> ${problem}`; return; }
    const apart = !/together/i.test(m[3]);
    if (!startDisruption()) return;
    st.relationships.push({ a: A[0].id, b: B[0].id, type: apart ? 'conflict' : 'prefer', weight: 9, note: 'Organizer rule' });
    out.innerHTML = `<span class="pill ${apart ? 'fail' : 'pass'}">${apart ? 'HARD · MUST NOT SHARE TABLE' : 'SOFT · PREFER SAME TABLE'}</span> ${esc(A[0].name)} ↔ ${esc(B[0].name)}`;
    log(`Rule added: ${esc(A[0].name)} and ${esc(B[0].name)} ${apart ? 'must not share a table' : 'should sit together'}.`);
    $('nl').value = '';
    reoptimize(`Rule: ${A[0].name} ${apart ? 'apart from' : 'with'} ${B[0].name}`);
  }

  // ---------- rendering ----------
  function current() { return proposal ? proposal.r.assignments : approved; }
  function render() {
    if (!st) return;
    const A = current(), V = S.validate(st, A);
    $('s-guests').textContent = confirmed();
    $('s-tables').textContent = active();
    $('s-hard').innerHTML = `<span class="${V.hardViolations ? 'bad' : 'good'}">${V.hardViolations}</span>`;
    $('s-score').textContent = proposal ? proposal.r.score : '—';
    $('s-ver').textContent = proposal ? `v${version} → v${version + 1}` : `v${version}`;
    $('plantag').innerHTML = proposal ? '<span class="pill review">PROPOSED</span>' : `<span class="pill pass">APPROVED v${version}</span>`;
    drawFloor(A); drawProposal(); drawTable(A); drawCatering(A);
  }

  function drawFloor(A) {
    const svg = $('floor'), tables = st.tables;
    const maxX = Math.max(...tables.map(t => t.x)) + 80, maxY = Math.max(...tables.map(t => t.y)) + 70;
    svg.setAttribute('viewBox', `0 0 ${maxX} ${maxY}`);
    const load = {}; Object.values(A).forEach(t => load[t] = (load[t] || 0) + 1);
    const moved = new Set(proposal ? proposal.d.moved.map(m => m[2]).concat(proposal.d.added.map(a => a[1])) : []);
    let h = `<rect x="${maxX / 2 - 160}" y="22" width="320" height="56" rx="28" fill="var(--blue)"/><text x="${maxX / 2}" y="56" text-anchor="middle" fill="#fff" font-size="16" font-weight="600">STAGE · MANDAP</text>`;
    const spk = tables.filter(t => t.speakerNear); if (spk.length) h += `<text x="${spk[0].x + 40}" y="${spk[0].y - 40}" font-size="18">🔊</text>`;
    h += `<text x="14" y="${maxY - 14}" font-size="12" fill="var(--ink-3)">ENTRANCE ▸</text>`;
    for (const t of tables) {
      const l = load[t.id] || 0, ratio = l / t.capacity;
      const fill = !t.active ? 'var(--nc-bg)' : ratio > 1 ? 'var(--fail-bg)' : ratio >= .8 ? 'var(--pass-bg)' : ratio > 0 ? 'var(--blue-50)' : 'var(--card)';
      const stroke = selected === t.id ? 'var(--ink)' : moved.has(t.id) ? 'var(--orange)' : 'var(--line)';
      h += `<g class="tbl" data-id="${t.id}"><circle cx="${t.x}" cy="${t.y}" r="38" fill="${fill}" stroke="${stroke}" stroke-width="${moved.has(t.id) || selected === t.id ? 3.5 : 1.5}"/>`;
      h += `<text x="${t.x}" y="${t.y - 4}" text-anchor="middle" font-size="13" font-weight="600" fill="var(--ink)">${t.id}</text>`;
      h += `<text x="${t.x}" y="${t.y + 14}" text-anchor="middle" font-size="12" fill="var(--ink-2)">${t.active ? `${l}/${t.capacity}` : 'CLOSED'}</text>`;
      if (t.accessible && t.active) h += `<text x="${t.x + 24}" y="${t.y - 24}" font-size="13">♿</text>`;
      if (!t.active) h += `<line x1="${t.x - 22}" y1="${t.y - 22}" x2="${t.x + 22}" y2="${t.y + 22}" stroke="var(--fail)" stroke-width="2"/>`;
      h += '</g>';
    }
    svg.innerHTML = h;
    svg.querySelectorAll('.tbl').forEach(g => g.onclick = () => { selected = g.dataset.id; if ([...$('tsel').options].some(o => o.value === selected)) $('tsel').value = selected; render(); });
  }

  function drawProposal() {
    const card = $('propcard');
    if (!proposal) { card.style.display = 'none'; return; }
    card.style.display = '';
    const { r, d, label } = proposal, G = byId(), T = new Map(st.tables.map(t => [t.id, t.name]));
    const status = r.validation.hardViolations === 0 ? '<span class="pill pass">PASS · all hard rules met</span>' : '<span class="pill fail">FAIL · hard rules violated</span>';
    let h = `<p style="margin:0 0 8px;font-weight:600">${esc(label)}</p>${status}
      <table class="g" style="margin:10px 0"><tr><td>Guests moved</td><td class="mono"><b>${d.moved.length}</b></td></tr>
      <tr><td>Guests unchanged</td><td class="mono">${d.unchanged}</td></tr>
      <tr><td>Newly seated</td><td class="mono">${d.added.length}</td></tr>
      <tr><td>Seats released</td><td class="mono">${d.removed.length}</td></tr>
      <tr><td>Solve time</td><td class="mono">${r.ms} ms</td></tr></table>`;
    if (r.validation.issues.length) h += `<div class="small bad">${r.validation.issues.slice(0, 5).map(esc).join('<br>')}</div>`;
    const rows = d.moved.slice(0, 10).map(([g, a, b]) => `<tr><td>${esc(G.get(g)?.name || g)}</td><td class="mono">${a} → <b>${b}</b></td></tr>`)
      .concat(d.added.slice(0, 6).map(([g, b]) => `<tr><td>${esc(G.get(g)?.name || g)} <span class="pill info">NEW</span></td><td class="mono">→ <b>${b}</b></td></tr>`));
    if (rows.length) h += `<table class="g">${rows.join('')}</table>`;
    if (d.moved.length > 10) h += `<p class="small">…and ${d.moved.length - 10} more</p>`;
    $('propbody').innerHTML = h;
  }

  function drawTable(A) {
    if (!selected) return;
    const t = st.tables.find(x => x.id === selected); if (!t) return;
    const G = st.guests.filter(g => A[g.id] === t.id);
    const byIdM = byId();
    const conflicts = st.relationships.filter(r => r.type === 'conflict' && A[r.a] === t.id && A[r.b] === t.id && byIdM.get(r.a)?.rsvp === 'accepted' && byIdM.get(r.b)?.rsvp === 'accepted');
    const wcOK = G.every(g => !g.wheelchair || t.accessible);
    $('tdtitle').textContent = `${t.name} · ${G.length}/${t.capacity}`;
    let h = `<div style="margin-bottom:10px">
      <span class="pill ${G.length <= t.capacity ? 'pass' : 'fail'}">${G.length <= t.capacity ? 'PASS' : 'FAIL'} · capacity</span>
      <span class="pill ${conflicts.length ? 'fail' : 'pass'}">${conflicts.length ? 'FAIL' : 'PASS'} · conflicts</span>
      <span class="pill ${wcOK ? 'pass' : 'fail'}">${wcOK ? 'PASS' : 'FAIL'} · accessibility</span>
      ${t.speakerNear ? '<span class="pill review">REVIEW · speaker zone</span>' : ''}</div>`;
    h += '<table class="g">' + G.map(g => `<tr><td>${esc(g.name)}</td><td style="text-align:right">
      ${g.age === 'senior' ? '<span class="pill info">Senior</span>' : ''}${g.wheelchair ? '<span class="pill info">♿</span>' : ''}<span class="pill">${esc(g.meal)}</span></td></tr>`).join('') + '</table>';
    if (!t.active) h = '<span class="pill fail">CLOSED</span> This table is unavailable.';
    $('tdetail').innerHTML = h;
  }

  function drawCatering(A) {
    const meals = {}, tableMeals = {};
    st.guests.forEach(g => { if (g.rsvp !== 'accepted' || !A[g.id]) return; meals[g.meal] = (meals[g.meal] || 0) + 1; if (A[g.id] === selected) tableMeals[g.meal] = (tableMeals[g.meal] || 0) + 1; });
    const rows = o => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="mono" style="text-align:right">${v}</td></tr>`).join('');
    let h = `<table class="g">${rows(meals)}</table>`;
    if (selected && Object.keys(tableMeals).length) h += `<p style="margin:12px 0 4px;color:var(--ink);font-weight:600">${selected} delivery list</p><table class="g">${rows(tableMeals)}</table>`;
    $('catering').innerHTML = h;
  }

  function fillTableSelect() {
    $('tsel').innerHTML = st.tables.filter(t => t.active).map(t => `<option value="${t.id}">${t.name}</option>`).join('');
  }

  function search() {
    const q = $('search').value.trim().toLowerCase(); if (!st || q.length < 2) { $('found').innerHTML = ''; return; }
    const A = current();
    const hits = st.guests.filter(g => g.name.toLowerCase().includes(q)).slice(0, 8);
    $('found').innerHTML = hits.map(g => `${esc(g.name)} → ${g.rsvp !== 'accepted' ? '<span class="pill">DECLINED</span>' : `<b>${A[g.id] || '—'}</b>`}`).join('<br>') || 'No match.';
  }

  // ---------- wiring ----------
  $('gen').onclick = generate;
  $('d-cancel').onclick = cancelHousehold;
  $('d-table').onclick = disableTable;
  $('d-walk').onclick = walkIns;
  $('d-wheel').onclick = needsWheelchair;
  $('nlgo').onclick = addRule;
  $('approve').onclick = approve;
  $('reject').onclick = reject;
  $('search').oninput = search;
  $('theme').onclick = () => { document.documentElement.classList.toggle('dark'); try { localStorage.setItem('sitra-theme', document.documentElement.classList.contains('dark') ? 'dark' : 'light'); } catch (e) {} };
  try { if (localStorage.getItem('sitra-theme') === 'dark') document.documentElement.classList.add('dark'); } catch (e) {}
  generate();
})();
