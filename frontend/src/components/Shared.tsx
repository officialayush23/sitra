import type { Assignments, EventPayload, EventState, Guest, Proposal } from '../lib/types'
import { seatsFor } from '../lib/seats'

export const fmtTime = (s: number) => new Date(s * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
export const isPending = (p: Proposal | null | undefined): p is Proposal => !!p && (p.status === 'VALIDATING' || p.status === 'AWAITING_APPROVAL')

/** What the hall should show: the pending proposal if there is one, else the approved plan. */
export function shownPlan(d: EventPayload): { st: EventState; a: Assignments; pending: Proposal | null } {
  const p = isPending(d.proposal) && d.proposal.event ? d.proposal : null
  return p ? { st: p.event!, a: p.r.assignments, pending: p } : { st: d.state, a: d.approved, pending: null }
}

export function ProposalCard({ p, names, canApprove, busy, onDecide }: { p: Proposal; names: Map<string, Guest>; canApprove: boolean; busy: boolean; onDecide: (approve: boolean) => void }) {
  const pending = isPending(p)
  const statusPill = p.status === 'INVALID' ? 'fail' : p.status === 'APPROVED' ? 'pass' : p.status === 'REJECTED' || p.status === 'STALE' ? '' : 'review'
  const statusText: Record<string, string> = { VALIDATING: 'Validating', AWAITING_APPROVAL: 'Awaiting approval', APPROVED: 'Approved', REJECTED: 'Rejected', INVALID: 'Refused: breaks a hard rule', STALE: 'Out of date' }
  const rows = [...p.d.moved.map(m => [m[0], `${m[1]}→${m[2]}`]), ...p.d.added.map(a => [a[0], `new→${a[1]}`])]
  return (
    <div className={`card glass ${pending ? 'proposal' : ''}`}>
      <h2>{pending ? 'Proposed change' : 'Last proposal'} <span className={`pill ${statusPill}`}>{statusText[p.status] ?? p.status}</span></h2>
      <p style={{ margin: '0 0 8px', fontWeight: 600, fontSize: 14 }}>{p.label}</p>
      <div className="small" style={{ marginBottom: 8 }}>
        {p.mode === 'stepfunctions' ? 'Running as an AWS Step Functions workflow' : p.mode === 'inline' ? 'Validated on the server' : 'Validated in this browser'} · by {p.createdBy}
      </div>
      {p.status === 'INVALID' ? <div className="small" style={{ color: 'var(--fail)' }}>{p.r.validation.issues[0]}</div> : (
        <>
          <table className="list" style={{ margin: '6px 0 8px' }}><tbody>
            <tr><td>Guests moved</td><td className="r mono"><b>{p.d.moved.length}</b></td></tr>
            <tr><td>Unchanged</td><td className="r mono">{p.d.unchanged}</td></tr>
            <tr><td>New / freed</td><td className="r mono">{p.d.added.length} / {p.d.removed.length}</td></tr>
            <tr><td>Solve</td><td className="r mono">{p.r.ms} ms</td></tr>
          </tbody></table>
          {pending && <table className="list"><tbody>
            {rows.slice(0, 8).map(([g, mv]) => <tr key={g}><td>{names.get(g)?.name ?? g}<div className="small">{p.reasons[g]}</div></td><td className="r mono">{mv}</td></tr>)}
          </tbody></table>}
          {pending && rows.length > 8 && <p className="small">…and {rows.length - 8} more</p>}
        </>
      )}
      {pending && (canApprove
        ? <div className="row" style={{ marginTop: 10 }}><button className="btn ok" disabled={busy} onClick={() => onDecide(true)}>Approve</button><button className="btn" disabled={busy} onClick={() => onDecide(false)}>Reject</button></div>
        : <p className="small" style={{ marginTop: 8 }}>An owner or planner needs to approve this.</p>)}
    </div>
  )
}

/** Table cards with a mini seat ring: the phone-friendly seat view. */
export function TablesGrid({ st, shown, selected, moved, onPick }: { st: EventState; shown: Assignments; selected: string | null; moved: Set<string>; onPick: (id: string) => void }) {
  const winter = st.hall.winter !== false
  return (
    <div className="tgrid">
      {st.tables.map(t => {
        const gs: Guest[] = t.active ? seatsFor(st, shown, t.id) : []
        return (
          <div key={t.id} className={`tcard ${selected === t.id ? 'sel' : ''} ${moved.has(t.id) ? 'moved' : ''} ${!t.active ? 'closed' : ''}`} onClick={() => onPick(t.id)}>
            <svg viewBox="-2.2 -2.2 4.4 4.4" width="96" height="96" style={{ display: 'block', margin: '0 auto' }}>
              <circle r="1.05" fill={!winter ? 'var(--soft)' : t.warmth > 0.5 ? 'rgba(249,115,22,.18)' : 'rgba(56,189,248,.18)'} stroke="var(--line)" strokeWidth=".04" />
              {Array.from({ length: t.capacity }, (_, i) => {
                const a = (i / t.capacity) * Math.PI * 2, g = gs[i]
                return <circle key={i} className={g ? 'seat' : ''} style={{ animationDelay: `${i * 30}ms` }} cx={Math.cos(a) * 1.55} cy={Math.sin(a) * 1.55} r=".3"
                  fill={g ? (g.side === 'bride' ? 'var(--bride)' : 'var(--groom)') : 'none'} stroke={g?.feelsCold && winter ? 'var(--frost)' : g ? 'none' : 'var(--line)'} strokeWidth=".1" />
              })}
              <text y=".2" textAnchor="middle" fontSize=".55" fontWeight="600" fill="var(--ink)">{t.id}</text>
            </svg>
            <b>{t.active ? `${gs.length}/${t.capacity}` : 'Closed'}</b>
            <div className="small">{t.accessible ? '♿' : ''}{t.accessible && winter ? ' · ' : ''}{winter ? `${Math.round(t.warmth * 100)}% warm` : ''}</div>
          </div>
        )
      })}
    </div>
  )
}

export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return <div className="empty"><b>{title}</b><div className="small">{children}</div></div>
}
