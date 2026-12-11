// Dev helper: send console commands and print what the server says for a few seconds.
//   npx tsx src/console.ts 'say hello' 'list'
import 'dotenv/config'
import { PanelConsole } from './panel.js'
const panel = new PanelConsole({
  url: process.env.PANEL_URL ?? 'https://panel.pebblehost.com', apiKey: process.env.PANEL_API_KEY!, serverId: process.env.PANEL_SERVER_ID!,
  onLine: l => { if (l.trim()) console.log(' |', l) }, onState: () => {},
})
await panel.connect()
await new Promise(r => setTimeout(r, 1500))
for (const c of process.argv.slice(2)) { panel.send(c); await new Promise(r => setTimeout(r, 700)) }
await new Promise(r => setTimeout(r, Number(process.env.WAIT_MS ?? 4000)))
panel.close(); process.exit(0)
