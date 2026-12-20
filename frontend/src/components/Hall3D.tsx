import { Canvas, useFrame } from '@react-three/fiber'
import { OrbitControls, Text } from '@react-three/drei'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import type { Assignments, EventState } from '../lib/types'
import { seatsFor } from '../lib/seats'

interface Props {
  st: EventState
  assignments: Assignments
  movedTables: Set<string>
  selected: string | null
  onSelect: (id: string) => void
  planKey: string
  dark: boolean
  stageLabel?: string
}

const BRIDE = new THREE.Color('#e11d48'), GROOM = new THREE.Color('#7c3aed'), COLD = new THREE.Color('#38bdf8')

function Guests({ st, assignments, planKey }: Pick<Props, 'st' | 'assignments' | 'planKey'>) {
  const ref = useRef<THREE.InstancedMesh>(null!)
  const progress = useRef(0)
  const seats = useMemo(() => {
    const out: { x: number; z: number; color: THREE.Color }[] = []
    for (const t of st.tables) {
      if (!t.active) continue
      const gs = seatsFor(st, assignments, t.id)
      gs.forEach((g, i) => {
        const a = (i / t.capacity) * Math.PI * 2
        out.push({ x: t.x + Math.cos(a) * 1.55, z: t.y + Math.sin(a) * 1.55, color: g.feelsCold ? COLD.clone().lerp(g.side === 'bride' ? BRIDE : GROOM, 0.55) : (g.side === 'bride' ? BRIDE : GROOM) })
      })
    }
    // seat the room front-to-back so the animation reads as guests arriving
    return out.sort((p, q) => p.z - q.z || p.x - q.x)
  }, [st, assignments])
  useEffect(() => { progress.current = 0 }, [planKey])
  useEffect(() => {
    const m = new THREE.Matrix4()
    seats.forEach((s, i) => { m.makeTranslation(s.x, 0.75, s.z); ref.current.setMatrixAt(i, m); ref.current.setColorAt(i, s.color) })
    ref.current.instanceMatrix.needsUpdate = true
    if (ref.current.instanceColor) ref.current.instanceColor.needsUpdate = true
  }, [seats])
  useFrame((_, dt) => {
    progress.current = Math.min(seats.length, progress.current + dt * Math.max(60, seats.length / 3))
    ref.current.count = Math.floor(progress.current)
  })
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, Math.max(1, seats.length)]} castShadow>
      <capsuleGeometry args={[0.2, 0.55, 4, 10]} />
      <meshStandardMaterial roughness={0.6} />
    </instancedMesh>
  )
}

function Chairs({ st }: { st: EventState }) {
  const ref = useRef<THREE.InstancedMesh>(null!)
  const chairs = useMemo(() => st.tables.filter(t => t.active).flatMap(t => Array.from({ length: t.capacity }, (_, i) => {
    const a = (i / t.capacity) * Math.PI * 2
    return { x: t.x + Math.cos(a) * 1.6, z: t.y + Math.sin(a) * 1.6, r: -a }
  })), [st])
  useEffect(() => {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(1, 1, 1)
    chairs.forEach((c, i) => { q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), c.r); m.compose(new THREE.Vector3(c.x, 0.25, c.z), q, s); ref.current.setMatrixAt(i, m) })
    ref.current.instanceMatrix.needsUpdate = true
  }, [chairs])
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, Math.max(1, chairs.length)]} receiveShadow>
      <boxGeometry args={[0.42, 0.5, 0.42]} />
      <meshStandardMaterial color="#d6c7a1" roughness={0.8} />
    </instancedMesh>
  )
}

function Heater({ x, y, on, kind }: { x: number; y: number; on: boolean; kind: string }) {
  const glow = useRef<THREE.Mesh>(null!)
  useFrame(({ clock }) => {
    if (!glow.current) return
    const s = on ? 1 + Math.sin(clock.elapsedTime * 2 + x) * 0.06 : 1
    glow.current.scale.set(s, s, s)
  })
  const h = kind === 'patio' ? 2.2 : 1.4
  return (
    <group position={[x, 0, y]}>
      <mesh position={[0, h / 2, 0]} castShadow>
        <cylinderGeometry args={[0.07, 0.12, h, 8]} />
        <meshStandardMaterial color="#3f3f46" metalness={0.6} roughness={0.3} />
      </mesh>
      <mesh position={[0, h, 0]}>
        <coneGeometry args={[0.45, 0.35, 16, 1, true]} />
        <meshStandardMaterial color={on ? '#fb923c' : '#52525b'} emissive={on ? '#f97316' : '#000'} emissiveIntensity={on ? 1.6 : 0} side={THREE.DoubleSide} />
      </mesh>
      {on && (
        <mesh ref={glow} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 0]}>
          <circleGeometry args={[kind === 'patio' ? 4.5 : 3.6, 40]} />
          <meshBasicMaterial color="#f97316" transparent opacity={0.13} depthWrite={false} />
        </mesh>
      )}
    </group>
  )
}

function TableMesh({ t, load, moved, selected, onSelect, dark }: { t: EventState['tables'][number]; load: number; moved: boolean; selected: boolean; onSelect: (id: string) => void; dark: boolean }) {
  const cloth = !t.active ? '#52525b' : selected ? '#111111' : moved ? '#fbbf24' : '#fafafa'
  return (
    <group position={[t.x, 0, t.y]} onClick={e => { e.stopPropagation(); onSelect(t.id) }}>
      <mesh position={[0, 0.72, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[1.15, 1.15, 0.06, 40]} />
        <meshStandardMaterial color={cloth} roughness={0.9} />
      </mesh>
      <mesh position={[0, 0.36, 0]}>
        <cylinderGeometry args={[1.2, 1.25, 0.7, 40, 1, true]} />
        <meshStandardMaterial color={cloth} roughness={0.95} side={THREE.DoubleSide} />
      </mesh>
      {t.active && (
        <mesh position={[0, 0.9, 0]}>
          <sphereGeometry args={[0.16, 16, 16]} />
          <meshStandardMaterial color={t.warmth > 0.6 ? '#f97316' : t.warmth > 0.3 ? '#fbbf24' : '#38bdf8'} emissive={t.warmth > 0.6 ? '#f97316' : t.warmth > 0.3 ? '#f59e0b' : '#0ea5e9'} emissiveIntensity={0.8} />
        </mesh>
      )}
      <Text position={[0, 1.35, 0]} fontSize={0.42} color={dark ? '#f2f2f2' : '#111'} anchorX="center" anchorY="middle" outlineWidth={0.02} outlineColor={dark ? '#000' : '#fff'}>
        {t.active ? `${t.id} · ${load}/${t.capacity}` : `${t.id} closed`}
      </Text>
    </group>
  )
}

export default function Hall3D({ st, assignments, movedTables, selected, onSelect, planKey, dark, stageLabel = 'Stage' }: Props) {
  const { hall } = st
  const loads = useMemo(() => { const l: Record<string, number> = {}; Object.values(assignments).forEach(t => (l[t] = (l[t] ?? 0) + 1)); return l }, [assignments])
  const cx = hall.width / 2, cz = hall.depth / 2
  return (
    <Canvas shadows camera={{ position: [cx, Math.max(hall.width, hall.depth) * 0.85, hall.depth + 10], fov: 45 }} dpr={[1, 1.75]}>
      <color attach="background" args={[dark ? '#0b0b0c' : '#f5f5f5']} />
      <ambientLight intensity={dark ? 0.45 : 0.7} />
      <directionalLight position={[cx, 30, cz - 10]} intensity={1.1} castShadow shadow-mapSize={[1024, 1024]} />
      <group>
        {/* floor */}
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[cx, 0, cz]} receiveShadow>
          <planeGeometry args={[hall.width, hall.depth]} />
          <meshStandardMaterial color={dark ? '#26211c' : '#e9dfcf'} roughness={1} />
        </mesh>
        {/* walls (low, so the room stays readable) */}
        {[[cx, 0, hall.width, 0.2], [0, cz, 0.2, hall.depth], [hall.width, cz, 0.2, hall.depth]].map(([x, z, w, d], i) => (
          <mesh key={i} position={[x, 0.8, z]}><boxGeometry args={[w, 1.6, d]} /><meshStandardMaterial color={dark ? '#3a3a3f' : '#d4d4d8'} /></mesh>
        ))}
        {/* back wall with the door gap */}
        <mesh position={[(hall.entrance.x - hall.entrance.width / 2) / 2, 0.8, hall.depth]}><boxGeometry args={[hall.entrance.x - hall.entrance.width / 2, 1.6, 0.2]} /><meshStandardMaterial color={dark ? '#3a3a3f' : '#d4d4d8'} /></mesh>
        <mesh position={[(hall.width + hall.entrance.x + hall.entrance.width / 2) / 2, 0.8, hall.depth]}><boxGeometry args={[hall.width - hall.entrance.x - hall.entrance.width / 2, 1.6, 0.2]} /><meshStandardMaterial color={dark ? '#3a3a3f' : '#d4d4d8'} /></mesh>
        {/* cold draught from the main door */}
        {hall.winter !== false && <mesh rotation={[-Math.PI / 2, 0, 0]} position={[hall.entrance.x, 0.03, hall.depth - 3]}>
          <circleGeometry args={[6, 40, Math.PI, Math.PI]} />
          <meshBasicMaterial color="#38bdf8" transparent opacity={0.16} depthWrite={false} />
        </mesh>}
        <Text position={[hall.entrance.x, 0.1, hall.depth + 0.9]} rotation={[-Math.PI / 2, 0, 0]} fontSize={0.6} color="#0ea5e9">{hall.winter !== false ? 'ENTRANCE · cold draught' : 'ENTRANCE'}</Text>
        {/* stage + mandap */}
        <group position={[hall.stage.x, 0, hall.stage.y]}>
          <mesh position={[0, 0.3, 0]} castShadow><boxGeometry args={[hall.stage.w, 0.6, hall.stage.d]} /><meshStandardMaterial color="#7f1d1d" /></mesh>
          {[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([a, b], i) => (
            <mesh key={i} position={[a * 2, 1.9, b * 1.1]}><cylinderGeometry args={[0.1, 0.1, 2.6, 10]} /><meshStandardMaterial color="#d4a017" metalness={0.5} roughness={0.3} /></mesh>
          ))}
          <mesh position={[0, 3.25, 0]}><boxGeometry args={[4.4, 0.15, 2.6]} /><meshStandardMaterial color="#d4a017" metalness={0.5} roughness={0.3} /></mesh>
          <Text position={[0, 0.62, hall.stage.d / 2 + 0.02]} fontSize={0.5} color="#fde68a">{stageLabel.toUpperCase()}</Text>
        </group>
        {hall.speakers.map((s, i) => (
          <mesh key={i} position={[s.x, 0.9, s.y]} castShadow><boxGeometry args={[0.6, 1.8, 0.5]} /><meshStandardMaterial color="#18181b" /></mesh>
        ))}
        {st.heaters.map(h => <Heater key={h.id} {...h} />)}
        {st.tables.map(t => (
          <TableMesh key={t.id} t={t} load={loads[t.id] ?? 0} moved={movedTables.has(t.id)} selected={selected === t.id} onSelect={onSelect} dark={dark} />
        ))}
        <Chairs st={st} />
        <Guests st={st} assignments={assignments} planKey={planKey} />
      </group>
      <OrbitControls target={[cx, 0, cz]} maxPolarAngle={Math.PI / 2.15} minDistance={8} maxDistance={90} enableDamping />
    </Canvas>
  )
}
