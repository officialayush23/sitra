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
