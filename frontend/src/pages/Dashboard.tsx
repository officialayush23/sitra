import { useEffect, useState } from 'react'
import type { Backend } from '../lib/backend'
import type { EventMeta, Role, User } from '../lib/types'
import { EVENT_TYPES, ROLE_INFO, eventType } from '../lib/eventTypes'
import { generateEvent } from '../lib/venue'
import { demoSid, isDemoUser } from '../lib/auth'

const LOCAL_TEAM: { email: string; role: Role; name: string }[] = [
  { email: 'priya@sitra.demo', role: 'planner', name: 'Priya Shah' },
  { email: 'ravi@sitra.demo', role: 'coordinator', name: 'Ravi Kumar' },
  { email: 'chef@sitra.demo', role: 'catering', name: 'Chef Anand' },
]
/** Demo sandboxes get teammates from the same sandbox so role switching works; local mode uses the sample personas. */
function sampleTeam(user: User) {
  if (!isDemoUser(user)) return LOCAL_TEAM
  const sid = demoSid(user)
  return [{ email: `planner-${sid}@demo.sitra`, role: 'planner' as Role, name: 'Demo Planner' }, { email: `coordinator-${sid}@demo.sitra`, role: 'coordinator' as Role, name: 'Demo Coordinator' },
    { email: `catering-${sid}@demo.sitra`, role: 'catering' as Role, name: 'Demo Catering' }, { email: `viewer-${sid}@demo.sitra`, role: 'viewer' as Role, name: 'Demo Viewer' }]
}
async function loadSample(be: Backend, user: User) {
  const st = generateEvent(120, 42, 'wedding')
  const r = await be.createEvent({ name: 'Mehta – Patil Wedding', type: 'wedding', date: '2026-12-27', venue: 'Shaadi lawns', city: 'Pune', state: st })
  for (const m of sampleTeam(user)) if (m.email !== user.email) await be.addMember(r.id, m.email, m.role, m.name).catch(() => null)
  return r.id
}

export default function Dashboard({ be, user, open }: { be: Backend; user: User; open: (id: string) => void }) {
  const [events, setEvents] = useState<EventMeta[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [wizard, setWizard] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const load = () => be.me().then(async r => {
    // a brand-new demo owner lands straight in the sample wedding
    if (r.events.length === 0 && isDemoUser(user) && user.email.startsWith('owner-')) { setPreparing(true); open(await loadSample(be, user)); return }
    setEvents(r.events)
  }).catch(e => setErr(e.message))
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const upcoming = (events ?? []).slice().sort((a, b) => (a.date || '9').localeCompare(b.date || '9'))
  return (
    <main className="page">
      <section className="hero glass">
        <div>
          <h1>Namaste, {user.name.split(' ')[0]}</h1>
          <p className="small" style={{ fontSize: 14 }}>Your events, and your role in each. Changes on the day go through the agent and wait for approval.</p>
        </div>
        <button className="btn solid" style={{ flex: 'none' }} onClick={() => setWizard(true)}>+ New event</button>
      </section>
      {err && <div className="formerr">{err}</div>}
      {preparing ? <p className="small">Setting up your demo: seating 120 guests…</p> : events === null ? <p className="small">Loading your events…</p> : events.length === 0 ? (
        <section className="card glass empty-state">
          <h2>No events yet</h2>
          <p className="small">Create one, or start with a sample winter wedding (120 guests, a team, feuding relatives and heaters) to see everything working.</p>
          <div className="row" style={{ maxWidth: 420 }}>
            <button className="btn solid" onClick={() => setWizard(true)}>Create an event</button>
            <button className="btn" onClick={async () => open(await loadSample(be, user))}>Load the sample wedding</button>
          </div>
        </section>
      ) : (
        <section className="evgrid">
          {upcoming.map(e => {
            const t = eventType(e.type)
            return (
              <button key={e.id} className="evcard glass" onClick={() => open(e.id)}>
                <span className="evicon">{t.icon}</span>
                <b>{e.name}</b>
                <span className="small">{t.name}{e.date ? ` · ${new Date(e.date).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}</span>
                <span className="small">{[e.venue, e.city].filter(Boolean).join(', ') || '—'}</span>
                <span className={`pill ${e.role === 'owner' ? 'pass' : ''}`} style={{ marginTop: 8, alignSelf: 'flex-start' }}>{ROLE_INFO[e.role ?? 'viewer']?.label}</span>
              </button>
            )
          })}
        </section>
      )}
      {wizard && <NewEvent be={be} user={user} onClose={() => setWizard(false)} onCreated={id => { setWizard(false); open(id) }} />}
    </main>
  )
}

function NewEvent({ be, user, onClose, onCreated }: { be: Backend; user: User; onClose: () => void; onCreated: (id: string) => void }) {
  const [type, setType] = useState('wedding')
  const t = eventType(type)
  const [name, setName] = useState(''); const [date, setDate] = useState(''); const [venue, setVenue] = useState(''); const [city, setCity] = useState('Pune')
  const [guests, setGuests] = useState(120); const [capacity, setCapacity] = useState(t.capacity); const [winter, setWinter] = useState(t.winter)
  const [sample, setSample] = useState(true); const [team, setTeam] = useState(user.auth !== 'cognito')
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null)
  useEffect(() => { setCapacity(eventType(type).capacity); setWinter(eventType(type).winter) }, [type])

  const create = async () => {
    setBusy(true); setErr(null)
    try {
      const st = sample ? generateEvent(guests, Math.floor(Math.random() * 1000), type, { capacity, winter })
        : { ...generateEvent(0, 1, type, { capacity, winter }), guests: [], relationships: [] }
      if (!sample) { const n = Math.max(1, Math.ceil((guests * 1.12) / capacity)); Object.assign(st, (await import('../lib/venue')).buildHall(n, { capacity, winter })) }
      const r = await be.createEvent({ name: name || `${t.name} on ${date || 'TBD'}`, type, date, venue, city, state: st })
      if (team) for (const m of sampleTeam(user)) if (m.email !== user.email) await be.addMember(r.id, m.email, m.role, m.name).catch(() => null)
      onCreated(r.id)
    } catch (e) { setErr((e as Error).message); setBusy(false) }
  }
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal glass" onClick={e => e.stopPropagation()} role="dialog" aria-label="New event">
        <h2 style={{ marginTop: 0 }}>New event</h2>
        <div className="typegrid">
          {EVENT_TYPES.map(x => (
            <button key={x.id} className={`typecard ${type === x.id ? 'on' : ''}`} onClick={() => setType(x.id)}>
              <span style={{ fontSize: 22 }}>{x.icon}</span><b>{x.name}</b><span className="small">{x.blurb}</span>
            </button>
          ))}
        </div>
        <div className="formgrid">
          <label>Name<input className="field" value={name} placeholder={t.id === 'wedding' ? 'Mehta – Patil Wedding' : 'Event name'} onChange={e => setName(e.target.value)} /></label>
          <label>Date<input className="field" type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
          <label>Venue<input className="field" value={venue} placeholder="Hall or lawn" onChange={e => setVenue(e.target.value)} /></label>
          <label>City<input className="field" value={city} onChange={e => setCity(e.target.value)} /></label>
          <label>Expected guests<input className="field" type="number" min={10} max={600} value={guests} onChange={e => setGuests(Math.max(10, Math.min(600, +e.target.value || 0)))} /></label>
          <label>Seats per table<input className="field" type="number" min={4} max={14} value={capacity} onChange={e => setCapacity(Math.max(4, Math.min(14, +e.target.value || 0)))} /></label>
        </div>
        <label className="check"><input type="checkbox" checked={winter} onChange={e => setWinter(e.target.checked)} /> Winter / open-air venue (plan heaters and keep cold-sensitive guests away from the door)</label>
        <label className="check"><input type="checkbox" checked={sample} onChange={e => setSample(e.target.checked)} /> Fill with sample guests so I can try it (otherwise add or import guests later)</label>
        {(isDemoUser(user) || !user.email.includes('@') || user.auth !== 'cognito') && <label className="check"><input type="checkbox" checked={team} onChange={e => setTeam(e.target.checked)} /> Add the sample team (a planner, a coordinator and catering) so roles can be tried</label>}
        {err && <div className="formerr">{err}</div>}
        <div className="row" style={{ marginTop: 14 }}>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn solid" disabled={busy} onClick={create}>{busy ? 'Creating and seating…' : 'Create event'}</button>
        </div>
      </div>
    </div>
  )
}
