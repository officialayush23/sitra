import type { Assignments, EventState, Guest } from './types'

/** Seats for one table: guests of the same household sit next to each other. */
export function seatsFor(st: EventState, assignments: Assignments, tableId: string): Guest[] {
  return st.guests.filter(g => g.rsvp === 'accepted' && assignments[g.id] === tableId).sort((a, b) => a.household.localeCompare(b.household))
}
