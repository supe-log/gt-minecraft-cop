-- GT Minecraft Cop schema. Written 2026-12-10 during Supabase Builder Day Austin.

create extension if not exists pgcrypto;

-- Protected zones. Owner/trusted are aliases (the ingest masks real usernames before anything lands here).
create table if not exists zones (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  name text not null,
  world text not null default 'world',
  x1 int not null, z1 int not null, x2 int not null, z2 int not null,
  y_min int not null default -64, y_max int not null default 320,
  owner_alias text,
  trusted_aliases text[] not null default '{}',
  note text
);

-- Every block change the officer saw (CoreProtect poll). Aliased player names only.
create table if not exists block_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  happened_at timestamptz not null,
  alias text not null,
  action text not null,            -- broke | placed | removed | added | clicked | killed
  block text not null,
  x int not null, y int not null, z int not null,
  world text not null default 'world',
  zone_id uuid references zones(id),
  violation boolean not null default false,
  dedupe_key text unique
);

-- A violation the officer decided on.
create table if not exists incidents (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  alias text not null,
  zone_id uuid references zones(id),
  zone_name text,
  level int not null default 1,     -- 1 warn, 2 short timeout, 3 guide review
  summary text not null,
  event_ids bigint[] not null default '{}',
  status text not null default 'open'   -- open | resolved
);

-- What the officer proposes or a guide requests. The officer executes approved rows.
create table if not exists actions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  incident_id uuid references incidents(id),
  alias text not null,
  kind text not null,               -- warn | timeout | release
  duration_s int,
  status text not null default 'proposed',  -- proposed | approved | executed | rejected | failed
  requested_by text not null default 'officer',
  note text,
  executed_at timestamptz,
  result text
);

-- Only the service role reads this: alias -> real Minecraft username.
create table if not exists player_map (
  alias text primary key,
  username text not null unique,
  first_seen timestamptz not null default now()
);

-- Officer status heartbeat + guide key.
create table if not exists settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

create table if not exists officer_status (
  id int primary key default 1,
  online boolean not null default false,
  server_state text,
  last_poll timestamptz,
  enforce boolean not null default false,
  updated_at timestamptz not null default now()
);
insert into officer_status (id) values (1) on conflict do nothing;

-- RLS: the public dashboard may read aliased data and the officer status; nothing else.
alter table zones enable row level security;
alter table block_events enable row level security;
alter table incidents enable row level security;
alter table actions enable row level security;
alter table player_map enable row level security;
alter table settings enable row level security;
alter table officer_status enable row level security;

create policy "public read zones" on zones for select to anon, authenticated using (true);
create policy "public read events" on block_events for select to anon, authenticated using (true);
create policy "public read incidents" on incidents for select to anon, authenticated using (true);
create policy "public read actions" on actions for select to anon, authenticated using (true);
create policy "public read status" on officer_status for select to anon, authenticated using (true);
-- player_map and settings: no policies, so only the service role can read them.

-- Guide approval goes through a function that checks the guide key in settings.
create or replace function guide_act(p_key text, p_action_id uuid default null, p_decision text default 'approved',
                                     p_alias text default null, p_kind text default null, p_duration_s int default null, p_note text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not exists (select 1 from settings where key = 'guide_key' and value = p_key) then
    raise exception 'bad guide key';
  end if;
  if p_action_id is not null then
    update actions set status = p_decision, note = coalesce(p_note, note) where id = p_action_id and status = 'proposed'
      returning id into v_id;
    return v_id;
  end if;
  insert into actions (alias, kind, duration_s, status, requested_by, note)
    values (p_alias, p_kind, p_duration_s, 'approved', 'guide', p_note) returning id into v_id;
  return v_id;
end $$;
grant execute on function guide_act to anon, authenticated;

-- Realtime on the tables the dashboard watches.
do $$ begin
  alter publication supabase_realtime add table block_events;
  alter publication supabase_realtime add table incidents;
  alter publication supabase_realtime add table actions;
  alter publication supabase_realtime add table officer_status;
exception when duplicate_object then null; end $$;

-- Seed: one protected zone around spawn so the demo has something to guard.
insert into zones (name, x1, z1, x2, z2, owner_alias, note)
values ('Spawn plaza', -40, -40, 40, 40, null, 'Nobody builds or breaks here except guides')
on conflict do nothing;
