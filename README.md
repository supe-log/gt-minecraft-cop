# GT Minecraft Cop

A staff-facing "officer on duty" for a kids' Minecraft club server.

It watches the real server's console through the host panel, polls CoreProtect for block changes,
checks them against protected zones stored in Supabase, writes every incident to Postgres, and
streams them to a live guide dashboard over Supabase Realtime. Guides approve or lift timeouts
from the dashboard; the officer carries them out as console commands.

Built solo during Supabase Builder Day Austin, 10 Dec 2026.

## Snapshots
![Live dashboard during Builder Day Austin](docs/dashboard-2026-12-10.jpg)
Live dashboard at 19:50 CT: 198 real block events from the club server under masked names, 16 edits flagged inside a claimed build, the Officer online and enforcing, and the top-down world map with protected zones.

## Parts
- `web/` dashboard (Vite + React + supabase-js, Realtime)
- `ingest/` the officer: panel console websocket + CoreProtect poller + escalation ladder
- `supabase/` schema

## Safety rules baked in
- Event-driven only. The officer acts on block events, never on conversations with players.
- Public dashboard shows masked usernames through a Postgres view. Real usernames stay behind RLS.
- Dry-run by default. `ENFORCE=true` turns on short, reversible timeouts (spectator mode); anything stronger waits for a guide.

## How it works
```
PebbleHost panel console (websocket) --> ingest/ "officer" --> Supabase Postgres (block_events, incidents, actions)
        ^   console commands                                        |  Realtime
        |   tellraw / gamemode spectator / gamemode survival         v
        +------------------------------------------------- web/ guide dashboard (approve, reject, lift)
```
1. The officer asks CoreProtect for the last few seconds of block changes (`co lookup t:15s a:block #verbose`) and parses the console reply.
2. Each change is written to `block_events` under a masked alias (`Builder-7F3A`). The alias to username map lives in `player_map`, readable only by the service role.
3. A change inside a protected zone by someone who is not the owner or trusted is a violation. Strikes in a rolling 10 minute window pick the level: warn, 60 s spectator timeout, guide review.
4. In dry run the officer only proposes. With `ENFORCE=true` it executes levels 1 and 2 itself. Level 3 always waits for a guide.
5. Guides act from the dashboard through a Postgres function (`guide_act`) that checks a guide key stored in `settings`. The officer picks approved rows up over Realtime and runs the console commands.

## Run it
```
# database
psql "$SUPABASE_DB_URL" -f supabase/schema.sql
# officer (needs a panel API key from the host's Account > API page)
cd ingest && cp .env.example .env && npm i && npm run dev
# dashboard
cd web && cp .env.example .env && npm i && npm run dev
```
Live dashboard: https://gt-minecraft-cop.vercel.app
