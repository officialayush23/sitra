import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { generateEvent } from './lib/venue'
import { solveRemoteOrLocal, validate } from './lib/solver'
import type { Assignments, EventState, Guest } from './lib/types'
import { api, type Health } from './lib/api'
import { runLocalAgent, type AgentProposal, type AgentReply, type TraceStep } from './lib/agent'
import { useSpeechInput, useSpeechOutput } from './lib/speech'
import { seatsFor } from './lib/seats'
import Floor2D from './components/Floor2D'
import AgentGraph from './components/AgentGraph'

const Hall3D = lazy(() => import('./components/Hall3D'))
const now = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })

interface Msg { role: 'user' | 'agent'; text: string; engine?: string; intent?: string; proposal?: boolean }
interface LogItem { t: string; kind: 'pass' | 'fail' | 'review' | 'info'; msg: string }
type MobileTab = 'agent' | 'hall' | 'tables' | 'plan'

export default function App() {
  const [dark, setDark] = useState(() => { try { return localStorage.getItem('sitra-theme') === 'dark' } catch { return false } })
  const [size, setSize] = useState(120)
  const [st, setSt] = useState<EventState | null>(null)
  const [approved, setApproved] = useState<Assignments>({})
  const [version, setVersion] = useState(0)
  const [proposal, setProposal] = useState<AgentProposal | null>(null)
  const [snapshot, setSnapshot] = useState<EventState | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [view, setView] = useState<'2d' | '3d' | 'tables'>('2d')
  const [tab, setTab] = useState<MobileTab>('agent')
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [log, setLog] = useState<LogItem[]>([])
  const [busy, setBusy] = useState(false)
  const [input, setInput] = useState('')
  const [query, setQuery] = useState('')
  const [health, setHealth] = useState<Health | null>(null)
  const [trace, setTrace] = useState<TraceStep[]>([])
  const [lit, setLit] = useState(0)
  const [engine, setEngine] = useState('')
  const msgsEnd = useRef<HTMLDivElement>(null)
  const tts = useSpeechOutput()

  useEffect(() => { document.documentElement.classList.toggle('dark', dark); document.body.classList.toggle('dark', dark); try { localStorage.setItem('sitra-theme', dark ? 'dark' : 'light') } catch { /* private mode */ } }, [dark])
  useEffect(() => { api<Health>('/api/v1/health', undefined, 25000).then(setHealth) }, [])
  useEffect(() => { msgsEnd.current?.scrollIntoView({ block: 'end' }) }, [msgs, busy])
  // light the graph nodes one after another so the path is visible
  useEffect(() => { if (lit < trace.length) { const t = setTimeout(() => setLit(l => l + 1), 260); return () => clearTimeout(t) } }, [lit, trace])

  const audit = (kind: LogItem['kind'], msg: string) => setLog(l => [{ t: now(), kind, msg }, ...l].slice(0, 80))
  const say = useCallback((text: string, extra: Partial<Msg> = {}) => { setMsgs(m => [...m, { role: 'agent', text, ...extra }]); tts.speak(text) }, [tts])

  const generate = useCallback(async (n = size) => {
    const e = generateEvent(n, 42)
    setSt(e); setProposal(null); setSnapshot(null); setSelected(null); setLog([]); setTrace([]); setLit(0); setBusy(true)
    setMsgs([{ role: 'agent', text: `Planning seating for ${n} guests at the Mehta – Patil wedding…` }])
    const r = await solveRemoteOrLocal(e)
    setApproved(r.assignments); setVersion(1); setBusy(false)
    const cold = e.guests.filter(g => g.feelsCold).length
    say(`Plan v1 is ready: ${n} guests on ${e.tables.length} tables, ${r.validation.hardViolations} hard-rule violations (${r.ms} ms on ${r.engine === 'fastapi' ? 'the server' : 'this device'}). ${cold} guests feel the cold, so they're near heaters and away from the door. Tell me what changes, by typing or with the mic.`)
    audit('pass', `Plan v1: ${n} guests, ${r.validation.hardViolations} violations, ${r.ms} ms (${r.engine}).`)
  }, [size, say])

  useEffect(() => { generate(120) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const approve = useCallback((viaAgent = false) => {
    if (!proposal) { if (viaAgent) say('There is nothing waiting for approval.'); return }
    setApproved(proposal.r.assignments); setVersion(v => v + 1)
    api('/api/v1/records', { kind: 'PLAN', payload: { version: version + 1, label: proposal.label, moved: proposal.d.moved.length, assignments: proposal.r.assignments } })
    audit('pass', `v${version + 1} approved: ${proposal.label} (${proposal.d.moved.length} moved).`)
    if (!viaAgent) say(`Approved. Plan v${version + 1} is live.`)
    setProposal(null); setSnapshot(null)
  }, [proposal, version, say])

  const reject = useCallback((viaAgent = false) => {
    if (!proposal || !snapshot) { if (viaAgent) say('There is nothing waiting for approval.'); return }
    setSt(snapshot); setSnapshot(null)
    audit('fail', `Rejected: ${proposal.label}. v${version} stays.`)
    if (!viaAgent) say(`Rejected. Plan v${version} stays in force.`)
    setProposal(null)
  }, [proposal, snapshot, version, say])

  const send = useCallback(async (raw: string): Promise<void> => {
    const text = raw.trim()
    if (!text || !st || busy) return
    if (proposal && /^why\b.*\b(move|moved|moving|change|changed)\b/i.test(text)) { setInput(''); sendSuggestion('Why did they move?', text); return }
    setInput('')
    setMsgs(m => [...m, { role: 'user', text }])
    setBusy(true)
    const history = msgs.slice(-8).map(m => ({ role: m.role, text: m.text }))
    let r = await api<AgentReply>('/api/v1/agent/chat', { message: text, event: st, approved, history }, 60000)
    if (!r) r = runLocalAgent(text, st, approved)
    setBusy(false)
    setTrace(r.trace); setLit(0); setEngine(r.engine)
    if (r.action === 'approve') { if (proposal) { approve(true); say(r.reply, { engine: r.engine, intent: r.intent }) } else say('There is nothing waiting for approval.'); return }
    if (r.action === 'reject') { if (proposal) { reject(true); say(r.reply, { engine: r.engine, intent: r.intent }) } else say('There is nothing waiting for approval.'); return }
    if (r.proposal && r.event) {
      if (proposal) { say(`First approve or reject the pending change (${proposal.label}), then tell me again.`); return }
      setSnapshot(st); setSt(r.event); setProposal(r.proposal)
      audit('review', `${r.proposal.label}: ${r.proposal.d.moved.length} moved, ${r.proposal.d.added.length} new. Awaiting approval.`)
      say(r.reply, { engine: r.engine, intent: r.intent, proposal: true })
      return
    }
    say(r.reply, { engine: r.engine, intent: r.intent })
  }, [st, busy, msgs, approved, proposal, approve, reject, say])

  const stt = useSpeechInput(useCallback((t: string) => send(t), [send]))

  // ----- derived -----
  const shown = proposal ? proposal.r.assignments : approved
  const V = useMemo(() => (st ? validate(st, shown) : null), [st, shown])
  const movedTables = useMemo(() => new Set(proposal ? [...proposal.d.moved.map(m => m[2]), ...proposal.d.added.map(a => a[1])] : []), [proposal])
  const movedGuests = useMemo(() => new Set(proposal ? [...proposal.d.moved.map(m => m[0]), ...proposal.d.added.map(a => a[0])] : []), [proposal])
  const planKey = `${version}-${proposal ? 'p' : 'a'}-${st?.guests.length}`
  const coldComfort = useMemo(() => {
    if (!st) return 0
    const tw = new Map(st.tables.map(t => [t.id, t.warmth]))
    const cold = st.guests.filter(g => g.rsvp === 'accepted' && g.feelsCold && shown[g.id])
    return cold.length ? Math.round((cold.filter(g => (tw.get(shown[g.id]) ?? 0) >= 0.5).length / cold.length) * 100) : 100
  }, [st, shown])
  const suggestions = useMemo(() => {
    if (!st) return []
    const bySur: Record<string, Set<string>> = {}
    st.guests.forEach(g => { if (g.rsvp !== 'accepted' || /Mehta|Patil|Rao/.test(g.name)) return; const s = g.name.replace(' (child)', '').split(' ').slice(-1)[0]; (bySur[s] ??= new Set()).add(g.household) })
    const fam = Object.entries(bySur).find(([, h]) => h.size === 1)?.[0]
    const base = proposal ? ['Approve', 'Reject', 'Why did they move?'] : []
    return [...base, 'The heater near table 4 tripped', fam ? `The ${fam} family cancelled` : 'Close table 5', 'Close table 3', '5 extra guests just arrived',
      'Keep Uncle Rajesh Patil and Mr. Anil Mehta apart', 'Where is Dadi Savitri Mehta?', 'Which tables are cold?', 'How many Jain meals?']
      .filter((s, i, a) => a.indexOf(s) === i)
  }, [st, proposal])

  if (!st) return null
  const byId = new Map(st.guests.map(g => [g.id, g]))
  const selTable = st.tables.find(t => t.id === selected)
  const selGuests = selTable ? st.guests.filter(g => g.rsvp === 'accepted' && shown[g.id] === selTable.id) : []
  const meals: Record<string, number> = {}
  st.guests.forEach(g => { if (g.rsvp === 'accepted' && shown[g.id]) meals[g.meal] = (meals[g.meal] ?? 0) + 1 })
  const hits = query.trim().length >= 2 ? st.guests.filter(g => g.name.toLowerCase().includes(query.toLowerCase())).slice(0, 6) : []
  const backendLabel = health ? `LangGraph · ${health.runtime === 'aws-lambda' ? 'AWS Lambda' : 'FastAPI'}` : 'On-device agent'
  const pick = (id: string) => { setSelected(id); if (window.innerWidth <= 900) setTab('plan') }
  function sendSuggestion(s: string, typed?: string): void | Promise<void> {
    if (s === 'Approve') return send('approve')
    if (s === 'Reject') return send('reject')
    if (s === 'Why did they move?' && proposal) {
      const lines = proposal.d.moved.slice(0, 6).map(([g, a, b]) => `${byId.get(g)?.name}: ${a} → ${b}, ${proposal.reasons[g] ?? ''}`)
      setMsgs(m => [...m, { role: 'user', text: typed ?? s }]); say(lines.length ? lines.join('\n') : 'No one moved; the change only used free seats.'); return
    }
    send(s)
  }

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner glass">
          <div className="logo">S</div>
          <div className="title"><h1>SITRA</h1><p>Winter wedding seating agent</p></div>
          <div className="chips">
            <span className="chip hideSm">Mehta – Patil · Pune · 14 °C</span>
            <span className="chip hideSm"><span className="dot" style={{ background: health ? 'var(--pass)' : 'var(--nc)' }} />{backendLabel}</span>
            <select className="sizeSel" value={size} onChange={e => setSize(+e.target.value)} aria-label="Guest count">
              <option value={120}>120 guests</option><option value={250}>250 guests</option><option value={400}>400 guests</option>
            </select>
            <button className="genBtn" disabled={busy} onClick={() => generate(size)}>New plan</button>
            <button className="iconbtn" aria-label="Toggle dark mode" onClick={() => setDark(d => !d)}>{dark ? '☀' : '☾'}</button>
          </div>
        </div>
      </header>

      <main className="layout">
        {/* ---------------- AGENT (first) ---------------- */}
        <section className={`col ${tab === 'agent' ? 'show' : ''}`}>
          <div className="card glass agentPanel">
            <div className="agent-head">
              <div className={`agent-avatar ${tts.speaking || stt.listening ? 'talking' : ''}`}>✦</div>
              <div style={{ flex: 1, minWidth: 0 }}><b>Seating agent</b><span>{backendLabel}{engine ? ` · ${engine.replace('langgraph + ', '')}` : ''}</span></div>
              {tts.supported && <button className={`iconbtn ${tts.enabled ? 'on' : ''}`} title={tts.enabled ? 'Voice replies on' : 'Voice replies off'} aria-label="Toggle voice replies" onClick={() => tts.setEnabled(v => !v)}>{tts.enabled ? '🔊' : '🔈'}</button>}
            </div>
            <div className="msgs" aria-live="polite">
              {msgs.map((m, i) => (
                <div key={i} className={`msg ${m.role}`}>
                  {m.text}
                  {m.role === 'agent' && m.proposal && proposal && i === msgs.length - 1 && (
                    <div className="row" style={{ marginTop: 10 }}>
                      <button className="btn ok" onClick={() => approve()}>Approve</button>
                      <button className="btn" onClick={() => reject()}>Reject</button>
                    </div>
                  )}
                  {m.role === 'agent' && m.intent && <div className="meta"><span className="pill">{m.intent.replace('_', ' ')}</span></div>}
                </div>
              ))}
              {busy && <div className="typing"><i /><i /><i /></div>}
              <div ref={msgsEnd} />
            </div>
            {stt.listening && <div className="listening">● Listening… {stt.interim}</div>}
            {stt.error && <div className="listening">{stt.error}</div>}
            <div className="suggest">{suggestions.map(s => <button key={s} disabled={busy} onClick={() => sendSuggestion(s)}>{s}</button>)}</div>
            <form className="composer" onSubmit={e => { e.preventDefault(); send(input) }}>
              <textarea rows={1} value={input} placeholder="Tell the agent what changed…" onChange={e => setInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input) } }} />
              {stt.supported && <button type="button" className={`round mic ${stt.listening ? 'live' : ''}`} aria-label={stt.listening ? 'Stop listening' : 'Speak'} onClick={() => (stt.listening ? stt.stop() : stt.start())}>🎙</button>}
              <button type="submit" className="round send" aria-label="Send" disabled={busy || !input.trim()}>↑</button>
            </form>
          </div>
        </section>

        {/* ---------------- HALL ---------------- */}
        <section className={`col ${tab === 'hall' || tab === 'tables' ? 'show' : ''}`}>
          <div className="stats">
            <div className="stat glass"><b>{st.guests.filter(g => g.rsvp === 'accepted').length}</b><span>Confirmed guests</span></div>
            <div className="stat glass"><b>{st.tables.filter(t => t.active).length}</b><span>Active tables</span></div>
            <div className="stat glass"><b style={{ color: V?.hardViolations ? 'var(--fail)' : 'var(--pass)' }}>{V?.hardViolations ?? 0}</b><span>Rule violations</span></div>
            <div className="stat glass"><b style={{ color: coldComfort >= 80 ? 'var(--pass)' : 'var(--review)' }}>{coldComfort}%</b><span>Cold-sensitive kept warm</span></div>
            <div className="stat glass"><b>{st.heaters.filter(h => h.on).length}/{st.heaters.length}</b><span>Heaters running</span></div>
            <div className="stat glass"><b>{proposal ? `v${version}→${version + 1}` : `v${version}`}</b><span>Plan version</span></div>
          </div>
          <div className="card glass">
            <div className="viewhead">
              <h2>Banquet hall</h2>
              <span className={`pill ${proposal ? 'review' : 'pass'}`}>{proposal ? 'PROPOSED' : `APPROVED v${version}`}</span>
              <div className="tabs" style={{ marginLeft: 'auto' }}>
                <button className={view === '2d' ? 'on' : ''} onClick={() => setView('2d')}>Floor</button>
                <button className={view === 'tables' ? 'on' : ''} onClick={() => setView('tables')}>Tables</button>
                <button className={view === '3d' ? 'on' : ''} onClick={() => setView('3d')}>3D</button>
              </div>
            </div>
            {view === 'tables' ? (
              <TablesGrid st={st} shown={shown} selected={selected} moved={movedTables} onPick={pick} />
            ) : view === '3d' ? (
              <div className="stage3d">
                <Suspense fallback={<div className="small" style={{ padding: 20 }}>Loading 3D hall…</div>}>
                  <Hall3D st={st} assignments={shown} movedTables={movedTables} selected={selected} onSelect={pick} planKey={planKey} dark={dark} />
                </Suspense>
                <span className="hint">Drag to orbit · pinch or scroll to zoom · tap a table</span>
              </div>
            ) : (
              <Floor2D st={st} assignments={shown} movedTables={movedTables} movedGuests={movedGuests} selected={selected} onSelect={pick} planKey={planKey} />
            )}
            <div className="legend">
              <span><i style={{ background: 'var(--bride)' }} />Bride's side</span>
              <span><i style={{ background: 'var(--groom)' }} />Groom's side</span>
              <span><i style={{ background: 'var(--frost)' }} />Feels the cold</span>
              <span><i style={{ background: 'var(--heat)' }} />Heater warmth</span>
              <span><i style={{ background: 'var(--review)' }} />Changed</span>
              <span>♿ accessible</span>
            </div>
            <input className="search" placeholder="Find a guest…" value={query} onChange={e => setQuery(e.target.value)} />
            {hits.map(g => (
              <div key={g.id} className="small" style={{ cursor: 'pointer', padding: '4px 6px' }} onClick={() => shown[g.id] && pick(shown[g.id])}>
                {g.name} → {g.rsvp !== 'accepted' ? <span className="pill">CANCELLED</span> : <b>{shown[g.id] ?? '—'}</b>}
              </div>
            ))}
          </div>
        </section>

        {/* ---------------- SIDE: proposal, graph, table, catering, audit ---------------- */}
        <section className={`col side ${tab === 'plan' ? 'show' : ''}`}>
          {proposal && (
            <div className="card glass proposal">
              <h2>Proposed change <span className="sub">needs approval</span></h2>
              <p style={{ margin: '0 0 8px', fontWeight: 600, fontSize: 14 }}>{proposal.label}</p>
              <span className={`pill ${proposal.r.validation.hardViolations ? 'fail' : 'pass'}`}>{proposal.r.validation.hardViolations ? 'FAIL · rules violated' : 'PASS · every hard rule holds'}</span>
              <table className="list" style={{ margin: '10px 0' }}><tbody>
                <tr><td>Guests moved</td><td className="r mono"><b>{proposal.d.moved.length}</b></td></tr>
                <tr><td>Unchanged</td><td className="r mono">{proposal.d.unchanged}</td></tr>
                <tr><td>New / freed</td><td className="r mono">{proposal.d.added.length} / {proposal.d.removed.length}</td></tr>
                <tr><td>Solve</td><td className="r mono">{proposal.r.ms} ms · {proposal.r.engine}</td></tr>
              </tbody></table>
              <table className="list"><tbody>
                {[...proposal.d.moved.map(m => [m[0], `${m[1]}→${m[2]}`]), ...proposal.d.added.map(a => [a[0], `new→${a[1]}`])].slice(0, 8).map(([g, mv]) => (
                  <tr key={g}><td>{byId.get(g)?.name}<div className="small">{proposal.reasons[g]}</div></td><td className="r mono">{mv}</td></tr>
                ))}
              </tbody></table>
              <div className="row" style={{ marginTop: 10 }}><button className="btn ok" onClick={() => approve()}>Approve</button><button className="btn" onClick={() => reject()}>Reject</button></div>
            </div>
          )}

          <div className="card glass">
            <h2>Agent graph <span className="sub">LangGraph · last turn</span></h2>
            <AgentGraph trace={trace} lit={lit} engine={engine} />
            {!trace.length && <p className="small">Send the agent a message to watch it move through the graph.</p>}
          </div>

          <div className="card glass">
            <h2>{selTable ? `${selTable.name} · ${selGuests.length}/${selTable.capacity}` : 'Table details'}</h2>
            {!selTable ? <p className="small">Tap a table in the hall.</p> : !selTable.active ? <span className="pill fail">CLOSED</span> : (
              <>
                <div style={{ marginBottom: 10 }}>
                  <span className={`pill ${selGuests.length <= selTable.capacity ? 'pass' : 'fail'}`}>capacity</span>
                  <span className={`pill ${selGuests.every(g => !g.wheelchair || selTable.accessible) ? 'pass' : 'fail'}`}>access</span>
                  <span className="pill heat">warmth <span className="warmbar"><i style={{ width: `${selTable.warmth * 100}%`, background: selTable.warmth > 0.5 ? 'var(--heat)' : 'var(--frost)' }} /></span> {Math.round(selTable.warmth * 100)}%</span>
                </div>
                <table className="list"><tbody>
                  {selGuests.map(g => (
                    <tr key={g.id}><td><span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 8, marginRight: 6, background: g.side === 'bride' ? 'var(--bride)' : 'var(--groom)' }} />{g.name}</td>
                      <td className="r">{g.feelsCold && <span className="pill">🧣</span>}{g.wheelchair && <span className="pill">♿</span>}<span className="pill">{g.meal}</span></td></tr>
                  ))}
                </tbody></table>
              </>
            )}
          </div>

          <div className="card glass">
            <h2>Catering</h2>
            <table className="list"><tbody>{Object.entries(meals).sort((a, b) => b[1] - a[1]).map(([k, v]) => <tr key={k}><td>{k}</td><td className="r mono">{v}</td></tr>)}</tbody></table>
          </div>

          <div className="card glass">
            <h2>Audit trail</h2>
            <div className="log">{log.map((l, i) => <div key={i}><time className="mono">{l.t}</time>{l.kind !== 'info' && <span className={`pill ${l.kind}`}>{l.kind === 'pass' ? 'APPROVED' : l.kind === 'fail' ? 'REJECTED' : 'REVIEW'}</span>} {l.msg}</div>)}</div>
          </div>
        </section>
      </main>

      <nav className="tabbar glass" aria-label="Sections">
        {([['agent', '✦', 'Agent'], ['hall', '◎', 'Hall'], ['tables', '▦', 'Tables'], ['plan', '☰', 'Plan']] as const).map(([k, ico, label]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => { setTab(k); if (k === 'tables') setView('tables'); if (k === 'hall' && view === 'tables') setView('2d') }}>
            <span>{ico}</span>{label}{k === 'plan' && proposal && <i className="badge" />}
          </button>
        ))}
      </nav>
    </>
  )
}

/** Table cards with a mini seat ring: the mobile-friendly seat view. */
function TablesGrid({ st, shown, selected, moved, onPick }: { st: EventState; shown: Assignments; selected: string | null; moved: Set<string>; onPick: (id: string) => void }) {
  return (
    <div className="tgrid">
      {st.tables.map(t => {
        const gs: Guest[] = t.active ? seatsFor(st, shown, t.id) : []
        return (
          <div key={t.id} className={`tcard ${selected === t.id ? 'sel' : ''} ${moved.has(t.id) ? 'moved' : ''} ${!t.active ? 'closed' : ''}`} onClick={() => onPick(t.id)}>
            <svg viewBox="-2.2 -2.2 4.4 4.4" width="96" height="96" style={{ display: 'block', margin: '0 auto' }}>
              <circle r="1.05" fill={t.warmth > 0.5 ? 'rgba(249,115,22,.18)' : 'rgba(56,189,248,.18)'} stroke="var(--line)" strokeWidth=".04" />
              {Array.from({ length: t.capacity }, (_, i) => {
                const a = (i / t.capacity) * Math.PI * 2, g = gs[i]
                return <circle key={i} className={g ? 'seat' : ''} style={{ animationDelay: `${i * 30}ms` }} cx={Math.cos(a) * 1.55} cy={Math.sin(a) * 1.55} r=".3"
                  fill={g ? (g.side === 'bride' ? 'var(--bride)' : 'var(--groom)') : 'none'} stroke={g?.feelsCold ? 'var(--frost)' : g ? 'none' : 'var(--line)'} strokeWidth=".1" />
              })}
              <text y=".2" textAnchor="middle" fontSize=".55" fontWeight="600" fill="var(--ink)">{t.id}</text>
            </svg>
            <b>{t.active ? `${gs.length}/${t.capacity}` : 'Closed'}</b>
            <div className="small">{t.accessible ? '♿ · ' : ''}{Math.round(t.warmth * 100)}% warm</div>
          </div>
        )
      })}
    </div>
  )
}
