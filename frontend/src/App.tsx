import { useCallback, useEffect, useState } from 'react'
import { getBackend, type Backend, type Health } from './lib/backend'
import { authApi } from './lib/auth'
import type { User } from './lib/types'
import SignIn from './pages/SignIn'
import Dashboard from './pages/Dashboard'
import Workspace from './pages/Workspace'

/** Hash routes: #/ (events) and #/e/<id>/<tab> (an event workspace). */
function useRoute() {
  const [hash, setHash] = useState(location.hash)
  useEffect(() => { const f = () => setHash(location.hash); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f) }, [])
  const m = hash.match(/^#\/e\/([^/]+)/)
  return { eventId: m?.[1] ?? null, go: (h: string) => { location.hash = h } }
}

export default function App() {
  const [dark, setDark] = useState(() => { try { return localStorage.getItem('sitra-theme') === 'dark' } catch { return false } })
  const [be, setBe] = useState<Backend | null>(null)
  const [health, setHealth] = useState<Health | null>(null)
  const [user, setUser] = useState<User | null>(() => authApi.current())
  const { eventId, go } = useRoute()
  useEffect(() => { document.documentElement.classList.toggle('dark', dark); document.body.classList.toggle('dark', dark); try { localStorage.setItem('sitra-theme', dark ? 'dark' : 'light') } catch { /* ignore */ } }, [dark])
  useEffect(() => { getBackend().then(b => { setBe(b); b.health().then(setHealth) }) }, [])
  const signOut = useCallback(() => { authApi.signOut(); setUser(null); go('#/') }, [go])

  if (!be) return null
  if (!user) return <SignIn onSignedIn={setUser} />
  if (eventId) return <Workspace key={`${eventId}-${user.email}`} be={be} user={user} id={eventId} health={health} onBack={() => go('#/')} dark={dark} setDark={setDark} onSignOut={signOut} />
  return (
    <>
      <header className="topbar">
        <div className="topbar-inner glass">
          <div className="logo">S</div>
          <div className="title"><h1>SITRA</h1><p>Seating &amp; live operations for every event</p></div>
          <div className="chips">
            <span className="chip hideSm"><span className="dot" style={{ background: health ? 'var(--pass)' : 'var(--nc)' }} />{health ? (health.runtime === 'aws-lambda' ? `AWS · ${health.workflow === 'stepfunctions' ? 'Step Functions' : 'Lambda'}` : health.runtime === 'browser' ? 'Running in this browser' : 'Local server') : 'Connecting…'}</span>
            <span className="chip"><span className="avatar sm" style={{ margin: 0 }}>{user.name[0]?.toUpperCase()}</span><span className="hideSm">{user.name}</span></span>
            <button className="iconbtn" aria-label="Toggle dark mode" onClick={() => setDark(d => !d)}>{dark ? '☀' : '☾'}</button>
            <button className="chip signout" aria-label="Sign out" onClick={signOut}>Sign out</button>
          </div>
        </div>
      </header>
      <Dashboard key={user.email} be={be} user={user} open={id => go(`#/e/${id}/agent`)} />
    </>
  )
}
