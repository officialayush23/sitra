// Sign-in. Amazon Cognito (email + password) when configured; otherwise a demo identity kept in this browser.
import { loadConfig } from './config'
import type { User } from './types'

const KEY = 'sitra-session'
interface Session { user: User; idToken?: string; refreshToken?: string; expires?: number }

function read(): Session | null { try { return JSON.parse(localStorage.getItem(KEY) || 'null') } catch { return null } }
function write(s: Session | null) { try { s ? localStorage.setItem(KEY, JSON.stringify(s)) : localStorage.removeItem(KEY) } catch { /* private mode */ } }

async function cognito(target: string, body: object) {
  const c = (await loadConfig()).cognito!
  const r = await fetch(`https://cognito-idp.${c.region}.amazonaws.com/`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': `AWSCognitoIdentityProviderService.${target}` }, body: JSON.stringify(body),
  })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(friendly(data.__type, data.message))
  return data
}
function friendly(type = '', msg = 'Something went wrong') {
  if (type.includes('NotAuthorized')) return 'Wrong email or password.'
  if (type.includes('UserNotConfirmed')) return 'Confirm your email first. Enter the code we sent you.'
  if (type.includes('UsernameExists')) return 'An account with this email already exists. Sign in instead.'
  if (type.includes('CodeMismatch')) return 'That code is not right. Check the latest email.'
  if (type.includes('InvalidPassword')) return 'Password needs at least 8 characters, with upper and lower case letters and a number.'
  if (type.includes('LimitExceeded')) return 'Too many attempts. Wait a few minutes and try again.'
  return msg
}
function decode(jwt: string): Record<string, any> {
  const b = jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
  return JSON.parse(decodeURIComponent(escape(atob(b))))
}
function fromTokens(res: any, refresh?: string): Session {
  const id = res.AuthenticationResult.IdToken, claims = decode(id)
  return { user: { email: claims.email, name: claims.name || claims.email.split('@')[0], auth: 'cognito' }, idToken: id,
    refreshToken: res.AuthenticationResult.RefreshToken ?? refresh, expires: claims.exp * 1000 }
}

export const authApi = {
  async mode(): Promise<'cognito' | 'demo'> { return (await loadConfig()).cognito ? 'cognito' : 'demo' },
  current(): User | null { return read()?.user ?? null },
  async signIn(email: string, password: string) {
    const c = (await loadConfig()).cognito!
    const s = fromTokens(await cognito('InitiateAuth', { AuthFlow: 'USER_PASSWORD_AUTH', ClientId: c.clientId, AuthParameters: { USERNAME: email.trim().toLowerCase(), PASSWORD: password } }))
    write(s); return s.user
  },
  async signUp(name: string, email: string, password: string) {
    const c = (await loadConfig()).cognito!
    await cognito('SignUp', { ClientId: c.clientId, Username: email.trim().toLowerCase(), Password: password, UserAttributes: [{ Name: 'email', Value: email.trim().toLowerCase() }, { Name: 'name', Value: name.trim() }] })
  },
  async confirm(email: string, code: string) {
    const c = (await loadConfig()).cognito!
    await cognito('ConfirmSignUp', { ClientId: c.clientId, Username: email.trim().toLowerCase(), ConfirmationCode: code.trim() })
  },
  async resend(email: string) {
    const c = (await loadConfig()).cognito!
    await cognito('ResendConfirmationCode', { ClientId: c.clientId, Username: email.trim().toLowerCase() })
  },
  demoSignIn(name: string, email: string): User {
    const user: User = { email: email.trim().toLowerCase(), name: name.trim() || email.split('@')[0], auth: 'demo' }
    write({ user }); return user
  },
  signOut() { write(null) },
  /** Public demo: a private sandbox per browser, no sign-up. Same sandbox id across role switches. */
  startDemo(role: 'owner' | 'planner' | 'coordinator' | 'catering' | 'viewer' = 'owner'): User {
    let sid = ''
    try { sid = localStorage.getItem('sitra-demo-sid') || '' } catch { /* ignore */ }
    if (!/^[a-z0-9]{10}$/.test(sid)) { sid = Array.from(crypto.getRandomValues(new Uint8Array(10)), b => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join(''); try { localStorage.setItem('sitra-demo-sid', sid) } catch { /* ignore */ } }
    const label = role[0].toUpperCase() + role.slice(1)
    return this.demoSignIn(`Demo ${label}`, `${role}-${sid}@demo.sitra`)
  },
  /** Headers for the API; refreshes the Cognito ID token when it is about to expire. */
  async headers(): Promise<Record<string, string>> {
    const s = read()
    if (!s) return {}
    if (s.user.auth !== 'cognito') return { 'X-Demo-User': `${s.user.email}|${s.user.name}` }
    if (s.expires && s.expires - Date.now() < 120_000 && s.refreshToken) {
      try {
        const c = (await loadConfig()).cognito!
        const n = fromTokens(await cognito('InitiateAuth', { AuthFlow: 'REFRESH_TOKEN_AUTH', ClientId: c.clientId, AuthParameters: { REFRESH_TOKEN: s.refreshToken } }), s.refreshToken)
        write(n); return { Authorization: `Bearer ${n.idToken}` }
      } catch { write(null); return {} }
    }
    return { Authorization: `Bearer ${s.idToken}` }
  },
}

export const DEMO_RE = /^(owner|planner|coordinator|catering|viewer)-([a-z0-9]{6,16})@demo\.sitra$/
export const isDemoUser = (u: User | null) => !!u && DEMO_RE.test(u.email)
export const demoSid = (u: User) => u.email.match(DEMO_RE)?.[2] ?? ''
