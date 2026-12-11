// GTA mode: an invulnerable "Officer" chases the lawbreaker, then they get a short stay in the lockup.
import type { PanelConsole } from './panel.js'

const num = (k: string, d: number) => Number(process.env[k] ?? d)
export const PRISON = { x: num('PRISON_X', 2000), y: num('PRISON_Y', 150), z: num('PRISON_Z', 2000) }
const CHASE_SECONDS = num('CHASE_SECONDS', 8)

const officerNbt = `{Invulnerable:1b,PersistenceRequired:1b,CustomName:"Officer",CustomNameVisible:1b,Tags:["gtcop"],CanPickUpLoot:0b,IsBaby:0b,` +
  `attributes:[{id:"minecraft:movement_speed",base:0.42},{id:"minecraft:attack_damage",base:0},{id:"minecraft:follow_range",base:64}],` +
  `equipment:{head:{id:"minecraft:leather_helmet",count:1,components:{"minecraft:dyed_color":1655231}},chest:{id:"minecraft:leather_chestplate",count:1,components:{"minecraft:dyed_color":1655231}},legs:{id:"minecraft:leather_leggings",count:1,components:{"minecraft:dyed_color":1973790}},feet:{id:"minecraft:leather_boots",count:1,components:{"minecraft:dyed_color":1973790}}}}`

export class Jail {
  private saved = new Map<string, { x: number; y: number; z: number }>()
  private timers = new Map<string, NodeJS.Timeout>()
  constructor(private panel: PanelConsole, private tell: (u: string, t: string) => void) {}

  /** Idempotent: a see-through cell. Bedrock floor and roof, iron bars on all four sides, a lit yard, kept loaded. */
  build() {
    const { x, y, z } = PRISON; const p = this.panel
    p.send(`forceload add ${x - 10} ${z - 10} ${x + 10} ${z + 10}`)
    p.send(`fill ${x - 7} ${y - 1} ${z - 7} ${x + 7} ${y - 1} ${z + 7} minecraft:bedrock`)                  // yard floor
    p.send(`fill ${x - 7} ${y} ${z - 7} ${x + 7} ${y + 1} ${z + 7} minecraft:iron_bars hollow`)           // yard fence
    p.send(`fill ${x - 7} ${y} ${z - 7} ${x + 7} ${y} ${z + 7} minecraft:air replace minecraft:iron_bars`) // keep yard walkable inside the fence line
    p.send(`fill ${x - 7} ${y} ${z - 7} ${x + 7} ${y + 1} ${z + 7} minecraft:iron_bars hollow`)
    p.send(`fill ${x - 3} ${y} ${z - 3} ${x + 3} ${y + 4} ${z + 3} minecraft:bedrock hollow`)             // cell shell
    p.send(`fill ${x - 3} ${y + 1} ${z - 3} ${x + 3} ${y + 3} ${z + 3} minecraft:iron_bars replace minecraft:bedrock`) // walls become bars
    p.send(`fill ${x - 2} ${y + 1} ${z - 2} ${x + 2} ${y + 3} ${z + 2} minecraft:air`)                    // clear inside
    p.send(`setblock ${x} ${y + 4} ${z} minecraft:glowstone`)
    p.send(`setblock ${x} ${y} ${z} minecraft:sea_lantern`)
    p.send(`setblock ${x - 2} ${y + 1} ${z - 2} minecraft:red_bed[facing=east]`)
    for (const [dx, dz] of [[-7, -7], [7, -7], [-7, 7], [7, 7]]) p.send(`setblock ${x + dx} ${y + 2} ${z + dz} minecraft:lantern`)
  }

  /** Hear a console line; used to capture the lawbreaker's position before the arrest. */
  hear(line: string) {
    const m = /\]: (\S+) has the following entity data: \[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/.exec(line)
    if (m) this.saved.set(m[1], { x: +m[2], y: +m[3], z: +m[4] })
  }

  /** Summon the officer beside the player and let the chase begin. Then book them. */
  arrest(username: string, seconds: number, reason: string, onDone?: () => void) {
    const p = this.panel
    p.send(`data get entity ${username} Pos`)
    p.send(`kill @e[type=minecraft:husk,tag=gtcop]`)
    p.send(`execute at ${username} run summon minecraft:husk ~6 ~ ~6 ${officerNbt}`)
    p.send(`title ${username} times 5 40 10`)
    p.send(`title ${username} subtitle {"text":"${esc(reason)}","color":"yellow"}`)
    p.send(`title ${username} title {"text":"WANTED","color":"red","bold":true}`)
    p.send(`playsound minecraft:entity.ender_dragon.growl master ${username}`)
    this.tell(username, `Stop right there! ${reason}`)
    clearTimeout(this.timers.get(username))
    this.timers.set(username, setTimeout(() => this.book(username, seconds, onDone), CHASE_SECONDS * 1000))
  }

  private book(username: string, seconds: number, onDone?: () => void) {
    const { x, y, z } = PRISON; const p = this.panel
    p.send(`gamemode adventure ${username}`)                                  // no breaking, no placing, tools or not
    p.send(`tp ${username} ${x} ${y + 1} ${z} 180 0`)
    p.send(`effect give ${username} minecraft:slowness 3 2 true`)
    p.send(`tp @e[type=minecraft:husk,tag=gtcop] ${x} ${y} ${z + 6}`)         // officer stands guard at the fence
    p.send(`data merge entity @e[type=minecraft:husk,tag=gtcop,limit=1] {NoAI:1b}`)
    p.send(`title ${username} title {"text":"BUSTED","color":"red","bold":true}`)
    p.send(`title ${username} subtitle {"text":"${seconds} seconds in the GT lockup","color":"gold"}`)
    p.send(`playsound minecraft:block.anvil.land master ${username}`)
    this.tell(username, `You're in the lockup for ${seconds} seconds. Think about what you did.`)
    this.timers.set(username, setTimeout(() => { this.release(username, 'time served'); onDone?.() }, seconds * 1000))
  }

  release(username: string, why: string) {
    const p = this.panel
    clearTimeout(this.timers.get(username)); this.timers.delete(username)
    const back = this.saved.get(username)
    p.send(`gamemode survival ${username}`)
    if (back) p.send(`tp ${username} ${back.x.toFixed(1)} ${back.y.toFixed(1)} ${back.z.toFixed(1)}`)
    else p.send(`execute in minecraft:overworld run tp ${username} 0 100 0`)
    p.send(`kill @e[type=minecraft:husk,tag=gtcop]`)
    p.send(`title ${username} title {"text":"RELEASED","color":"green"}`)
    this.tell(username, `You're free. ${why}. Build kind.`)
  }
}

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
