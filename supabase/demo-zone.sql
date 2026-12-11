-- Run after the officer's first backfill. Claims a real build for its builder and
-- re-flags historical edits inside it by anyone else. Historical violations are recorded, never punished.
with z as (
  insert into zones (name, x1, z1, x2, z2, y_min, y_max, owner_alias, note)
  values ('Builder-997E''s treehouse', 88, 292, 112, 316, 60, 140, 'Builder-997E', 'Claimed build. Only the owner edits here.')
  returning id, owner_alias, x1, z1, x2, z2, y_min, y_max
), upd as (
  update block_events e set zone_id = z.id, violation = (e.alias <> z.owner_alias)
  from z where e.world = 'world' and e.x between z.x1 and z.x2 and e.z between z.z1 and z.z2 and e.y between z.y_min and z.y_max
  returning e.id, e.alias, e.violation
)
insert into incidents (alias, zone_id, zone_name, level, summary, event_ids, status)
select u.alias, (select id from z), 'Builder-997E''s treehouse', 1,
       'backfill: ' || count(*) || ' blocks broken inside the claim (historical, not punished)', array_agg(u.id), 'open'
from upd u where u.violation group by u.alias;
