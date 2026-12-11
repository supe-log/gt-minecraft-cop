// Talks to the host's Pterodactyl-style game panel: console websocket in, commands out.
import WebSocket from 'ws'

export type PanelOpts = { url: string; apiKey: string; serverId: string; onLine: (line: string) => void; onState: (s: string) => void }

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g

export class PanelConsole {
  private ws: WebSocket | null = null
  private closed = false
  constructor(private o: PanelOpts) {}

  private async creds() {
    const r = await fetch(`${this.o.url}/api/client/servers/${this.o.serverId}/websocket`, {
      headers: { Authorization: `Bearer ${this.o.apiKey}`, Accept: 'application/json' },
    })
    if (!r.ok) throw new Error(`panel websocket creds ${r.status}: ${await r.text()}`)
    const j = (await r.json()) as { data: { token: string; socket: string } }
    return j.data
  }

  async connect() {
    const { token, socket } = await this.creds()
    const ws = new WebSocket(socket, { headers: { Origin: this.o.url } })
    this.ws = ws
    ws.on('open', () => ws.send(JSON.stringify({ event: 'auth', args: [token] })))
    ws.on('message', async (buf) => {
      let msg: { event: string; args?: string[] }
      try { msg = JSON.parse(buf.toString()) } catch { return }
      switch (msg.event) {
        case 'auth success': ws.send(JSON.stringify({ event: 'send logs', args: [null] })); ws.send(JSON.stringify({ event: 'send stats', args: [null] })); break
        case 'console output': for (const raw of msg.args ?? []) for (const line of raw.split('\n')) this.o.onLine(line.replace(ANSI, '').trimEnd()); break
        case 'status': this.o.onState(msg.args?.[0] ?? 'unknown'); break
        case 'stats': try { const s = JSON.parse(msg.args?.[0] ?? '{}'); if (s.state) this.o.onState(s.state) } catch {} break
        case 'token expiring': case 'token expired': { const c = await this.creds().catch(() => null); if (c) ws.send(JSON.stringify({ event: 'auth', args: [c.token] })); break }
        case 'jwt error': console.error('[panel] jwt error', msg.args); break
      }
    })
    ws.on('close', () => { if (!this.closed) setTimeout(() => this.connect().catch(e => console.error('[panel] reconnect failed', e.message)), 3000) })
    ws.on('error', (e) => console.error('[panel] ws error', e.message))
  }

  async fileContents(path: string): Promise<string> {
    const r = await fetch(`${this.o.url}/api/client/servers/${this.o.serverId}/files/contents?file=${encodeURIComponent(path)}`, {
      headers: { Authorization: `Bearer ${this.o.apiKey}`, Accept: 'application/json' },
    })
    if (!r.ok) throw new Error(`file ${path}: ${r.status}`)
    return r.text()
  }

  send(command: string) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ event: 'send command', args: [command] }))
    else console.warn('[panel] not connected, dropped:', command)
  }

  close() { this.closed = true; this.ws?.close() }
}
