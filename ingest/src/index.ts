import 'dotenv/config'
import { createClient } from '@supabase/supabase-js'
import { createHash } from 'node:crypto'
import { PanelConsole } from './panel.js'
import { CPParser, type CPEvent } from './coreprotect.js'
import { Jail, PRISON } from './arrest.js'

const env = (k: string, d?: string) => { const v = process.env[k] ?? d; if (v === undefined) throw new Error(`missing env ${k}`); return v }
const SUPABASE_URL = env('SUPABASE_URL'); const SUPABASE_KEY = env('SUPABASE_SERVICE_KEY')
const PANEL_URL = env('PANEL_URL', 'https://panel.pebblehost.com'); const PANEL_KEY = env('PANEL_API_KEY'); const SERVER_ID = env('PANEL_SERVER_ID')
const POLL = Number(env('POLL_SECONDS', '10')); const ENFORCE = env('ENFORCE', 'false') === 'true'
const MASK_SALT = env('MASK_SALT', 'builder-day-austin')
const DEMO = env('DEMO', 'false') === 'true'          // GTA mode: every violation = chase + lockup, no guide needed
const JAIL_SECONDS = Number(env('JAIL_SECONDS', '60'))
const BAD_WORDS = env('BAD_WORDS', 'damn,hell,crap,stupid,idiot,dumb,shut up,hate you,kill you,noob,sucks,wtf,stfu,omg,fuck,shit,bitch,ass,dick').split(',').map(w => w.trim().toLowerCase()).filter(Boolean)
const WINDOW_MS = 10 * 60 * 1000

const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false } })

type Zone = { id: string; name: string; world: string; x1: number; z1: number; x2: number; z2: number; y_min: number; y_max: number; owner_alias: string | null; trusted_aliases: string[] }
let zones: Zone[] = []
const aliasOf = new Map<string, string>()   // username -> alias
const userOf = new Map<string, string>()    // alias -> username
const recent = new Map<string, number>()    // dedupe key -> ts
const strikes = new Map<string, number[]>() // alias -> violation timestamps
let serverState = 'unknown'
const players = new Set<string>()           // usernames CoreProtect is asked about (whitelist + ops + anyone seen joining)

async function loadPlayers() {
  for (const f of ['/whitelist.json', '/ops.json']) {
    try { for (const e of JSON.parse(await panel.fileContents(f)) as { name: string }[]) if (e.name) players.add(e.name) } catch (e) { console.error('[players]', f, (e as Error).message) }
  }
  console.log(`[players] watching ${players.size} names`)
}
const userFilter = () => players.size ? `u:${[...players].join(',')}` : 'r:#global'
const backfillCmd = () => `co lookup t:${env('BACKFILL', '30d')} a:block ${userFilter()} #verbose`
let retryTimer: NodeJS.Timeout | undefined
// CoreProtect refuses the whole lookup if one name is unknown to it. Drop the name and ask again.
function unknownUser(name: string) {
  const real = [...players].find(p => p.toLowerCase() === name.toLowerCase())
  if (!real || !players.delete(real)) return
  console.log('[players] CoreProtect has never seen', name, '- dropped')
  clearTimeout(retryTimer)
  retryTimer = setTimeout(() => { panel.send(backfillCmd()); setTimeout(() => panel.send('co l 1:50'), 1500) }, 800)
}

function alias(username: string) {
  const hit = aliasOf.get(username); if (hit) return hit
  const h = createHash('sha256').update(MASK_SALT + ':' + username.toLowerCase()).digest('hex').slice(0, 4).toUpperCase()
  const a = `Builder-${h}`; aliasOf.set(username, a); userOf.set(a, username)
  sb.from('player_map').upsert({ alias: a, username }, { onConflict: 'alias' }).then(({ error }) => error && console.error('[map]', error.message))
  return a
}

function zoneFor(e: CPEvent) {
  return zones.find(z => z.world === e.world && e.x >= Math.min(z.x1, z.x2) && e.x <= Math.max(z.x1, z.x2) && e.z >= Math.min(z.z1, z.z2) && e.z <= Math.max(z.z1, z.z2) && e.y >= z.y_min && e.y <= z.y_max) ?? null
}

async function loadZones() {
  const { data, error } = await sb.from('zones').select('*')
  if (error) console.error('[zones]', error.message); else zones = data as Zone[]
}

async function heartbeat(online: boolean) {
  await sb.from('officer_status').update({ online, server_state: serverState, last_poll: new Date().toISOString(), enforce: ENFORCE, updated_at: new Date().toISOString() }).eq('id', 1)
}

const panel = new PanelConsole({
  url: PANEL_URL, apiKey: PANEL_KEY, serverId: SERVER_ID,
  onState: s => { if (s !== serverState) { serverState = s; console.log('[server]', s); heartbeat(true) } },
  onLine: line => {
    parser.feed(line)
    const j = /\]: (\S+) joined the game/.exec(line); if (j && !players.has(j[1])) { players.add(j[1]); console.log('[players] +', j[1]) }
    const nf = /User "([^"]+)" not found/.exec(line); if (nf) unknownUser(nf[1])
    jail.hear(line)
    const c = /\]: (?:\[Not Secure\] )?<([^>]+)> (.*)$/.exec(line); if (c) void onChat(c[1], c[2])
    if (process.env.ECHO_CONSOLE !== '1' && /Unknown or incomplete command|Expected|Incorrect argument|not loaded|No entity was found|Cannot invoke/.test(line)) console.log('  !', line)
    if (process.env.ECHO_CONSOLE) console.log('  |', line)
  },
})

const tell = (username: string, text: string) => panel.send(`tellraw ${username} {"text":"[Officer] ${text.replace(/"/g, '\\"')}","color":"gold"}`)
const jail = new Jail(panel, tell)

// Chat: profanity is a violation too. Console shows `<Name> message` (sometimes prefixed with [Not Secure]).
async function onChat(username: string, message: string) {
  const lower = ` ${message.toLowerCase()} `
  const hit = BAD_WORDS.find(w => lower.includes(` ${w} `) || lower.includes(` ${w},`) || lower.includes(` ${w}.`) || lower.includes(` ${w}!`))
  if (!hit) return
  const a = alias(username)
  const { data: inc } = await sb.from('incidents').insert({ alias: a, zone_name: 'chat', level: DEMO ? 2 : 1, summary: `language in chat ("${hit}")` }).select('id').single()
  if (DEMO) await propose(inc?.id as string, a, 'arrest', JAIL_SECONDS, `Watch your language in the GT town.`, true)
  else await propose(inc?.id as string, a, 'warn', null, `Please keep chat kind.`, ENFORCE)
}

async function onEvent(e: CPEvent) {
  const a = alias(e.player)
  // CoreProtect reports relative times ("6.30/d ago"), so old events drift between polls. Key old ones without time.
  // The key is public (dashboard reads it), so it carries the alias, never the username.
  const ageMs = Date.now() - e.happenedAt.getTime()
  const key = `${a}|${e.action}|${e.block}|${e.x},${e.y},${e.z}|${ageMs > 600_000 ? 'hist' : Math.round(e.happenedAt.getTime() / 15000)}`
  const now = Date.now()
  for (const [k, t] of recent) if (now - t > 120_000) recent.delete(k)
  if (recent.has(key)) return
  recent.set(key, now)

  const z = zoneFor(e)
  const editing = ['broke', 'placed', 'removed', 'added'].includes(e.action)   // removed/added = took from / put in a chest
  const violation = Boolean(z && editing && z.owner_alias !== a && !z.trusted_aliases.includes(a))

  const { data: ev, error } = await sb.from('block_events').insert({
    happened_at: e.happenedAt.toISOString(), alias: a, action: e.action, block: e.block, x: e.x, y: e.y, z: e.z, world: e.world,
    zone_id: z?.id ?? null, violation, dedupe_key: key,
  }).select('id').single()
  if (error) { if (!error.message.includes('duplicate')) console.error('[event]', error.message); return }
  console.log(`[event] ${a} ${e.action} ${e.block} @ ${e.x},${e.y},${e.z}${z ? ` in ${z.name}` : ''}${violation ? '  VIOLATION' : ''}`)
  // Only live events escalate. Backfilled history is recorded and flagged, never punished.
  if (violation && z && Date.now() - e.happenedAt.getTime() < 120_000) await escalate(a, e, z, ev!.id as number)
}

async function escalate(a: string, e: CPEvent, z: Zone, eventId: number) {
  const now = Date.now()
  const list = (strikes.get(a) ?? []).filter(t => now - t < WINDOW_MS); list.push(now); strikes.set(a, list)
  const level = Math.min(3, list.length)
  const username = userOf.get(a) ?? a
  const summary = `${e.action} ${e.block} at ${e.x},${e.y},${e.z} (${level === 1 ? 'first' : level === 2 ? 'second' : `${list.length}th`} time in 10 min)`
  const { data: inc } = await sb.from('incidents').insert({ alias: a, zone_id: z.id, zone_name: z.name, level, summary, event_ids: [eventId] }).select('id').single()
  const incidentId = inc?.id as string | undefined

  if (DEMO) {
    await propose(incidentId, a, 'arrest', JAIL_SECONDS, `${e.action === 'removed' ? 'Stealing from' : 'Wrecking'} ${z.name} is a crime in the GT town.`, true)
  } else if (level === 1) {
    await propose(incidentId, a, 'warn', null, `Please leave ${z.name} alone. It belongs to ${z.owner_alias ?? 'the guides'}.`, ENFORCE)
  } else if (level === 2) {
    await propose(incidentId, a, 'timeout', 60, `Second time in ${z.name}. 60 second timeout.`, ENFORCE)
  } else {
    await propose(incidentId, a, 'timeout', 300, `Repeated griefing in ${z.name}. Needs a guide.`, false)
  }
  void username
}

async function propose(incidentId: string | undefined, a: string, kind: string, duration: number | null, note: string, autoApprove: boolean) {
  const { data, error } = await sb.from('actions').insert({ incident_id: incidentId ?? null, alias: a, kind, duration_s: duration, status: autoApprove ? 'approved' : 'proposed', requested_by: 'officer', note }).select('*').single()
  if (error) { console.error('[action]', error.message); return }
  if (autoApprove) await execute(data)
}

const timeouts = new Map<string, NodeJS.Timeout>()

async function execute(action: { id: string; alias: string; kind: string; duration_s: number | null; note: string | null }) {
  const username = userOf.get(action.alias)
  if (!username) { await sb.from('actions').update({ status: 'failed', result: 'unknown alias' }).eq('id', action.id); return }
  let result = ''
  if (action.kind === 'warn') {
    tell(username, action.note ?? 'Warning.'); result = `warned ${action.alias}`
  } else if (action.kind === 'timeout') {
    const secs = action.duration_s ?? 60
    panel.send(`gamemode spectator ${username}`); tell(username, `${action.note ?? 'Timeout.'} Back in ${secs} seconds.`)
    clearTimeout(timeouts.get(action.alias))
    timeouts.set(action.alias, setTimeout(() => release(action.alias, 'timeout ended'), secs * 1000))
    result = `spectator for ${secs}s`
  } else if (action.kind === 'arrest') {
    const secs = action.duration_s ?? JAIL_SECONDS
    jail.arrest(username, secs, action.note ?? 'You broke the law.')
    result = `officer dispatched, ${secs}s in the lockup`
  } else if (action.kind === 'release') {
    jail.release(username, action.note ?? 'released by guide'); await release(action.alias, action.note ?? 'released by guide'); result = 'released'
  } else { result = `unknown kind ${action.kind}` }
  await sb.from('actions').update({ status: 'executed', executed_at: new Date().toISOString(), result }).eq('id', action.id)
  console.log(`[action] ${action.kind} ${action.alias}: ${result}`)
}

async function release(a: string, why: string) {
  const username = userOf.get(a); if (!username) return
  clearTimeout(timeouts.get(a)); timeouts.delete(a)
  panel.send(`gamemode survival ${username}`); tell(username, `You're back. ${why}. Build kind.`)
}

const parser = new CPParser(onEvent)

async function poll() {
  if (serverState && serverState !== 'running' && serverState !== 'unknown') { await heartbeat(true); return }
  panel.send(`co lookup t:${POLL + 5}s a:block ${userFilter()} #verbose`)
  setTimeout(() => panel.send('co l 1:50'), 1000)
  setTimeout(() => panel.send(`co lookup t:${POLL + 5}s a:-container ${userFilter()} #verbose`), 2000)
  setTimeout(() => panel.send('co l 1:50'), 3000)
  await heartbeat(true)
}

async function main() {
  console.log(`[officer] starting. enforce=${ENFORCE} demo=${DEMO} poll=${POLL}s server=${SERVER_ID}`)
  await loadZones(); setInterval(loadZones, 60_000)
  await panel.connect()
  await loadPlayers(); setInterval(loadPlayers, 300_000)
  if (DEMO) setTimeout(() => { jail.build(); console.log('[jail] built at', PRISON) }, 2500)
  // Guide-approved actions arrive over Realtime.
  sb.channel('officer-actions')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'actions' }, async p => {
      const row = p.new as { id: string; alias: string; kind: string; duration_s: number | null; note: string | null; status: string; requested_by: string }
      if (row.status === 'approved' && (p.eventType === 'UPDATE' || row.requested_by === 'guide')) {
        if (!userOf.has(row.alias)) { // cold start: resolve from player_map
          const { data } = await sb.from('player_map').select('username').eq('alias', row.alias).maybeSingle()
          if (data) { userOf.set(row.alias, data.username); aliasOf.set(data.username, row.alias) }
        }
        await execute(row)
      }
    }).subscribe(s => console.log('[realtime]', s))
  // Warm the alias map so guide actions work for players seen before a restart.
  const { data: map } = await sb.from('player_map').select('alias, username')
  for (const m of map ?? []) { aliasOf.set(m.username, m.alias); userOf.set(m.alias, m.username) }
  // Backfill: show the last 30 days of block changes so the dashboard is not empty between sessions.
  setTimeout(() => { panel.send(backfillCmd()); [1, 2, 3, 4].forEach(p => setTimeout(() => panel.send(`co l ${p}:50`), p * 1500)) }, 3000)
  setTimeout(poll, 12000); setInterval(poll, POLL * 1000)
  process.on('SIGINT', async () => { await heartbeat(false); panel.close(); process.exit(0) })
}
main().catch(e => { console.error(e); process.exit(1) })
