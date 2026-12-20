// Event types: labels and sensible defaults. The engine is the same for all of them.
export interface EventType { id: string; name: string; icon: string; stage: string; sides: [string, string]; capacity: number; winter: boolean; blurb: string }

export const EVENT_TYPES: EventType[] = [
  { id: 'wedding', name: 'Wedding', icon: '💍', stage: 'Stage · Mandap', sides: ["Bride's side", "Groom's side"], capacity: 10, winter: true, blurb: 'Families, feuds, grandparents near the mandap' },
  { id: 'conference', name: 'Conference', icon: '🎤', stage: 'Stage', sides: ['Speakers & VIPs', 'Attendees'], capacity: 8, winter: false, blurb: 'Speakers near the stage, competitors apart' },
  { id: 'corporate', name: 'Corporate dinner', icon: '🏢', stage: 'Podium', sides: ['Hosts', 'Guests'], capacity: 10, winter: false, blurb: 'Clients, partners and leadership tables' },
  { id: 'fest', name: 'College fest', icon: '🎓', stage: 'Main stage', sides: ['Organisers', 'Participants'], capacity: 8, winter: false, blurb: 'Teams, judges and chief guests' },
  { id: 'birthday', name: 'Birthday / family', icon: '🎂', stage: 'Cake table', sides: ['Family', 'Friends'], capacity: 8, winter: true, blurb: 'Elders near the cake, cousins together' },
  { id: 'other', name: 'Other event', icon: '✦', stage: 'Stage', sides: ['Group A', 'Group B'], capacity: 10, winter: false, blurb: 'Any seated event' },
]

export const eventType = (id?: string) => EVENT_TYPES.find(t => t.id === id) ?? EVENT_TYPES[EVENT_TYPES.length - 1]

export const ROLE_INFO: Record<string, { label: string; desc: string }> = {
  owner: { label: 'Owner', desc: 'Everything, including the team and deleting the event' },
  planner: { label: 'Planner', desc: 'Edits guests, rules and venue; approves or rejects plans' },
  coordinator: { label: 'Coordinator', desc: 'Reports changes to the agent and checks guests in' },
  catering: { label: 'Catering', desc: 'Meals per table and dietary needs only' },
  viewer: { label: 'Viewer', desc: 'Read-only view of the seating plan' },
}

export const PERMS: Record<string, string[]> = {
  view: ['owner', 'planner', 'coordinator', 'catering', 'viewer'],
  view_people: ['owner', 'planner', 'coordinator', 'viewer'],
  view_private: ['owner', 'planner'],
  edit: ['owner', 'planner'],
  agent: ['owner', 'planner', 'coordinator'],
  approve: ['owner', 'planner'],
  checkin: ['owner', 'planner', 'coordinator'],
  catering: ['owner', 'planner', 'catering'],
  team: ['owner'],
  delete: ['owner'],
}
export const permsFor = (role: string) => Object.keys(PERMS).filter(p => PERMS[p].includes(role))
