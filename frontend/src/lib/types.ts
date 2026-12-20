export type Side = 'bride' | 'groom'
export type Age = 'adult' | 'senior' | 'child'

export interface Guest {
  id: string
  name: string
  household: string
  side: Side
  rsvp: 'accepted' | 'declined'
  age: Age
  wheelchair: boolean
  feelsCold: boolean
  meal: string
  checkedIn?: number | null
}

export interface Relationship {
  a: string
  b: string
  type: 'conflict' | 'prefer'
  weight?: number
  note?: string
}

/** Positions are in metres inside the hall (x across, y from stage to entrance). */
export interface Table {
  id: string
  name: string
  capacity: number
  active: boolean
  x: number
  y: number
  accessible: boolean
  stageDist: number
  speakerNear: boolean
  warmth: number // 0 = freezing, 1 = cosy (derived from heaters and draughts)
}

export interface Heater {
  id: string
  x: number
  y: number
  on: boolean
  kind: 'patio' | 'wall'
}

export interface Hall {
  width: number
  depth: number
  entrance: { x: number; y: number; width: number }
  stage: { x: number; y: number; w: number; d: number }
  speakers: { x: number; y: number }[]
  winter?: boolean
}

export interface EventState {
  guests: Guest[]
  relationships: Relationship[]
  tables: Table[]
  heaters: Heater[]
  hall: Hall
}

export type Assignments = Record<string, string>

export interface Validation {
  hardViolations: number
  unassigned: number
  issues: string[]
}

export interface SolveResult {
  status: 'FEASIBLE' | 'INFEASIBLE'
  assignments: Assignments
  score: number
  breakdown: { warmth: number; social: number; stage: number; disruption: number }
  validation: Validation
  ms: number
  engine: 'browser' | 'fastapi'
}

export interface Diff {
  moved: [string, string, string][]
  added: [string, string][]
  removed: [string, string][]
  unchanged: number
}

export type Role = 'owner' | 'planner' | 'coordinator' | 'catering' | 'viewer'
export type Perm = 'view' | 'view_people' | 'view_private' | 'edit' | 'agent' | 'approve' | 'checkin' | 'catering' | 'team' | 'delete'

export interface EventMeta { id: string; name: string; type: string; date: string; venue: string; city?: string; owner: string; created: number; role?: Role }
export interface Member { email: string; role: Role; name: string; added?: number }
export interface PlanVersion { version: number; label: string; by: string; at: number }
export interface Proposal {
  id: string; intent: string; label: string; note: string; event: EventState | null; r: SolveResult; d: Diff; reasons: Record<string, string>
  status: 'VALIDATING' | 'AWAITING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'INVALID' | 'STALE'; mode: 'stepfunctions' | 'inline' | 'browser'
  executionArn?: string | null; createdBy: string; created: number; decidedBy?: string
}
export interface EventPayload {
  meta: EventMeta; role: Role; perms: Perm[]; state: EventState; approved: Assignments; version: number
  proposal: Proposal | null; plans: PlanVersion[]; members: Member[]; workflow: string; bus: string | null
}
export interface ActivityItem { kind: 'event' | 'workflow' | string; title: string; actor: string; at: number; detail: Record<string, any> }
export interface User { email: string; name: string; auth: 'cognito' | 'demo' | 'local' }
