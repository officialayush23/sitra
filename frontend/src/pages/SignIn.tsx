import { useEffect, useState } from 'react'
import { authApi } from '../lib/auth'
import type { User } from '../lib/types'

const PERSONAS = [
  { name: 'Ayush Pathak', email: 'ayush@sitra.demo', role: 'Owner' },
  { name: 'Priya Shah', email: 'priya@sitra.demo', role: 'Planner' },
  { name: 'Ravi Kumar', email: 'ravi@sitra.demo', role: 'Coordinator' },
  { name: 'Chef Anand', email: 'chef@sitra.demo', role: 'Catering' },
]

export default function SignIn({ onSignedIn }: { onSignedIn: (u: User) => void }) {
  const [mode, setMode] = useState<'cognito' | 'demo' | null>(null)
  const [step, setStep] = useState<'in' | 'up' | 'confirm'>('in')
  const [name, setName] = useState(''); const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [code, setCode] = useState('')
  const [err, setErr] = useState<string | null>(null); const [note, setNote] = useState<string | null>(null); const [busy, setBusy] = useState(false)
  useEffect(() => { authApi.mode().then(setMode) }, [])

  const run = async (fn: () => Promise<void>) => { setErr(null); setNote(null); setBusy(true); try { await fn() } catch (e) { setErr((e as Error).message) } finally { setBusy(false) } }
  const signIn = () => run(async () => onSignedIn(await authApi.signIn(email, password)))
  const signUp = () => run(async () => { await authApi.signUp(name, email, password); setStep('confirm'); setNote(`We sent a code to ${email}.`) })
  const confirm = () => run(async () => { await authApi.confirm(email, code); onSignedIn(await authApi.signIn(email, password)) })

  return (
    <div className="auth-wrap">
      <div className="auth-card glass">
        <div className="logo" style={{ width: 52, height: 52, fontSize: 20 }}>S</div>
        <h1>SITRA</h1>
        <p className="small" style={{ fontSize: 13 }}>Seating and live operations for weddings, conferences, dinners and fests. An AI agent plans the seating, and a person approves every change.</p>
        {mode === 'cognito' && (
          <form onSubmit={e => { e.preventDefault(); step === 'in' ? signIn() : step === 'up' ? signUp() : confirm() }}>
            {step === 'up' && <input className="field" placeholder="Your name" autoComplete="name" value={name} onChange={e => setName(e.target.value)} required />}
            <input className="field" type="email" placeholder="Email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} required />
            {step !== 'confirm' && <input className="field" type="password" placeholder="Password" autoComplete={step === 'up' ? 'new-password' : 'current-password'} value={password} onChange={e => setPassword(e.target.value)} required />}
            {step === 'confirm' && <input className="field" inputMode="numeric" placeholder="6-digit code from your email" value={code} onChange={e => setCode(e.target.value)} required />}
            {err && <div className="formerr">{err}</div>}
            {note && <div className="small" style={{ margin: '6px 0' }}>{note}</div>}
            <button className="btn solid wide" disabled={busy}>{busy ? 'Please wait…' : step === 'in' ? 'Sign in' : step === 'up' ? 'Create account' : 'Confirm and sign in'}</button>
            <div className="small" style={{ marginTop: 12, textAlign: 'center' }}>
              {step === 'in' && <>New here? <a href="#" onClick={e => { e.preventDefault(); setStep('up') }}>Create an account</a></>}
              {step === 'up' && <>Have an account? <a href="#" onClick={e => { e.preventDefault(); setStep('in') }}>Sign in</a></>}
              {step === 'confirm' && <a href="#" onClick={e => { e.preventDefault(); run(async () => { await authApi.resend(email); setNote('Sent a new code.') }) }}>Send the code again</a>}
            </div>
            <p className="small" style={{ marginTop: 14, textAlign: 'center' }}>Secured by Amazon Cognito</p>
          </form>
        )}
        {mode && <div className="demo-cta">
          <div className="or"><span>or</span></div>
          <button className="btn wide" onClick={() => onSignedIn(authApi.startDemo('owner'))}>✦ Try the live demo · no sign-up</button>
          <p className="small" style={{ textAlign: 'center', marginTop: 6 }}>Your own private sandbox with a sample winter wedding and full owner access. Switch roles any time.</p>
        </div>}
        {mode === 'demo' && (
          <>
            <div className="pill review" style={{ margin: '4px 0 12px' }}>Demo sign-in · no password needed</div>
            <form onSubmit={e => { e.preventDefault(); if (email.includes('@')) onSignedIn(authApi.demoSignIn(name, email)) }}>
              <input className="field" placeholder="Your name" value={name} onChange={e => setName(e.target.value)} />
              <input className="field" type="email" placeholder="Email" value={email} onChange={e => setEmail(e.target.value)} required />
              <button className="btn solid wide">Continue</button>
            </form>
            <p className="small" style={{ margin: '16px 0 8px' }}>Or try a role from the sample team:</p>
            <div className="personas">
              {PERSONAS.map(p => (
                <button key={p.email} className="persona" onClick={() => onSignedIn(authApi.demoSignIn(p.name, p.email))}>
                  <span className="avatar">{p.name[0]}</span><span><b>{p.name}</b><span className="small">{p.role}</span></span>
                </button>
              ))}
            </div>
          </>
        )}
        {mode === null && <p className="small">Loading…</p>}
      </div>
    </div>
  )
}
