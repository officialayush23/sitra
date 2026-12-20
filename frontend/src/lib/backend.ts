// The app talks to one Backend. RemoteBackend = FastAPI on AWS Lambda; LocalBackend = the same behaviour in this
// browser (localStorage), used when no server is configured so the app works anywhere.
import { loadConfig } from './config'
import { authApi } from './auth'
import { solve, validate, diff as planDiff } from './solver'
import { runLocalAgent, type AgentReply } from './agent'
import { permsFor } from './eventTypes'
import type { ActivityItem, Assignments, EventMeta, EventPayload, EventState, Member, PlanVersion, Proposal, Role, User } from './types'

export interface AgentTurn extends Omit<AgentReply, 'proposal' | 'event'> { proposal?: Proposal; eventState: EventPayload }
export interface Health { status: string; solver: string; storage: string; agent: string; rules: string; auth: string; workflow: string; bus: string; runtime: string }

export interface Backend {
  kind: 'remote' | 'local'
  health(): Promise<Health | null>
  me(): Promise<{ user: User; events: EventMeta[] }>
  createEvent(body: { name: string; type: string; date: string; venue: string; city: string; state: EventState }): Promise<EventPayload & { id: string }>
  getEvent(id: string): Promise<EventPayload>
  patchEvent(id: string, patch: Partial<EventMeta>): Promise<EventPayload>
  deleteEvent(id: string): Promise<void>
  putState(id: string, state: EventState, reason: string): Promise<EventPayload>
  replan(id: string): Promise<EventPayload>
  agent(id: string, message: string, history: { role: string; text: string }[]): Promise<AgentTurn>
  decide(id: string, proposalId: string, approve: boolean): Promise<EventPayload>
  checkin(id: string, guestId: string, arrived: boolean): Promise<void>
  activity(id: string): Promise<ActivityItem[]>
  addMember(id: string, email: string, role: Role, name?: string): Promise<Member[]>
  removeMember(id: string, email: string): Promise<Member[]>
}

export class ApiError extends Error { constructor(public status: number, msg: string) { super(msg) } }

// ----------------------------------------------------------------------------- remote
class RemoteBackend implements Backend {
  kind = 'remote' as const
  constructor(private base: string) {}
  private async call<T>(path: string, method = 'GET', body?: unknown, timeout = 60000): Promise<T> {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeout)
    try {
      const r = await fetch(this.base + path, { method, signal: ctl.signal, headers: { 'Content-Type': 'application/json', ...(await authApi.headers()) }, body: body === undefined ? undefined : JSON.stringify(body) })
      const data = await r.json().catch(() => ({}))
      if (!r.ok) throw new ApiError(r.status, typeof data.detail === 'string' ? data.detail : `Request failed (${r.status})`)
      return data as T
    } catch (e) {
      if (e instanceof ApiError) throw e
      throw new ApiError(0, (e as Error).name === 'AbortError' ? 'The server took too long to answer.' : 'Can\'t reach the server.')
    } finally { clearTimeout(timer) }
  }
  async health() { try { return await this.call<Health>('/api/v1/health', 'GET', undefined, 25000) } catch { return null } }
  me() { return this.call<{ user: User; events: EventMeta[] }>('/api/v1/me') }
  createEvent(b: any) { return this.call<EventPayload & { id: string }>('/api/v1/events', 'POST', b, 90000) }
  getEvent(id: string) { return this.call<EventPayload>(`/api/v1/events/${id}`) }
  patchEvent(id: string, p: any) { return this.call<EventPayload>(`/api/v1/events/${id}`, 'PATCH', p) }
  async deleteEvent(id: string) { await this.call(`/api/v1/events/${id}`, 'DELETE') }
  putState(id: string, state: EventState, reason: string) { return this.call<EventPayload>(`/api/v1/events/${id}/state`, 'PUT', { state, reason }) }
  async replan(id: string) { return this.call<EventPayload>(`/api/v1/events/${id}/replan`, 'POST', {}, 90000) }
  agent(id: string, message: string, history: any[]) { return this.call<AgentTurn>(`/api/v1/events/${id}/agent`, 'POST', { message, history }, 90000) }
  decide(id: string, proposalId: string, approve: boolean) { return this.call<EventPayload>(`/api/v1/events/${id}/proposal/${approve ? 'approve' : 'reject'}`, 'POST', { proposalId }, 60000) }
  async checkin(id: string, guestId: string, arrived: boolean) { await this.call(`/api/v1/events/${id}/checkin`, 'POST', { guestId, arrived }) }
  activity(id: string) { return this.call<ActivityItem[]>(`/api/v1/events/${id}/activity`) }
  addMember(id: string, email: string, role: Role, name = '') { return this.call<Member[]>(`/api/v1/events/${id}/members`, 'POST', { email, role, name }) }
  removeMember(id: string, email: string) { return this.call<Member[]>(`/api/v1/events/${id}/members/${encodeURIComponent(email)}`, 'DELETE') }
}

// ----------------------------------------------------------------------------- local (in-browser)
interface LocalEvent { meta: EventMeta; state: EventState; approved: Assignments; version: number; proposal: Proposal | null; members: Member[]; plans: PlanVersion[]; log: ActivityItem[] }
const DBKEY = 'sitra-local-db'
const clone = <T,>(o: T): T => JSON.parse(JSON.stringify(o))
const INTENT_EVENTS: Record<string, string> = { cancel: 'GUEST_CANCELLED', walk_ins: 'GUESTS_ARRIVED', close_table: 'TABLE_CLOSED', open_table: 'TABLE_REOPENED', heater_off: 'HEATER_FAILED', heater_on: 'HEATER_RESTORED', wheelchair: 'ACCESSIBILITY_UPDATED', feels_cold: 'ACCESSIBILITY_UPDATED', add_rule: 'RULE_ADDED' }

class LocalBackend implements Backend {
  kind = 'local' as const
  private db: Record<string, LocalEvent>
  constructor() { try { this.db = JSON.parse(localStorage.getItem(DBKEY) || '{}') } catch { this.db = {} } }
  private save() { try { localStorage.setItem(DBKEY, JSON.stringify(this.db)) } catch { /* storage full: keep in memory */ } }
  private user(): User { const u = authApi.current(); if (!u) throw new ApiError(401, 'Sign in required'); return u }
  private ev(id: string, perm: string): { e: LocalEvent; role: Role; user: User } {
    const user = this.user(), e = this.db[id]
    const m = e?.members.find(x => x.email === user.email)
    if (!e || !m) throw new ApiError(404, 'Event not found, or you\'re not a member of it.')
    if (!permsFor(m.role).includes(perm)) throw new ApiError(403, `Your role (${m.role}) can't do that.`)
    return { e, role: m.role, user }
  }
  private log(e: LocalEvent, kind: string, title: string, actor: string, detail: Record<string, any> = {}) { e.log.unshift({ kind, title, actor, at: Date.now() / 1000, detail: { ...detail, eventbridge: false } }); e.log = e.log.slice(0, 300) }
  private payload(e: LocalEvent, role: Role): EventPayload {
    const priv = permsFor(role).includes('view_private')
    const strip = (s: EventState) => (priv ? s : { ...s, relationships: [] })
    const p = e.proposal ? { ...e.proposal, event: e.proposal.event ? strip(e.proposal.event) : null } : null
    return clone({ meta: e.meta, role, perms: permsFor(role) as any, state: strip(e.state), approved: e.approved, version: e.version, proposal: p, plans: e.plans.slice(0, 20), members: e.members, workflow: 'browser', bus: null })
  }
  private pending(e: LocalEvent) { return e.proposal && ['VALIDATING', 'AWAITING_APPROVAL'].includes(e.proposal.status) ? e.proposal : null }

  async health(): Promise<Health> { return { status: 'ok', solver: 'browser', storage: 'this browser', agent: 'browser graph', rules: 'patterns', auth: 'demo', workflow: 'browser', bus: 'log', runtime: 'browser' } }
  async me() {
    const user = this.user()
    const events = Object.values(this.db).filter(e => e.members.some(m => m.email === user.email)).map(e => ({ ...e.meta, role: e.members.find(m => m.email === user.email)!.role }))
    return { user, events }
  }
  async createEvent(b: any) {
    const user = this.user(), id = Math.random().toString(36).slice(2, 12)
    const r = solve(b.state)
    const e: LocalEvent = { meta: { id, name: b.name || 'Untitled event', type: b.type, date: b.date, venue: b.venue, city: b.city, owner: user.email, created: Date.now() / 1000 },
      state: b.state, approved: r.assignments, version: 1, proposal: null, members: [{ email: user.email, role: 'owner', name: user.name }], plans: [{ version: 1, label: 'Initial plan', by: user.email, at: Date.now() / 1000 }], log: [] }
    this.log(e, 'event', 'EVENT_CREATED', user.email, { name: b.name, guests: b.state.guests.length, violations: r.validation.hardViolations })
    this.db[id] = e; this.save()
    return { id, ...this.payload(e, 'owner') }
  }
  async getEvent(id: string) { const { e, role } = this.ev(id, 'view'); return this.payload(e, role) }
  async patchEvent(id: string, p: any) { const { e, role } = this.ev(id, 'edit'); Object.assign(e.meta, p); this.save(); return this.payload(e, role) }
  async deleteEvent(id: string) { this.ev(id, 'delete'); delete this.db[id]; this.save() }
  async putState(id: string, state: EventState, reason: string) {
    const { e, role, user } = this.ev(id, 'edit')
    if (this.pending(e)) throw new ApiError(409, 'Approve or reject the pending change before editing.')
    e.state = clone(state)
    const v = validate(state, e.approved)
    this.log(e, 'event', 'GUEST_LIST_UPDATED', user.email, { reason, guests: state.guests.length, unassigned: v.unassigned })
    this.save(); return this.payload(e, role)
  }
  private propose(e: LocalEvent, user: User, intent: string, label: string, note: string, event: EventState, r: any, d: any, reasons: Record<string, string>): Proposal {
    const p: Proposal = { id: Math.random().toString(36).slice(2, 10), intent, label, note, event, r, d, reasons, status: 'VALIDATING', mode: 'browser', createdBy: user.email, created: Date.now() / 1000 }
    this.log(e, 'event', 'PROPOSAL_CREATED', user.email, { label, moved: d.moved.length })
    const v = validate(event, r.assignments), ok = r.status === 'FEASIBLE' && v.hardViolations === 0
    p.status = ok ? 'AWAITING_APPROVAL' : 'INVALID'
    this.log(e, 'workflow', `Validate: ${ok ? 'passed' : 'invalid'}`, 'workflow', { violations: v.issues.slice(0, 3) })
    if (ok) this.log(e, 'workflow', 'Waiting for a planner\'s approval', 'workflow')
    e.proposal = p
    return p
  }
  async replan(id: string) {
    const { e, role, user } = this.ev(id, 'edit')
    if (this.pending(e)) throw new ApiError(409, 'Approve or reject the pending change first.')
    const r = solve(e.state, { previous: e.approved }), d = planDiff(e.approved, r.assignments)
    const reasons: Record<string, string> = {}; d.moved.forEach(([g]) => (reasons[g] = 'Re-planned after edits')); d.added.forEach(([g, t]) => (reasons[g] = `Seated at ${t}`))
    this.propose(e, user, 'replan', 'Re-plan after edits', 'Re-planned after guest list or venue edits', clone(e.state), { ...r, engine: 'browser' }, d, reasons)
    this.save(); return this.payload(e, role)
  }
  async agent(id: string, message: string): Promise<AgentTurn> {
    const { e, role, user } = this.ev(id, 'agent')
    const out = runLocalAgent(message, e.state, e.approved)
    const pend = this.pending(e)
    const turn: any = { ...out }
    delete turn.proposal; delete turn.event
    if (out.action) {
      if (!permsFor(role).includes('approve')) turn.reply = 'Only an owner or planner can approve or reject changes.'
      else if (!pend) turn.reply = 'There is nothing waiting for approval.'
      else { this.commitOrDiscard(e, pend, user, out.action === 'approve'); turn.reply = out.action === 'approve' ? 'Approved. The new plan is live.' : 'Rejected. The approved plan stays as it was.' }
    } else if (out.proposal && out.event) {
      if (pend) turn.reply = `First approve or reject the pending change (${pend.label}), then tell me again.`
      else {
        this.log(e, 'event', INTENT_EVENTS[out.intent] ?? 'CHANGE_REPORTED', user.email, { label: out.proposal.label })
        turn.proposal = this.propose(e, user, out.intent, out.proposal.label, out.proposal.note, out.event, out.proposal.r, out.proposal.d, out.proposal.reasons)
      }
    }
    this.save()
    return { ...turn, eventState: this.payload(e, role) }
  }
  private commitOrDiscard(e: LocalEvent, p: Proposal, user: User, approve: boolean) {
    if (approve) {
      const arrived = new Map(e.state.guests.filter(g => g.checkedIn).map(g => [g.id, g.checkedIn]))
      const ns = clone(p.event!); ns.guests.forEach(g => { if (arrived.has(g.id)) g.checkedIn = arrived.get(g.id) })
      e.state = ns; e.approved = p.r.assignments; e.version += 1
      e.plans.unshift({ version: e.version, label: p.label, by: user.email, at: Date.now() / 1000 })
      p.status = 'APPROVED'
      this.log(e, 'event', 'PLAN_APPROVED', user.email, { version: e.version, label: p.label, moved: p.d.moved.length })
    } else {
      p.status = 'REJECTED'
      this.log(e, 'event', 'PLAN_REJECTED', user.email, { label: p.label })
    }
    p.decidedBy = user.email; p.event = null
  }
  async decide(id: string, proposalId: string, approve: boolean) {
    const { e, role, user } = this.ev(id, 'approve')
    const p = this.pending(e)
    if (!p || p.id !== proposalId) throw new ApiError(409, 'That proposal is no longer pending.')
    this.commitOrDiscard(e, p, user, approve); this.save(); return this.payload(e, role)
  }
  async checkin(id: string, guestId: string, arrived: boolean) {
    const { e, user } = this.ev(id, 'checkin')
    const g = e.state.guests.find(x => x.id === guestId); if (!g) throw new ApiError(404, 'Guest not found')
    g.checkedIn = arrived ? Date.now() / 1000 : null
    this.log(e, 'event', arrived ? 'GUEST_CHECKED_IN' : 'GUEST_CHECKIN_UNDONE', user.email, { name: g.name, table: e.approved[g.id] })
    this.save()
  }
  async activity(id: string) { const { e } = this.ev(id, 'view'); return clone(e.log) }
  async addMember(id: string, email: string, role: Role, name = '') {
    const { e, user } = this.ev(id, 'team')
    email = email.trim().toLowerCase(); if (!email.includes('@')) throw new ApiError(400, 'Enter an email address')
    e.members = e.members.filter(m => m.email !== email).concat({ email, role, name })
    this.log(e, 'event', 'MEMBER_ADDED', user.email, { email, role }); this.save(); return clone(e.members)
  }
  async removeMember(id: string, email: string) {
    const { e, user } = this.ev(id, 'team')
    if (email === user.email && e.members.filter(m => m.role === 'owner').length === 1) throw new ApiError(400, 'You\'re the only owner. Make someone else an owner first.')
    e.members = e.members.filter(m => m.email !== email)
    this.log(e, 'event', 'MEMBER_REMOVED', user.email, { email }); this.save(); return clone(e.members)
  }
}

let backend: Promise<Backend> | null = null
export function getBackend(): Promise<Backend> {
  backend ??= loadConfig().then(c => (c.apiUrl ? new RemoteBackend(c.apiUrl) : new LocalBackend()))
  return backend
}
