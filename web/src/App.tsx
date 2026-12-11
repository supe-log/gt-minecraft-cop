import { useEffect, useMemo, useState } from 'react'
import { supabase, configured } from './supabase'
import type { Zone, BlockEvent, Incident, Action, OfficerStatus } from './supabase'
import './App.css'

function ago(iso: string | null) {
  if (!iso) return 'never'
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return `${Math.round(s)}s ago`
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86400) return `${Math.round(s / 3600)}h ago`
  return `${Math.round(s / 86400)}d ago`
}

function Officer() {
  // 8x8 pixel-art officer drawn with CSS box-shadow (see .sprite)
  return <div className="sprite" aria-hidden="true" />
}

function MiniMap({ events, zones }: { events: BlockEvent[]; zones: Zone[] }) {
  const pts = events.map(e => ({ x: e.x, z: e.z, v: e.violation, a: e.action }))
  const xs = [...pts.map(p => p.x), ...zones.flatMap(z => [z.x1, z.x2])]
  const zs = [...pts.map(p => p.z), ...zones.flatMap(z => [z.z1, z.z2])]
  if (xs.length === 0) return <div className="map empty">No chunks loaded yet</div>
  const pad = 20
  const minX = Math.min(...xs) - pad, maxX = Math.max(...xs) + pad, minZ = Math.min(...zs) - pad, maxZ = Math.max(...zs) + pad
  const W = 320, H = 220
  const sx = (x: number) => ((x - minX) / (maxX - minX || 1)) * W
  const sz = (z: number) => ((z - minZ) / (maxZ - minZ || 1)) * H
  return (
    <svg className="map" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Top-down map of recent block changes">
      <defs><pattern id="grid" width="16" height="16" patternUnits="userSpaceOnUse"><path d="M16 0H0V16" fill="none" stroke="#1f3a24" strokeWidth="1" /></pattern></defs>
      <rect width={W} height={H} fill="#13241a" />
      <rect width={W} height={H} fill="url(#grid)" />
      {zones.map(z => {
        const x = sx(Math.min(z.x1, z.x2)), y = sz(Math.min(z.z1, z.z2))
        const w = sx(Math.max(z.x1, z.x2)) - x, h = sz(Math.max(z.z1, z.z2)) - y
        return <g key={z.id}><rect x={x} y={y} width={Math.max(w, 2)} height={Math.max(h, 2)} fill="rgba(255,179,71,.08)" stroke="#ffb347" strokeWidth="1.5" strokeDasharray="4 3" />
          <text x={x + 3} y={y + 10} fill="#ffb347" fontSize="7" fontFamily="'Press Start 2P', monospace">{z.name.slice(0, 22)}</text></g>
      })}
      {pts.map((p, i) => <rect key={i} x={sx(p.x) - 2} y={sz(p.z) - 2} width="4" height="4" fill={p.v ? '#ff5c5c' : p.a === 'placed' ? '#8bd450' : '#9fb3c8'} opacity={p.v ? 1 : 0.85} />)}
    </svg>
  )
}

export default function App() {
  const [status, setStatus] = useState<OfficerStatus | null>(null)
  const [zones, setZones] = useState<Zone[]>([])
  const [events, setEvents] = useState<BlockEvent[]>([])
  const [incidents, setIncidents] = useState<Incident[]>([])
  const [actions, setActions] = useState<Action[]>([])
  const [guideKey, setGuideKey] = useState(() => localStorage.getItem('guideKey') ?? '')
  const [toast, setToast] = useState('')
  const [, tick] = useState(0)

  useEffect(() => { const t = setInterval(() => tick(n => n + 1), 5000); return () => clearInterval(t) }, [])
  useEffect(() => { localStorage.setItem('guideKey', guideKey) }, [guideKey])

  useEffect(() => {
    if (!configured) return
    const load = async () => {
      const [s, z, e, i, a] = await Promise.all([
        supabase.from('officer_status').select('*').eq('id', 1).maybeSingle(),
        supabase.from('zones').select('*').order('created_at'),
        supabase.from('block_events').select('*').order('happened_at', { ascending: false }).limit(60),
        supabase.from('incidents').select('*').order('created_at', { ascending: false }).limit(30),
        supabase.from('actions').select('*').order('created_at', { ascending: false }).limit(30),
      ])
      setStatus((s.data as OfficerStatus) ?? null)
      setZones((z.data as Zone[]) ?? [])
      setEvents((e.data as BlockEvent[]) ?? [])
      setIncidents((i.data as Incident[]) ?? [])
      setActions((a.data as Action[]) ?? [])
    }
    load()
    const ch = supabase.channel('cop-live')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'block_events' }, p => setEvents(cur => [p.new as BlockEvent, ...cur].slice(0, 60)))
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'incidents' }, p => setIncidents(cur => [p.new as Incident, ...cur].slice(0, 30)))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'actions' }, p => {
        const row = p.new as Action
        setActions(cur => {
          const i = cur.findIndex(a => a.id === row.id)
          if (i === -1) return [row, ...cur].slice(0, 30)
          const next = cur.slice(); next[i] = row; return next
        })
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'officer_status' }, p => setStatus(p.new as OfficerStatus))
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [])

  const zoneName = useMemo(() => Object.fromEntries(zones.map(z => [z.id, z.name])), [zones])
  const violationsToday = events.filter(e => e.violation).length
  const pending = actions.filter(a => a.status === 'proposed')
  const active = actions.filter(a => (a.kind === 'timeout' || a.kind === 'arrest') && a.status === 'executed' && a.duration_s && Date.now() - new Date(a.executed_at ?? a.created_at).getTime() < a.duration_s * 1000)

  const act = async (args: Record<string, unknown>) => {
    if (!guideKey) { setToast('Enter the guide key first'); return }
    const { error } = await supabase.rpc('guide_act', { p_key: guideKey, ...args })
    setToast(error ? `Error: ${error.message}` : 'Sent to the officer')
    setTimeout(() => setToast(''), 3000)
  }

  const officerOnline = status?.online && status.last_poll && Date.now() - new Date(status.last_poll).getTime() < 60_000

  return (
    <div className="app">
      <header>
        <div className="brand">
          <Officer />
          <div>
          <h1>GT Minecraft Cop</h1>
          <p className="sub">Officer on duty for the GT Anywhere Friday club server. Block events, protected zones, timeouts, all live from Supabase.</p>
          </div>
        </div>
        <div className="pills">
          <span className={`pill ${officerOnline ? 'ok' : 'bad'}`}>Officer {officerOnline ? 'online' : 'offline'}</span>
          <span className="pill">Server {status?.server_state ?? 'unknown'}</span>
          <span className={`pill ${status?.enforce ? 'warn' : ''}`}>{status?.enforce ? 'Enforcing' : 'Dry run'}</span>
          <span className="pill">Last poll {ago(status?.last_poll ?? null)}</span>
        </div>
      </header>

      <div className="chase" aria-label="Animated: the Officer chases a griefer into the lockup">
        <div className="wanted">WANTED</div>
        <div className="runner griefer"><div className="sprite red" /></div>
        <div className="runner cop"><div className="sprite" /></div>
        <div className="cell"><div className="bars" /></div>
        <div className="ground" />
      </div>

      <section className="gifs" aria-label="Minecraft police clips">
        <figure>
          <video autoPlay loop muted playsInline poster="https://media.tenor.com/DHJHHL9OHiMAAAAC/looking-around-inspecting.gif" src="https://media.tenor.com/DHJHHL9OHiMAAAPo/looking-around-inspecting.mp4" />
          <figcaption>The Officer on patrol. <a href="https://tenor.com/view/looking-around-inspecting-police-where-are-you-minecraft-gif-14336059" target="_blank" rel="noreferrer">via Tenor</a></figcaption>
        </figure>
        <figure>
          <video autoPlay loop muted playsInline poster="https://media.tenor.com/53wqErXgB9YAAAAC/on-our-way-siren.gif" src="https://media.tenor.com/53wqErXgB9YAAAPo/on-our-way-siren.mp4" />
          <figcaption>Every griefer after the chase. <a href="https://tenor.com/view/on-our-way-siren-minecraft-police-gif-17059112" target="_blank" rel="noreferrer">via Tenor</a></figcaption>
        </figure>
      </section>

      {!configured && <div className="banner">Dashboard is not connected to Supabase yet. Set VITE_SUPABASE_URL and VITE_SUPABASE_KEY.</div>}

      <section className="stats">
        <div className="stat"><b>{events.length}</b><span>recent block events</span></div>
        <div className="stat"><b>{violationsToday}</b><span>in protected zones</span></div>
        <div className="stat"><b>{incidents.filter(i => i.status === 'open').length}</b><span>open incidents</span></div>
        <div className="stat"><b>{active.length}</b><span>in the lockup right now</span></div>
      </section>

      <main className="grid">
        <section className="card">
          <h2>Live block feed</h2>
          <ul className="feed">
            {events.length === 0 && <li className="muted">Waiting for the officer's first poll…</li>}
            {events.map(e => (
              <li key={e.id} className={e.violation ? 'violation' : ''}>
                <span className="t">{ago(e.happened_at)}</span>
                <b>{e.alias}</b> {e.action} <code>{e.block}</code>
                <span className="loc">{e.x},{e.y},{e.z}</span>
                {e.zone_id && <span className="zone">{zoneName[e.zone_id] ?? 'zone'}</span>}
                {e.violation && <button className="mini" onClick={() => act({ p_alias: e.alias, p_kind: 'warn', p_note: `Guide warning: ${zoneName[e.zone_id ?? ''] ?? 'protected zone'}` })}>Warn</button>}
              </li>
            ))}
          </ul>
        </section>

        <section className="card">
          <h2>Incidents</h2>
          <ul className="list">
            {incidents.length === 0 && <li className="muted">No incidents. Good day on the server.</li>}
            {incidents.map(i => (
              <li key={i.id}>
                <span className={`lvl l${i.level}`}>L{i.level}</span>
                <div><b>{i.alias}</b> in {i.zone_name ?? 'a zone'}: {i.summary}<div className="t">{ago(i.created_at)} · {i.status}</div>
                  <div className="btns">
                    <button className="ghost" onClick={() => act({ p_alias: i.alias, p_kind: 'warn', p_note: `Guide warning about ${i.zone_name ?? 'a protected zone'}` })}>Warn</button>
                    <button className="ghost" onClick={() => act({ p_alias: i.alias, p_kind: 'timeout', p_duration_s: 60, p_note: 'Guide timeout' })}>Timeout 60s</button>
                  </div>
                </div>
              </li>
            ))}
          </ul>

          <h2>Actions</h2>
          <div className="guide">
            <input type="password" placeholder="Guide key" value={guideKey} onChange={e => setGuideKey(e.target.value)} />
            {toast && <span className="toast">{toast}</span>}
          </div>
          <ul className="list">
            {actions.length === 0 && <li className="muted">Nothing proposed yet.</li>}
            {actions.map(a => (
              <li key={a.id}>
                <span className={`st ${a.status}`}>{a.status}</span>
                <div>
                  <b>{a.kind}</b>{a.duration_s ? ` ${a.duration_s}s` : ''} for <b>{a.alias}</b> <span className="t">by {a.requested_by} · {ago(a.created_at)}</span>
                  {a.result && <div className="t">{a.result}</div>}
                  {a.status === 'proposed' && (
                    <div className="btns">
                      <button onClick={() => act({ p_action_id: a.id, p_decision: 'approved' })}>Approve</button>
                      <button className="ghost" onClick={() => act({ p_action_id: a.id, p_decision: 'rejected' })}>Reject</button>
                    </div>
                  )}
                  {(a.kind === 'timeout' || a.kind === 'arrest') && a.status === 'executed' && active.some(x => x.id === a.id) && (
                    <div className="btns"><button className="ghost" onClick={() => act({ p_alias: a.alias, p_kind: 'release', p_note: 'lifted by guide' })}>Lift now</button></div>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {pending.length > 0 && <p className="muted">{pending.length} waiting for a guide.</p>}
        </section>

        <section className="card">
          <h2>World map</h2>
          <MiniMap events={events} zones={zones} />
          <div className="legend"><span><i style={{ background: '#9fb3c8' }} /> broke</span><span><i style={{ background: '#8bd450' }} /> placed</span><span><i style={{ background: '#ff5c5c' }} /> in someone else's zone</span><span><i className="dash" /> protected zone</span></div>
          <h2>Protected zones</h2>
          <ul className="list">
            {zones.map(z => (
              <li key={z.id}>
                <div><b>{z.name}</b> <span className="t">{z.world} · x {Math.min(z.x1, z.x2)}…{Math.max(z.x1, z.x2)}, z {Math.min(z.z1, z.z2)}…{Math.max(z.z1, z.z2)}</span>
                  <div className="t">{z.owner_alias ? `Owner ${z.owner_alias}` : 'Guides only'}{z.trusted_aliases.length ? ` · trusted ${z.trusted_aliases.join(', ')}` : ''}{z.note ? ` · ${z.note}` : ''}</div>
                </div>
              </li>
            ))}
          </ul>
          <h2>How the officer decides</h2>
          <ol className="rules">
            <li>Polls CoreProtect through the host panel console every few seconds.</li>
            <li>A block broken or placed inside a zone by someone who is not the owner or trusted is a violation.</li>
            <li>Normal mode: first violation in 10 minutes is a warning, second a 60 second timeout, third goes to a guide.</li>
            <li>GTA mode (tonight's demo): an invulnerable Officer spawns beside the lawbreaker and gives chase. Eight seconds later they are booked into a bedrock lockup in adventure mode, so nothing can be broken or placed, tools or not. Released automatically.</li>
            <li>Chat counts too: profanity gets the same Officer.</li>
            <li>Names are masked before they reach this page. Only the officer knows who is who.</li>
          </ol>
        </section>
      </main>
      <footer>Built during Supabase Builder Day Austin, 10 Dec 2026. <a href="https://github.com/supe-log/gt-minecraft-cop">Source</a></footer>
    </div>
  )
}
