// Parses CoreProtect lookup output as it appears in the server console.
// Example lines (after ANSI stripping, with #verbose):
//   [CoreProtect] 0.05/m ago - Steve broke #stone.
//   [CoreProtect]              ^ (12,64,-7/world)
export type CPEvent = { player: string; action: string; block: string; x: number; y: number; z: number; world: string; happenedAt: Date }

// "6.30/d ago - NeonDerp broke sandstone."  /  "0.12/m ago + prinprinhanhan placed oak_planks."
const AGO = /(\d+(?:\.\d+)?)\/(s|m|h|d) ago\s*[-+]\s*(\S+)\s+(broke|placed|removed|added|clicked|killed|picked up|dropped|deposited|withdrew|used|interacted with)\s+(?:#?)(\S+?)\.?$/i
// "^ (x-130/y58/z427/world)"  or older "(x,y,z/world)"
const LOC = /\(\s*x?(-?\d+)\s*[,/]\s*y?(-?\d+)\s*[,/]\s*z?(-?\d+)\s*\/\s*([^)]+?)\s*\)/

export class CPParser {
  private pending: Omit<CPEvent, 'x' | 'y' | 'z' | 'world'> | null = null
  constructor(private emit: (e: CPEvent) => void) {}

  feed(rawLine: string) {
    const line = rawLine.replace(/^.*?\]:?\s*(\[CoreProtect\]\s*)?/, '').trim() // strip timestamp/thread prefix and tag
    const m = AGO.exec(line)
    if (m) {
      const n = parseFloat(m[1]); const unit = m[2]
      const secs = unit === 's' ? n : unit === 'm' ? n * 60 : unit === 'h' ? n * 3600 : n * 86400
      this.pending = { player: m[3], action: m[4].toLowerCase(), block: m[5].toLowerCase(), happenedAt: new Date(Date.now() - secs * 1000) }
      const loc = LOC.exec(line) // some versions put the location on the same line
      if (loc) this.flush(loc)
      return
    }
    const loc = LOC.exec(line)
    if (loc && this.pending) this.flush(loc)
  }

  private flush(loc: RegExpExecArray) {
    if (!this.pending) return
    this.emit({ ...this.pending, x: +loc[1], y: +loc[2], z: +loc[3], world: loc[4] })
    this.pending = null
  }
}
