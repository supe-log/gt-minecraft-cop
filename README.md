# GT Minecraft Cop

A staff-facing "officer on duty" for a kids' Minecraft club server.

It watches the real server's console through the host panel, polls CoreProtect for block changes,
checks them against protected zones stored in Supabase, writes every incident to Postgres, and
streams them to a live guide dashboard over Supabase Realtime. Guides approve or lift timeouts
from the dashboard; the officer carries them out as console commands.

Built solo during Supabase Builder Day Austin, 10 Dec 2026.

## Parts
- `web/` dashboard (Vite + React + supabase-js, Realtime)
- `ingest/` the officer: panel console websocket + CoreProtect poller + escalation ladder
- `supabase/` schema

## Safety rules baked in
- Event-driven only. The officer acts on block events, never on conversations with players.
- Public dashboard shows masked usernames through a Postgres view. Real usernames stay behind RLS.
- Dry-run by default. `ENFORCE=true` turns on short, reversible timeouts (spectator mode); anything stronger waits for a guide.
