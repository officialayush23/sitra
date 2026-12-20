import { GRAPH, type TraceStep } from '../lib/agent'

// Layout of the LangGraph agent: shared spine, three short branches, and the change pipeline on the right.
const POS: Record<string, [number, number]> = {
  understand: [172, 20], resolve: [172, 70],
  clarify: [30, 130], answer: [125, 130], decide: [220, 130],
  apply: [315, 130], optimize: [315, 180], validate: [315, 230], explain: [315, 280],
  respond: [172, 330],
}

const LABEL: Record<string, string> = {
  understand: 'Understand', resolve: 'Resolve', clarify: 'Clarify', answer: 'Answer', decide: 'Approve/reject',
  apply: 'Apply change', optimize: 'CP-SAT solve', validate: 'Validate', explain: 'Explain', respond: 'Respond',
}

export default function AgentGraph({ trace, lit, engine }: { trace: TraceStep[]; lit: number; engine: string }) {
  const visited = trace.slice(0, lit).map(t => t.node)
  const hitNodes = new Set(visited)
  const hitEdges = new Set(visited.slice(1).map((n, i) => `${visited[i]}>${n}`))
  const now = visited[visited.length - 1]
  const W = 88, H = 30
  return (
    <div className="graph">
      <svg viewBox="-18 0 382 352" role="img" aria-label="Agent graph">
        {GRAPH.edges.map(([a, b]) => {
          const [x1, y1] = POS[a], [x2, y2] = POS[b]
          const sx = x1, sy = y1 + H / 2, ex = x2, ey = y2 - H / 2
          const d = Math.abs(sx - ex) < 1 ? `M${sx},${sy} L${ex},${ey}` : `M${sx},${sy} C${sx},${(sy + ey) / 2} ${ex},${(sy + ey) / 2} ${ex},${ey}`
          return <path key={a + b} d={d} className={`gedge ${hitEdges.has(`${a}>${b}`) ? 'hit' : ''}`} />
        })}
        {GRAPH.nodes.map(n => {
          const [x, y] = POS[n]
          return (
            <g key={n} className={`gnode ${hitNodes.has(n) ? 'hit' : ''} ${n === now && lit < trace.length ? 'now' : ''}`}>
              <rect x={x - W / 2} y={y - H / 2} width={W} height={H} rx={15} />
              <text x={x} y={y + 4} textAnchor="middle">{LABEL[n]}</text>
            </g>
          )
        })}
      </svg>
      {trace.length > 0 && (
        <div className="gtrace">
          {trace.slice(0, lit).map((t, i) => <div key={i}><b style={{ fontWeight: 500 }}>{LABEL[t.node] ?? t.node}</b><span>{t.note}{t.note ? ' · ' : ''}{t.ms} ms</span></div>)}
          <div><span>{engine}</span></div>
        </div>
      )}
    </div>
  )
}
