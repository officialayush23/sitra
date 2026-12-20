import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Backend, Health } from '../lib/backend'
import type { ActivityItem, EventPayload, EventState, Guest, Member, Perm, Relationship, Role, Table, User } from '../lib/types'
import type { TraceStep } from '../lib/agent'
import { ROLE_INFO, eventType } from '../lib/eventTypes'
import { computeWarmth } from '../lib/venue'
import { validate } from '../lib/solver'
import { seatsFor } from '../lib/seats'
import { useSpeechInput, useSpeechOutput } from '../lib/speech'
import { authApi, isDemoUser } from '../lib/auth'
import Floor2D from '../components/Floor2D'
import AgentGraph from '../components/AgentGraph'
import { Empty, ProposalCard, TablesGrid, fmtTime, isPending, shownPlan } from '../components/Shared'

const Hall3D = lazy(() => import('../components/Hall3D'))
const clone = <T,>(o: T): T => JSON.parse(JSON.stringify(o))

type Tab = 'agent' | 'hall' | 'guests' | 'rules' | 'venue' | 'checkin' | 'catering' | 'team' | 'activity'
const TABS: { id: Tab; label: string; icon: string; perm: Perm }[] = [
  { id: 'agent', label: 'Agent', icon: '✦', perm: 'agent' },
  { id: 'hall', label: 'Hall', icon: '◎', perm: 'view_people' },
  { id: 'guests', label: 'Guests', icon: '☺', perm: 'view_people' },
  { id: 'rules', label: 'Rules', icon: '⇄', perm: 'view_private' },
  { id: 'venue', label: 'Venue', icon: '▦', perm: 'edit' },
  { id: 'checkin', label: 'Check-in', icon: '✓', perm: 'checkin' },
  { id: 'catering', label: 'Catering', icon: '◍', perm: 'catering' },
  { id: 'team', label: 'Team', icon: '⚇', perm: 'view' },
  { id: 'activity', label: 'Activity', icon: '⚡', perm: 'view' },
]
interface Msg { role: 'user' | 'agent'; text: string; intent?: string; proposal?: boolean }

export default function Workspace({ be, user, id, health, onBack, dark, setDark, onSignOut }: {
  be: Backend; user: User; id: string; health: Health | null; onBack: () => void; dark: boolean; setDark: (f: (d: boolean) => boolean) => void; onSignOut: () => void
}) {
  const [d, setD] = useState<EventPayload | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>(() => (location.hash.split('/')[3] as Tab) || 'agent')
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [view, setView] = useState<'2d' | 'tables' | '3d'>('2d')
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [input, setInput] = useState('')
  const [trace, setTrace] = useState<TraceStep[]>([]); const [lit, setLit] = useState(0); const [engine, setEngine] = useState('')
  const msgsEnd = useRef<HTMLDivElement>(null)
  const tts = useSpeechOutput()

  const flash = (t: string) => { setToast(t); setTimeout(() => setToast(null), 3200) }
  const load = useCallback(async () => { try { setD(await be.getEvent(id)); setErr(null) } catch (e) { setErr((e as Error).message) } }, [be, id])
  useEffect(() => { load() }, [load])
  // stay in sync with teammates: refresh every 8 s while the tab is visible
  useEffect(() => {
    if (be.kind !== 'remote') return
    const t = setInterval(() => { if (document.visibilityState === 'visible' && !busy) load() }, 8000)
    return () => clearInterval(t)
  }, [be, busy, load])
  useEffect(() => { msgsEnd.current?.scrollIntoView({ block: 'end' }) }, [msgs, busy])
  useEffect(() => { if (lit < trace.length) { const t = setTimeout(() => setLit(l => l + 1), 240); return () => clearTimeout(t) } }, [lit, trace])
  const allowed = useMemo(() => TABS.filter(t => d?.perms.includes(t.perm)), [d])
  useEffect(() => { if (d && !allowed.some(t => t.id === tab)) setTab(allowed[0]?.id ?? 'team') }, [d, allowed, tab])
  useEffect(() => { history.replaceState(null, '', `#/e/${id}/${tab}`) }, [id, tab])
  useEffect(() => {
    if (d && msgs.length === 0) {
      const t = eventType(d.meta.type)
      setMsgs([{ role: 'agent', text: d.perms.includes('agent')
        ? `${t.icon} ${d.meta.name}: ${d.state.guests.filter(g => g.rsvp === 'accepted').length} guests on plan v${d.version}. Tell me what changes, by typing or with the mic. As ${ROLE_INFO[d.role].label.toLowerCase()} you can ${d.perms.includes('approve') ? 'also approve changes' : 'propose changes; a planner approves them'}.`
        : `You're a ${ROLE_INFO[d.role].label.toLowerCase()} on this event.` }])
    }
  }, [d, msgs.length])

  const act = async (fn: () => Promise<EventPayload | void>, ok?: string) => {
    setBusy(true)
    try { const r = await fn(); if (r) setD(r); if (ok) flash(ok) } catch (e) { flash((e as Error).message) } finally { setBusy(false) }
  }
  const say = useCallback((text: string, extra: Partial<Msg> = {}) => { setMsgs(m => [...m, { role: 'agent', text, ...extra }]); tts.speak(text) }, [tts])

  const send = useCallback(async (raw: string) => {
    const text = raw.trim()
    if (!text || busy || !d) return
    setInput(''); setMsgs(m => [...m, { role: 'user', text }])
    const p = isPending(d.proposal) ? d.proposal : null
    if (p && /^why\b.*\b(move|moved|moving|change|changed)\b/i.test(text)) {
      const names = new Map((p.event ?? d.state).guests.map(g => [g.id, g.name]))
      say(p.d.moved.slice(0, 6).map(([g, a, b]) => `${names.get(g)}: ${a} → ${b}, ${p.reasons[g] ?? ''}`).join('\n') || 'No one moved; the change only used free seats.')
      return
    }
    setBusy(true)
    try {
      const r = await be.agent(id, text, msgs.slice(-8).map(m => ({ role: m.role, text: m.text })))
      setD(r.eventState); setTrace(r.trace); setLit(0); setEngine(r.engine)
      say(r.reply, { intent: r.intent, proposal: !!r.proposal && isPending(r.proposal) })
    } catch (e) { say((e as Error).message) } finally { setBusy(false) }
  }, [be, id, busy, d, msgs, say])
  const stt = useSpeechInput(useCallback((t: string) => send(t), [send]))

  if (err && !d) return <main className="page"><div className="card glass"><h2>Can't open this event</h2><p className="small">{err}</p><button className="btn" onClick={onBack}>Back to events</button></div></main>
  if (!d) return <main className="page"><p className="small">Loading event…</p></main>

  const t = eventType(d.meta.type)
  const { st, a, pending } = shownPlan(d)
  const byId = new Map(st.guests.map(g => [g.id, g]))
  const movedTables = new Set(pending ? [...pending.d.moved.map(m => m[2]), ...pending.d.added.map(x => x[1])] : [])
  const movedGuests = new Set(pending ? [...pending.d.moved.map(m => m[0]), ...pending.d.added.map(x => x[0])] : [])
  const planKey = `${d.version}-${pending?.id ?? 'a'}`
  const can = (p: Perm) => d.perms.includes(p)
  const decide = (approve: boolean) => d.proposal && act(() => be.decide(id, d.proposal!.id, approve), approve ? `Plan v${d.version + 1} is live` : 'Change rejected')
  const pick = (tid: string) => { setSelected(tid); if (tab !== 'agent' && tab !== 'hall') setTab('hall') }
  const accepted = st.guests.filter(g => g.rsvp === 'accepted')
  const V = validate(st, a)
  const winter = st.hall.winter !== false
  const cold = accepted.filter(g => g.feelsCold && a[g.id])
  const tw = new Map(st.tables.map(x => [x.id, x.warmth]))
  const warmPct = cold.length ? Math.round((cold.filter(g => (tw.get(a[g.id]) ?? 0) >= 0.5).length / cold.length) * 100) : 100
  const arrived = accepted.filter(g => g.checkedIn).length

  const hall = (
    <div className="card glass">
      <div className="viewhead">
        <h2>{t.icon} Hall</h2>
        <span className={`pill ${pending ? 'review' : 'pass'}`}>{pending ? 'PROPOSED' : `APPROVED v${d.version}`}</span>
        <div className="tabs" style={{ marginLeft: 'auto' }}>
          <button className={view === '2d' ? 'on' : ''} onClick={() => setView('2d')}>Floor</button>
          <button className={view === 'tables' ? 'on' : ''} onClick={() => setView('tables')}>Tables</button>
          <button className={view === '3d' ? 'on' : ''} onClick={() => setView('3d')}>3D</button>
        </div>
      </div>
      {view === 'tables' ? <TablesGrid st={st} shown={a} selected={selected} moved={movedTables} onPick={pick} />
        : view === '3d' ? <div className="stage3d"><Suspense fallback={<div className="small" style={{ padding: 20 }}>Loading 3D hall…</div>}><Hall3D st={st} assignments={a} movedTables={movedTables} selected={selected} onSelect={pick} planKey={planKey} dark={dark} stageLabel={t.stage} /></Suspense><span className="hint">Drag to orbit · pinch or scroll to zoom</span></div>
          : <Floor2D st={st} assignments={a} movedTables={movedTables} movedGuests={movedGuests} selected={selected} onSelect={pick} planKey={planKey} stageLabel={t.stage} />}
      <div className="legend">
        <span><i style={{ background: 'var(--bride)' }} />{t.sides[0]}</span><span><i style={{ background: 'var(--groom)' }} />{t.sides[1]}</span>
        {winter && <><span><i style={{ background: 'var(--frost)' }} />Feels the cold</span><span><i style={{ background: 'var(--heat)' }} />Heater warmth</span></>}
        <span><i style={{ background: 'var(--review)' }} />Changed</span><span>♿ accessible</span>
      </div>
    </div>
  )
  const stats = (
    <div className="stats">
      <div className="stat glass"><b>{accepted.length}</b><span>Confirmed</span></div>
      <div className="stat glass"><b>{st.tables.filter(x => x.active).length}</b><span>Active tables</span></div>
      <div className="stat glass"><b style={{ color: V.hardViolations ? 'var(--fail)' : 'var(--pass)' }}>{V.hardViolations}</b><span>Rule violations</span></div>
      <div className="stat glass"><b style={{ color: V.unassigned ? 'var(--review)' : undefined }}>{V.unassigned}</b><span>Without a seat</span></div>
      {winter ? <div className="stat glass"><b style={{ color: warmPct >= 80 ? 'var(--pass)' : 'var(--review)' }}>{warmPct}%</b><span>Cold-sensitive kept warm</span></div>
        : <div className="stat glass"><b>{arrived}</b><span>Checked in</span></div>}
      <div className="stat glass"><b>{pending ? `v${d.version}→${d.version + 1}` : `v${d.version}`}</b><span>Plan version</span></div>
    </div>
  )
  const tableDetail = (() => {
    const tb = st.tables.find(x => x.id === selected)
    if (!tb) return <div className="card glass"><h2>Table details</h2><p className="small">Tap a table in the hall.</p></div>
    const gs = seatsFor(st, a, tb.id)
    return (
      <div className="card glass">
        <h2>{tb.name} · {gs.length}/{tb.capacity}</h2>
        {!tb.active ? <span className="pill fail">CLOSED</span> : <>
          <div style={{ marginBottom: 10 }}>
            <span className={`pill ${gs.length <= tb.capacity ? 'pass' : 'fail'}`}>capacity</span>
            <span className={`pill ${gs.every(g => !g.wheelchair || tb.accessible) ? 'pass' : 'fail'}`}>access</span>
            {winter && <span className="pill heat">warmth {Math.round(tb.warmth * 100)}%</span>}
          </div>
          <table className="list"><tbody>{gs.map(g => (
            <tr key={g.id}><td><span className="sidedot" style={{ background: g.side === 'bride' ? 'var(--bride)' : 'var(--groom)' }} />{g.name}{g.checkedIn ? ' ✓' : ''}</td>
              <td className="r">{g.feelsCold && winter && <span className="pill">🧣</span>}{g.wheelchair && <span className="pill">♿</span>}<span className="pill">{g.meal}</span></td></tr>
          ))}</tbody></table>
        </>}
      </div>
    )
  })()
  const lastProp = d.proposal
  const proposalCard = lastProp && (isPending(lastProp) || Date.now() / 1000 - (lastProp as { created: number }).created < 600)
    ? <ProposalCard p={lastProp} names={new Map([...d.state.guests, ...(lastProp.event?.guests ?? [])].map(g => [g.id, g]))} canApprove={can('approve')} busy={busy} onDecide={decide} /> : null

  const chat = (
    <div className="card glass agentPanel">
      <div className="agent-head">
        <div className={`agent-avatar ${tts.speaking || stt.listening ? 'talking' : ''}`}>✦</div>
        <div style={{ flex: 1, minWidth: 0 }}><b>Event agent</b><span>{health?.agent === 'langgraph' ? 'LangGraph' : 'On-device graph'}{engine ? ` · ${engine.replace('langgraph + ', '').replace('browser agent + ', '')}` : ''}</span></div>
        {tts.supported && <button className={`iconbtn ${tts.enabled ? 'on' : ''}`} aria-label="Toggle voice replies" onClick={() => tts.setEnabled(v => !v)}>{tts.enabled ? '🔊' : '🔈'}</button>}
      </div>
      <div className="msgs" aria-live="polite">
        {msgs.map((m, i) => (
          <div key={i} className={`msg ${m.role}`}>{m.text}
            {m.role === 'agent' && m.proposal && isPending(d.proposal) && i === msgs.length - 1 && can('approve') && (
              <div className="row" style={{ marginTop: 10 }}><button className="btn ok" disabled={busy} onClick={() => decide(true)}>Approve</button><button className="btn" disabled={busy} onClick={() => decide(false)}>Reject</button></div>)}
            {m.role === 'agent' && m.intent && <div className="meta"><span className="pill">{m.intent.replace('_', ' ')}</span></div>}
          </div>
        ))}
        {busy && <div className="typing"><i /><i /><i /></div>}
        <div ref={msgsEnd} />
      </div>
      {stt.listening && <div className="listening">● Listening… {stt.interim}</div>}
      {stt.error && <div className="listening">{stt.error}</div>}
      <div className="suggest">{suggestions(d, st).map(s => <button key={s} disabled={busy} onClick={() => (s === 'Approve' || s === 'Reject' ? decide(s === 'Approve') : send(s))}>{s}</button>)}</div>
      <form className="composer" onSubmit={e => { e.preventDefault(); send(input) }}>
        <textarea rows={1} value={input} placeholder="Tell the agent what changed…" onChange={e => setInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input) } }} />
        {stt.supported && <button type="button" className={`round mic ${stt.listening ? 'live' : ''}`} aria-label={stt.listening ? 'Stop listening' : 'Speak'} onClick={() => (stt.listening ? stt.stop() : stt.start())}>🎙</button>}
        <button type="submit" className="round send" aria-label="Send" disabled={busy || !input.trim()}>↑</button>
      </form>
    </div>
  )

  const body = (() => {
    switch (tab) {
      case 'agent': return (
        <div className="ws-agent">
          <div className="col">{chat}</div>
          <div className="col">{stats}{hall}</div>
          <div className="col side">{proposalCard}<div className="card glass"><h2>Agent graph <span className="sub">last turn</span></h2><AgentGraph trace={trace} lit={lit} engine={engine} />{!trace.length && <p className="small">Send a message to watch the agent move through its graph.</p>}</div>{tableDetail}</div>
        </div>)
      case 'hall': return <div className="ws-two"><div className="col">{stats}{hall}</div><div className="col side">{proposalCard}{tableDetail}</div></div>
      case 'guests': return <GuestsTab d={d} st={st} a={a} sides={t.sides} canEdit={can('edit') && !pending} locked={!!pending && can('edit')} busy={busy} save={(s, why) => act(() => be.putState(id, s, why), 'Saved')} replan={() => act(() => be.replan(id), 'Re-plan proposed')} onPick={pick} />
      case 'rules': return <RulesTab d={d} canEdit={can('edit') && !pending} busy={busy} save={s => act(() => be.putState(id, s, 'Seating rules edited'), 'Rules saved')} replan={() => act(() => be.replan(id), 'Re-plan proposed')} ask={m => { setTab('agent'); send(m) }} />
      case 'venue': return <VenueTab d={d} busy={busy} locked={!!pending} save={s => act(() => be.putState(id, s, 'Venue edited'), 'Venue saved')} replan={() => act(() => be.replan(id), 'Re-plan proposed')} />
      case 'checkin': return <CheckinTab d={d} busy={busy} onCheck={(gid, on) => act(async () => { await be.checkin(id, gid, on); return be.getEvent(id) }, on ? 'Checked in' : 'Check-in undone')} />
      case 'catering': return <CateringTab st={d.state} a={d.approved} name={d.meta.name} />
      case 'team': return <TeamTab d={d} me={user.email} busy={busy} add={(e, r, n) => act(async () => { await be.addMember(id, e, r, n); return be.getEvent(id) }, 'Team updated')} remove={e => act(async () => { await be.removeMember(id, e); return be.getEvent(id) }, 'Removed')} />
      case 'activity': return <ActivityTab be={be} id={id} d={d} health={health} />
    }
  })()

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner glass">
          <button className="iconbtn" aria-label="Back to events" onClick={onBack}>←</button>
          <div className="title" style={{ minWidth: 0 }}><h1 className="ellipsis">{d.meta.name}</h1><p className="ellipsis">{t.name}{d.meta.date ? ` · ${new Date(d.meta.date).toLocaleDateString([], { day: 'numeric', month: 'short' })}` : ''}{d.meta.venue ? ` · ${d.meta.venue}` : ''}</p></div>
          <div className="chips">
            <span className="chip hideSm"><span className="dot" style={{ background: health ? 'var(--pass)' : 'var(--nc)' }} />{health?.runtime === 'aws-lambda' ? 'AWS' : health?.runtime === 'browser' ? 'This browser' : 'Server'}</span>
            {isDemoUser(user)
              ? <select className={`chip rolesel role-${d.role}`} aria-label="Try another role" value={d.role} onChange={e => { authApi.startDemo(e.target.value as Role); location.reload() }}>
                  {(['owner', 'planner', 'coordinator', 'catering', 'viewer'] as Role[]).map(r => <option key={r} value={r}>{`Demo · ${ROLE_INFO[r].label}`}</option>)}
                </select>
              : <span className={`chip role-${d.role}`}>{ROLE_INFO[d.role].label}</span>}
            <button className="iconbtn" aria-label="Toggle dark mode" onClick={() => setDark(x => !x)}>{dark ? '☀' : '☾'}</button>
            <button className="chip signout" aria-label="Sign out" title={`Signed in as ${user.email}`} onClick={onSignOut}>Sign out</button>
          </div>
        </div>
      </header>
      <div className="ws">
        <nav className="rail glass" aria-label="Event sections">
          {allowed.map(x => <button key={x.id} className={tab === x.id ? 'on' : ''} onClick={() => setTab(x.id)} title={x.label}><span>{x.icon}</span><em>{x.label}</em>{x.id === 'agent' && pending && <i className="badge" />}</button>)}
        </nav>
        <main className="ws-main">{body}</main>
      </div>
      <nav className="tabbar glass" aria-label="Sections">
        {allowed.slice(0, 4).map(x => <button key={x.id} className={tab === x.id ? 'on' : ''} onClick={() => { setTab(x.id); setMore(false) }}><span>{x.icon}</span>{x.label}{x.id === 'agent' && pending && <i className="badge" />}</button>)}
        {allowed.length > 4 && <button className={allowed.slice(4).some(x => x.id === tab) || more ? 'on' : ''} onClick={() => setMore(m => !m)}><span>⋯</span>More</button>}
      </nav>
      {more && <div className="sheet glass">{allowed.slice(4).map(x => <button key={x.id} onClick={() => { setTab(x.id); setMore(false) }}><span>{x.icon}</span>{x.label}</button>)}</div>}
      {toast && <div className="toast glass">{toast}</div>}
    </>
  )
}

function suggestions(d: EventPayload, st: EventState): string[] {
  if (isPending(d.proposal)) return [...(d.perms.includes('approve') ? ['Approve', 'Reject'] : []), 'Why did they move?']
  const winter = st.hall.winter !== false
  const firstActive = st.tables.find(t => t.active)?.id.slice(1) ?? '1'
  const someone = st.guests.find(g => g.rsvp === 'accepted' && g.age === 'senior')?.name ?? st.guests[0]?.name
  return [winter ? 'The heater near table 4 tripped' : `Close table ${firstActive}`, '5 extra guests just arrived', `Where is ${someone}?`, winter ? 'Which tables are cold?' : 'How many guests are confirmed?', 'How many Jain meals?', `Close table ${Math.min(3, st.tables.length)}`]
}

// ============================================================================ Guests
function GuestsTab({ d, st, a, sides, canEdit, locked, busy, save, replan, onPick }: { d: EventPayload; st: EventState; a: Record<string, string>; sides: [string, string]; canEdit: boolean; locked: boolean; busy: boolean; save: (s: EventState, why: string) => void; replan: () => void; onPick: (t: string) => void }) {
  const [q, setQ] = useState(''); const [filter, setFilter] = useState<'all' | 'unseated' | 'needs' | 'declined'>('all')
  const [edit, setEdit] = useState<Guest | null>(null); const [csv, setCsv] = useState(false)
  const base = d.state
  const rows = base.guests.filter(g => (!q || `${g.name} ${g.meal} ${g.household}`.toLowerCase().includes(q.toLowerCase()))
    && (filter === 'all' || (filter === 'unseated' && g.rsvp === 'accepted' && !d.approved[g.id]) || (filter === 'needs' && (g.wheelchair || g.feelsCold)) || (filter === 'declined' && g.rsvp === 'declined')))
  const unseated = base.guests.filter(g => g.rsvp === 'accepted' && !d.approved[g.id]).length
  const commit = (guests: Guest[], why: string) => save({ ...clone(base), guests }, why)
  return (
    <div className="ws-wide">
      <div className="card glass">
        <div className="viewhead">
          <h2>Guests <span className="sub">{base.guests.filter(g => g.rsvp === 'accepted').length} confirmed · {base.guests.filter(g => g.rsvp === 'declined').length} declined</span></h2>
          {canEdit && <div className="row" style={{ marginLeft: 'auto', flex: 'none' }}>
            <button className="btn" onClick={() => setCsv(true)}>Import CSV</button>
            <button className="btn solid" onClick={() => setEdit({ id: `G${Date.now().toString(36)}`, name: '', household: `H${Date.now().toString(36)}`, side: 'bride', rsvp: 'accepted', age: 'adult', wheelchair: false, feelsCold: false, meal: 'Vegetarian' })}>+ Add guest</button>
          </div>}
        </div>
        {locked && <div className="banner">A change is waiting for approval. Approve or reject it on the Agent tab before editing guests.</div>}
        {unseated > 0 && !locked && <div className="banner">{unseated} confirmed guest{unseated > 1 ? 's don\'t' : ' doesn\'t'} have a seat yet. {canEdit ? <button className="btn solid" disabled={busy} onClick={replan}>Re-plan now</button> : 'A planner can re-plan.'}</div>}
        <div className="row" style={{ flexWrap: 'wrap', marginBottom: 10 }}>
          <input className="search" style={{ marginTop: 0, flex: '1 1 220px' }} placeholder="Search name, meal or household…" value={q} onChange={e => setQ(e.target.value)} />
          <div className="tabs">{(['all', 'unseated', 'needs', 'declined'] as const).map(f => <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>{f === 'needs' ? 'Access / cold' : f[0].toUpperCase() + f.slice(1)}</button>)}</div>
        </div>
        <div className="tablewrap">
          <table className="list grid">
            <thead><tr><th>Name</th><th>Group</th><th>Age</th><th>Meal</th><th>Needs</th><th>RSVP</th><th>Table</th></tr></thead>
            <tbody>{rows.slice(0, 400).map(g => (
              <tr key={g.id} className={canEdit ? 'click' : ''} onClick={() => canEdit && setEdit(clone(g))}>
                <td><span className="sidedot" style={{ background: g.side === 'bride' ? 'var(--bride)' : 'var(--groom)' }} />{g.name}{g.checkedIn ? <span className="pill pass" style={{ marginLeft: 6 }}>arrived</span> : null}</td>
                <td className="small">{sides[g.side === 'bride' ? 0 : 1]}</td><td className="small">{g.age}</td><td>{g.meal}</td>
                <td>{g.wheelchair && <span className="pill">♿</span>}{g.feelsCold && <span className="pill">🧣</span>}</td>
                <td><span className={`pill ${g.rsvp === 'accepted' ? 'pass' : ''}`}>{g.rsvp === 'accepted' ? 'Yes' : 'No'}</span></td>
                <td>{a[g.id] ? <a href="#" onClick={e => { e.preventDefault(); e.stopPropagation(); onPick(a[g.id]) }}>{a[g.id]}</a> : '—'}</td>
              </tr>))}</tbody>
          </table>
          {rows.length === 0 && <Empty title="No guests match">Try another search or filter.</Empty>}
        </div>
      </div>
      {edit && <GuestForm g={edit} sides={sides} households={[...new Set(base.guests.map(g => g.household))]} isNew={!base.guests.some(x => x.id === edit.id)}
        onClose={() => setEdit(null)}
        onDelete={() => { commit(base.guests.filter(x => x.id !== edit.id), `Removed ${edit.name}`); setEdit(null) }}
        onSave={g => { const exists = base.guests.some(x => x.id === g.id); commit(exists ? base.guests.map(x => (x.id === g.id ? g : x)) : [...base.guests, g], `${exists ? 'Edited' : 'Added'} ${g.name}`); setEdit(null) }} />}
      {csv && <CsvImport sides={sides} onClose={() => setCsv(false)} onImport={gs => { commit([...base.guests, ...gs], `Imported ${gs.length} guests`); setCsv(false) }} />}
    </div>
  )
}

function GuestForm({ g, sides, households, isNew, onClose, onSave, onDelete }: { g: Guest; sides: [string, string]; households: string[]; isNew: boolean; onClose: () => void; onSave: (g: Guest) => void; onDelete: () => void }) {
  const [x, setX] = useState<Guest>(g)
  const set = (p: Partial<Guest>) => setX(v => ({ ...v, ...p }))
  return (
    <div className="modal-bg" onClick={onClose}><div className="modal glass" onClick={e => e.stopPropagation()}>
      <h2 style={{ marginTop: 0 }}>{isNew ? 'Add guest' : 'Edit guest'}</h2>
      <div className="formgrid">
        <label>Name<input className="field" value={x.name} onChange={e => set({ name: e.target.value })} autoFocus /></label>
        <label>Household / party<input className="field" list="hh" value={x.household} onChange={e => set({ household: e.target.value })} /><datalist id="hh">{households.slice(0, 300).map(h => <option key={h} value={h} />)}</datalist></label>
        <label>Group<select className="field" value={x.side} onChange={e => set({ side: e.target.value as Guest['side'] })}><option value="bride">{sides[0]}</option><option value="groom">{sides[1]}</option></select></label>
        <label>Age<select className="field" value={x.age} onChange={e => set({ age: e.target.value as Guest['age'] })}><option value="adult">Adult</option><option value="senior">Senior</option><option value="child">Child</option></select></label>
        <label>Meal<select className="field" value={x.meal} onChange={e => set({ meal: e.target.value })}>{['Vegetarian', 'Non-veg', 'Jain', 'Vegan', 'Child meal', 'Halal', 'Gluten-free'].map(m => <option key={m}>{m}</option>)}</select></label>
        <label>RSVP<select className="field" value={x.rsvp} onChange={e => set({ rsvp: e.target.value as Guest['rsvp'] })}><option value="accepted">Coming</option><option value="declined">Not coming</option></select></label>
      </div>
      <label className="check"><input type="checkbox" checked={x.wheelchair} onChange={e => set({ wheelchair: e.target.checked })} /> Uses a wheelchair (accessible table only)</label>
      <label className="check"><input type="checkbox" checked={x.feelsCold} onChange={e => set({ feelsCold: e.target.checked })} /> Feels the cold (seat near heaters, away from the door)</label>
      <p className="small">People in the same household always sit together.</p>
      <div className="row" style={{ marginTop: 12 }}>
        {!isNew && <button className="btn" style={{ color: 'var(--fail)' }} onClick={onDelete}>Remove</button>}
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn solid" disabled={!x.name.trim()} onClick={() => onSave({ ...x, name: x.name.trim() })}>Save</button>
      </div>
    </div></div>
  )
}

function CsvImport({ sides, onClose, onImport }: { sides: [string, string]; onClose: () => void; onImport: (g: Guest[]) => void }) {
  const [text, setText] = useState('name,household,group,age,meal,wheelchair,feels_cold\nNeha Rao,Rao family,1,adult,Jain,no,no\nDinesh Rao,Rao family,1,senior,Vegetarian,yes,yes')
  const parsed = useMemo(() => {
    const lines = text.trim().split(/\r?\n/).filter(Boolean)
    if (lines.length < 2) return []
    const head = lines[0].toLowerCase().split(',').map(h => h.trim())
    const col = (r: string[], k: string) => (r[head.indexOf(k)] ?? '').trim()
    const yes = (v: string) => /^(y|yes|true|1)$/i.test(v)
    return lines.slice(1).map((l, i) => {
      const r = l.split(',')
      const name = col(r, 'name'); if (!name) return null
      const hh = col(r, 'household') || `HI${Date.now().toString(36)}${i}`
      return { id: `I${Date.now().toString(36)}${i}`, name, household: hh, side: col(r, 'group') === '2' ? 'groom' : 'bride', rsvp: 'accepted', age: (['adult', 'senior', 'child'].includes(col(r, 'age')) ? col(r, 'age') : 'adult'),
        meal: col(r, 'meal') || 'Vegetarian', wheelchair: yes(col(r, 'wheelchair')), feelsCold: yes(col(r, 'feels_cold')) } as Guest
    }).filter(Boolean) as Guest[]
  }, [text])
  return (
    <div className="modal-bg" onClick={onClose}><div className="modal glass" onClick={e => e.stopPropagation()}>
      <h2 style={{ marginTop: 0 }}>Import guests</h2>
      <p className="small">Paste CSV with a header row, or pick a file. Columns: name, household, group (1 = {sides[0]}, 2 = {sides[1]}), age, meal, wheelchair, feels_cold.</p>
      <input type="file" accept=".csv,text/csv" onChange={async e => { const f = e.target.files?.[0]; if (f) setText(await f.text()) }} />
      <textarea className="field mono" rows={8} value={text} onChange={e => setText(e.target.value)} />
      <p className="small">{parsed.length} guest{parsed.length === 1 ? '' : 's'} ready to import.</p>
      <div className="row"><button className="btn" onClick={onClose}>Cancel</button><button className="btn solid" disabled={!parsed.length} onClick={() => onImport(parsed)}>Import {parsed.length}</button></div>
    </div></div>
  )
}

// ============================================================================ Rules
function RulesTab({ d, canEdit, busy, save, replan, ask }: { d: EventPayload; canEdit: boolean; busy: boolean; save: (s: EventState) => void; replan: () => void; ask: (m: string) => void }) {
  const st = d.state
  const byId = new Map(st.guests.map(g => [g.id, g]))
  const byName = new Map(st.guests.map(g => [g.name, g]))
  const [A, setA] = useState(''); const [B, setB] = useState(''); const [type, setType] = useState<'conflict' | 'prefer'>('conflict'); const [nl, setNl] = useState('')
  const rels = st.relationships.map((r, i) => ({ ...r, i }))
  const conflicts = rels.filter(r => r.type === 'conflict'), prefs = rels.filter(r => r.type === 'prefer')
  const remove = (i: number) => save({ ...clone(st), relationships: st.relationships.filter((_, k) => k !== i) })
  const add = () => { const a = byName.get(A), b = byName.get(B); if (!a || !b || a.id === b.id) return; save({ ...clone(st), relationships: [...st.relationships, { a: a.id, b: b.id, type, weight: 9, note: 'Organizer rule' }] }); setA(''); setB('') }
  const Row = ({ r }: { r: Relationship & { i: number } }) => (
    <tr><td>{byId.get(r.a)?.name ?? r.a}</td><td className="small">{r.type === 'conflict' ? 'never with' : 'prefers'}</td><td>{byId.get(r.b)?.name ?? r.b}</td><td className="small">{r.note ?? ''}</td>
      <td className="r">{canEdit && <button className="linkbtn" onClick={() => remove(r.i)}>Remove</button>}</td></tr>)
  return (
    <div className="ws-wide">
      <div className="card glass">
        <h2>Seating rules <span className="sub">only owners and planners can see these</span></h2>
        {canEdit && <>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <input className="field" style={{ flex: '1 1 200px' }} list="gn" placeholder="Guest" value={A} onChange={e => setA(e.target.value)} />
            <select className="field" style={{ flex: '0 0 170px' }} value={type} onChange={e => setType(e.target.value as 'conflict' | 'prefer')}><option value="conflict">must never sit with</option><option value="prefer">should sit with</option></select>
            <input className="field" style={{ flex: '1 1 200px' }} list="gn" placeholder="Guest" value={B} onChange={e => setB(e.target.value)} />
            <button className="btn solid" style={{ flex: '0 0 auto' }} disabled={!byName.get(A) || !byName.get(B) || busy} onClick={add}>Add rule</button>
            <datalist id="gn">{st.guests.filter(g => g.rsvp === 'accepted').slice(0, 600).map(g => <option key={g.id} value={g.name} />)}</datalist>
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <input className="field" placeholder="Or say it: “keep Rajesh chacha and Amit apart”" value={nl} onChange={e => setNl(e.target.value)} />
            <button className="btn" style={{ flex: '0 0 auto' }} disabled={!nl.trim()} onClick={() => ask(nl)}>Ask the agent</button>
          </div>
          <div className="row" style={{ marginTop: 8 }}><button className="btn" disabled={busy} onClick={replan}>Re-plan with these rules</button></div>
        </>}
        <h3>Must never share a table ({conflicts.length})</h3>
        <table className="list"><tbody>{conflicts.map(r => <Row key={r.i} r={r} />)}</tbody></table>
        <h3>Prefer to sit together ({prefs.length})</h3>
        <table className="list"><tbody>{prefs.map(r => <Row key={r.i} r={r} />)}</tbody></table>
        <p className="small" style={{ marginTop: 10 }}>Always applied: households sit together, wheelchair users get accessible tables, tables are never over capacity{st.hall.winter !== false ? ', and anyone who feels the cold is kept near heaters and away from the door' : ''}.</p>
      </div>
    </div>
  )
}

// ============================================================================ Venue
function VenueTab({ d, busy, locked, save, replan }: { d: EventPayload; busy: boolean; locked: boolean; save: (s: EventState) => void; replan: () => void }) {
  const [st, setSt] = useState<EventState>(() => clone(d.state))
  useEffect(() => { setSt(clone(d.state)) }, [d.version, d.state.tables.length]) // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = JSON.stringify(st.tables) !== JSON.stringify(d.state.tables) || JSON.stringify(st.heaters) !== JSON.stringify(d.state.heaters) || st.hall.winter !== d.state.hall.winter
  const upd = (f: (s: EventState) => void) => setSt(s => { const n = clone(s); f(n); computeWarmth(n.hall, n.tables, n.heaters); return n })
  const seats = st.tables.filter(t => t.active).reduce((s, t) => s + t.capacity, 0), people = st.guests.filter(g => g.rsvp === 'accepted').length
  const addTable = () => upd(s => {
    const last = s.tables[s.tables.length - 1], cols = new Set(s.tables.map(t => t.x)).size || 5
    const i = s.tables.length, row = Math.floor(i / cols), col = i % cols, xs = [...new Set(s.tables.map(t => t.x))].sort((a, b) => a - b)
    const t: Table = { id: `T${i + 1}`, name: `Table ${i + 1}`, capacity: last?.capacity ?? 10, active: true, x: xs[col] ?? 5, y: 8.5 + row * 4.4, accessible: col === 0, stageDist: row, speakerNear: false, warmth: 0 }
    s.tables.push(t); s.hall.depth = Math.max(s.hall.depth, t.y + 7); s.hall.entrance.y = s.hall.depth
  })
  return (
    <div className="ws-wide">
      <div className="card glass">
        <div className="viewhead"><h2>Venue <span className="sub">{st.tables.length} tables · {seats} seats for {people} guests</span></h2>
          <div className="row" style={{ marginLeft: 'auto', flex: 'none' }}><button className="btn" disabled={locked} onClick={addTable}>+ Table</button><button className="btn solid" disabled={!dirty || busy || locked} onClick={() => save(st)}>Save venue</button><button className="btn" disabled={busy || dirty || locked} onClick={replan}>Re-plan</button></div></div>
        {locked && <div className="banner">A change is waiting for approval. Approve or reject it before editing the venue.</div>}
        {seats < people && <div className="banner" style={{ borderColor: 'var(--fail)' }}>Not enough seats: {people} guests, {seats} seats. Add or reopen tables.</div>}
        <label className="check"><input type="checkbox" checked={st.hall.winter !== false} onChange={e => upd(s => { s.hall.winter = e.target.checked })} /> Winter / open-air venue (heaters and door draughts matter)</label>
        <div className="tablewrap"><table className="list grid">
          <thead><tr><th>Table</th><th>Seats</th><th>Accessible</th><th>In use</th>{st.hall.winter !== false && <th>Warmth</th>}<th>Row from stage</th></tr></thead>
          <tbody>{st.tables.map((t, i) => (
            <tr key={t.id}><td><b>{t.id}</b></td>
              <td><input className="field num" type="number" min={2} max={20} value={t.capacity} onChange={e => upd(s => { s.tables[i].capacity = Math.max(2, Math.min(20, +e.target.value || 2)) })} /></td>
              <td><input type="checkbox" checked={t.accessible} onChange={e => upd(s => { s.tables[i].accessible = e.target.checked })} /></td>
              <td><input type="checkbox" checked={t.active} onChange={e => upd(s => { s.tables[i].active = e.target.checked })} /></td>
              {st.hall.winter !== false && <td><span className="warmbar"><i style={{ width: `${t.warmth * 100}%`, background: t.warmth > 0.5 ? 'var(--heat)' : 'var(--frost)' }} /></span> {Math.round(t.warmth * 100)}%</td>}
              <td className="small">{t.stageDist + 1}</td></tr>))}</tbody>
        </table></div>
        {st.hall.winter !== false && <>
          <h3>Heaters ({st.heaters.filter(h => h.on).length}/{st.heaters.length} on)</h3>
          <div className="heaters">{st.heaters.map((h, i) => <button key={h.id} className={`heater ${h.on ? 'on' : ''}`} onClick={() => upd(s => { s.heaters[i].on = !s.heaters[i].on })}>♨ {h.id}<span className="small">{h.kind}</span></button>)}</div>
          <p className="small">Turning heaters on or off updates every table's warmth straight away. Save, then re-plan to move people who feel the cold.</p>
        </>}
      </div>
    </div>
  )
}

// ============================================================================ Check-in
function CheckinTab({ d, busy, onCheck }: { d: EventPayload; busy: boolean; onCheck: (gid: string, on: boolean) => void }) {
  const [q, setQ] = useState(''); const [showAll, setShowAll] = useState(false)
  const guests = d.state.guests.filter(g => g.rsvp === 'accepted')
  const arrived = guests.filter(g => g.checkedIn)
  const hits = q.trim().length >= 2 ? guests.filter(g => g.name.toLowerCase().includes(q.toLowerCase())) : showAll ? guests.filter(g => !g.checkedIn) : []
  const tables = new Map(d.state.tables.map(t => [t.id, t]))
  return (
    <div className="ws-wide">
      <div className="stats" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
        <div className="stat glass"><b>{arrived.length}</b><span>Arrived</span></div>
        <div className="stat glass"><b>{guests.length - arrived.length}</b><span>Still to come</span></div>
        <div className="stat glass"><b>{guests.length ? Math.round((arrived.length / guests.length) * 100) : 0}%</b><span>Of confirmed guests</span></div>
      </div>
      <div className="card glass">
        <h2>Check-in</h2>
        <input className="search big" autoFocus placeholder="Type a guest's name…" value={q} onChange={e => setQ(e.target.value)} />
        <label className="check"><input type="checkbox" checked={showAll} onChange={e => setShowAll(e.target.checked)} /> Show everyone who hasn't arrived</label>
        <div className="checklist">
          {hits.slice(0, 60).map(g => {
            const tid = d.approved[g.id], t = tid ? tables.get(tid) : null
            return (
              <div key={g.id} className={`checkrow ${g.checkedIn ? 'done' : ''}`}>
                <div><b>{g.name}</b><div className="small">{t ? `${t.name}${t.accessible ? ' · ♿ accessible' : ''}` : 'No seat yet'} · {g.meal}{g.wheelchair ? ' · needs wheelchair access' : ''}</div></div>
                <div className="tableBadge">{tid ?? '—'}</div>
                {g.checkedIn ? <button className="btn" disabled={busy} onClick={() => onCheck(g.id, false)}>Undo</button> : <button className="btn ok" disabled={busy} onClick={() => onCheck(g.id, true)}>Check in</button>}
              </div>)
          })}
          {q.trim().length >= 2 && hits.length === 0 && <Empty title="No confirmed guest by that name">Walk-in? Tell the agent “1 extra guest arrived” to seat them.</Empty>}
        </div>
      </div>
      {arrived.length > 0 && <div className="card glass"><h2>Recent arrivals</h2><table className="list"><tbody>
        {arrived.sort((x, y) => (y.checkedIn ?? 0) - (x.checkedIn ?? 0)).slice(0, 12).map(g => <tr key={g.id}><td>{g.name}</td><td className="r mono">{d.approved[g.id] ?? '—'}</td><td className="r small">{fmtTime(g.checkedIn!)}</td></tr>)}
      </tbody></table></div>}
    </div>
  )
}

// ============================================================================ Catering
function CateringTab({ st, a, name }: { st: EventState; a: Record<string, string>; name: string }) {
  const guests = st.guests.filter(g => g.rsvp === 'accepted' && a[g.id])
  const totals: Record<string, number> = {}
  guests.forEach(g => (totals[g.meal] = (totals[g.meal] ?? 0) + 1))
  const tables = st.tables.filter(t => t.active).map(t => {
    const gs = guests.filter(g => a[g.id] === t.id), m: Record<string, number> = {}
    gs.forEach(g => (m[g.meal] = (m[g.meal] ?? 0) + 1))
    return { t, gs, m }
  }).filter(x => x.gs.length)
  return (
    <div className="ws-wide printable">
      <div className="card glass">
        <div className="viewhead"><h2>Catering · {name}</h2><button className="btn" style={{ marginLeft: 'auto', flex: 'none' }} onClick={() => window.print()}>Print</button></div>
        <div className="mealtotals">{Object.entries(totals).sort((x, y) => y[1] - x[1]).map(([k, v]) => <div key={k} className="stat glass"><b>{v}</b><span>{k}</span></div>)}</div>
        <p className="small">From the approved plan. Pending changes appear here once a planner approves them.</p>
      </div>
      <div className="evgrid">{tables.map(({ t, gs, m }) => (
        <div key={t.id} className="card glass">
          <h2>{t.name} <span className="sub">{gs.length} plates</span></h2>
          {Object.entries(m).map(([k, v]) => <div key={k} className="mealrow"><span>{k}</span><b className="mono">{v}</b></div>)}
          {gs.some(g => g.age === 'child') && <div className="small" style={{ marginTop: 6 }}>Includes children: bring high chairs if needed.</div>}
        </div>))}
      </div>
    </div>
  )
}

// ============================================================================ Team
function TeamTab({ d, me, busy, add, remove }: { d: EventPayload; me: string; busy: boolean; add: (email: string, role: Role, name: string) => void; remove: (email: string) => void }) {
  const [email, setEmail] = useState(''); const [name, setName] = useState(''); const [role, setRole] = useState<Role>('coordinator')
  const manage = d.perms.includes('team')
  return (
    <div className="ws-wide">
      <div className="card glass">
        <h2>Team <span className="sub">{d.members.length} people</span></h2>
        <table className="list"><tbody>{d.members.map((m: Member) => (
          <tr key={m.email}><td><span className="avatar sm">{(m.name || m.email)[0].toUpperCase()}</span>{m.name || m.email.split('@')[0]}{m.email === me ? ' (you)' : ''}<div className="small">{m.email}</div></td>
            <td>{manage ? <select className="field" style={{ margin: 0 }} value={m.role} disabled={busy} onChange={e => add(m.email, e.target.value as Role, m.name)}>{Object.keys(ROLE_INFO).map(r => <option key={r} value={r}>{ROLE_INFO[r].label}</option>)}</select> : <span className="pill">{ROLE_INFO[m.role].label}</span>}</td>
            <td className="r">{manage && <button className="linkbtn" disabled={busy} onClick={() => remove(m.email)}>Remove</button>}</td></tr>))}</tbody></table>
        {manage && <>
          <h3>Add someone</h3>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <input className="field" style={{ flex: '1 1 160px' }} placeholder="Name" value={name} onChange={e => setName(e.target.value)} />
            <input className="field" style={{ flex: '1 1 220px' }} type="email" placeholder="Email they sign in with" value={email} onChange={e => setEmail(e.target.value)} />
            <select className="field" style={{ flex: '0 0 160px' }} value={role} onChange={e => setRole(e.target.value as Role)}>{Object.keys(ROLE_INFO).map(r => <option key={r} value={r}>{ROLE_INFO[r].label}</option>)}</select>
            <button className="btn solid" style={{ flex: '0 0 auto' }} disabled={!email.includes('@') || busy} onClick={() => { add(email, role, name); setEmail(''); setName('') }}>Add</button>
          </div>
          <p className="small">They'll see this event as soon as they sign in with that email.</p>
        </>}
      </div>
      <div className="card glass">
        <h2>What each role can do</h2>
        <table className="list grid"><thead><tr><th>Role</th><th>Agent</th><th>Approve</th><th>Edit guests</th><th>Check-in</th><th>Catering</th><th>Private rules</th><th>Team</th></tr></thead>
          <tbody>{Object.entries(ROLE_INFO).map(([r, info]) => {
            const P: Record<string, string[]> = { agent: ['owner', 'planner', 'coordinator'], approve: ['owner', 'planner'], edit: ['owner', 'planner'], checkin: ['owner', 'planner', 'coordinator'], catering: ['owner', 'planner', 'catering'], priv: ['owner', 'planner'], team: ['owner'] }
            return <tr key={r}><td><b>{info.label}</b><div className="small">{info.desc}</div></td>{['agent', 'approve', 'edit', 'checkin', 'catering', 'priv', 'team'].map(p => <td key={p}>{P[p].includes(r) ? '✓' : ''}</td>)}</tr>
          })}</tbody></table>
      </div>
    </div>
  )
}

// ============================================================================ Activity
function ActivityTab({ be, id, d, health }: { be: Backend; id: string; d: EventPayload; health: Health | null }) {
  const [items, setItems] = useState<ActivityItem[] | null>(null); const [f, setF] = useState<'all' | 'event' | 'workflow'>('all')
  useEffect(() => { be.activity(id).then(setItems).catch(() => setItems([])) }, [be, id, d.version, d.proposal?.status])
  const shown = (items ?? []).filter(i => f === 'all' || i.kind === f)
  return (
    <div className="ws-two">
      <div className="col">
        <div className="card glass">
          <div className="viewhead"><h2>Activity</h2>
            <div className="tabs" style={{ marginLeft: 'auto' }}>{(['all', 'event', 'workflow'] as const).map(x => <button key={x} className={f === x ? 'on' : ''} onClick={() => setF(x)}>{x === 'all' ? 'All' : x === 'event' ? 'Domain events' : 'Workflow'}</button>)}</div></div>
          {items === null ? <p className="small">Loading…</p> : <div className="timeline">{shown.map((i, k) => (
            <div key={k} className={`tl ${i.kind}`}>
              <span className="tldot" />
              <div><b>{i.kind === 'event' ? i.title.replace(/_/g, ' ').toLowerCase().replace(/^\w/, c => c.toUpperCase()) : i.title}</b>
                <div className="small">{fmtTime(i.at)} · {i.actor || 'system'}{i.kind === 'event' ? (i.detail.eventbridge ? ' · sent to EventBridge' : '') : ''}{i.detail.executionArn ? ' · Step Functions' : ''}</div>
                {(i.detail.label || i.detail.name || i.detail.reason) && <div className="small">{i.detail.label ?? i.detail.name ?? i.detail.reason}</div>}
              </div>
            </div>))}{shown.length === 0 && <Empty title="Nothing yet" />}</div>}
        </div>
      </div>
      <div className="col side">
        <div className="card glass">
          <h2>How changes flow</h2>
          <div className="flow">
            <span>Agent or editor</span><i>→</i><span>{health?.bus === 'eventbridge' ? 'EventBridge' : 'Event log'}</span><i>→</i><span>{d.workflow === 'stepfunctions' ? 'Step Functions' : 'Workflow'}: validate</span><i>→</i><span>Human approval</span><i>→</i><span>Commit + new version</span>
          </div>
          <p className="small">{d.workflow === 'stepfunctions' ? 'Each proposal runs as an AWS Step Functions execution that pauses at the approval step until a planner decides.' : d.workflow === 'browser' ? 'Running in this browser: the same steps, without AWS.' : 'Running on the server without Step Functions configured.'}</p>
        </div>
        <div className="card glass">
          <h2>Plan versions</h2>
          <table className="list"><tbody>{d.plans.map(p => <tr key={p.version}><td><b>v{p.version}</b> {p.label}<div className="small">{p.by} · {fmtTime(p.at)}</div></td></tr>)}</tbody></table>
        </div>
      </div>
    </div>
  )
}
