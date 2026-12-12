-- Rueckweg zu 0134: Lese-Funktionen wieder mit den alten Signaturen (ohne
-- p_rules_version), aber mit festem Filter rules_version = 1 — NICHT 0131 wortgleich:
-- sonst laesen Seite und alter Box-Code eine vorhandene Fassung-2-Version als
-- neueste (architect 12.12.2026, A5).
-- Reihenfolge: (1) Box-Env COMP_CATALOG_FASSUNG raus; (2) jeden mit Fassung 2
-- gezaehlten Tag mit scripts/recount-comp-day.mjs in Fassung 1 nachzaehlen —
-- sonst liest die Seite danach Fassung-2-Zeilen mit dem Fassung-1-Katalog
-- (Comps fehlen, Vergleiche falsch); (3) dieses Skript. Der Code von P3 laeuft
-- vor und nach diesem Skript (p_rules_version nur mit COMP_CATALOG_READ_FASSUNG,
-- und dann mit Wiederholung ohne; marked2_days optional). Code zuruecknehmen ist
-- nicht noetig. Zaehlart-Funktionen gehen auf 0102/0107 zurueck.
-- Die Spalten model/centroids/pos werden nur entfernt, wenn es keine Version der
-- Fassung 2 gibt (sonst gingen deren Schwerpunkte verloren); Versionen der
-- Fassung 2 lassen sich wegen gezaehlter Tage nicht loeschen (FK RESTRICT, 0101).
-- Ausfuehren: node scripts/db-exec.mjs supabase/rollback/0134_tft_comp_catalog_fassung2_rollback.sql

begin;
set local lock_timeout = '5s';

drop function if exists public.get_tft_comp_catalogs(integer, text[], integer);
create function public.get_tft_comp_catalogs(p_set integer, p_patches text[])
returns table(catalog_id bigint, patch text, scope text, scope_key text, rules_version integer, hash text, built_at timestamptz, comps jsonb)
language sql
stable
as $$
  with pick as (
    select distinct on (c.patch) c.catalog_id, c.patch, c.scope, c.scope_key, c.rules_version, c.hash, c.built_at
    from public.tft_comp_catalog c
    where c.set_number = p_set and c.patch = any(p_patches) and c.rules_version = 1
    order by c.patch, (c.scope = 'day') desc, c.day desc nulls last, c.built_at desc
  )
  select p.catalog_id, p.patch, p.scope, p.scope_key, p.rules_version, p.hash, p.built_at,
         coalesce((
           select jsonb_agg(jsonb_build_object(
                    'key', e.comp_key, 'core', e.core, 'reroll', e.reroll, 'carries', e.carries,
                    'targetLevel', e.target_level, 'members', e.members, 'adopted', e.adopted, 'games', e.games,
                    'label', e.label)
                  order by e.games desc, e.comp_key collate "C")
           from public.tft_comp_catalog_entry e where e.catalog_id = p.catalog_id
         ), '[]'::jsonb)
  from pick p
$$;
revoke all on function public.get_tft_comp_catalogs(p_set integer, p_patches text[]) from public, anon, authenticated, service_role;
grant execute on function public.get_tft_comp_catalogs(p_set integer, p_patches text[]) to service_role;

drop function if exists public.get_tft_comp_catalog_window(integer, date, date, text[], integer);
create function public.get_tft_comp_catalog_window(p_set integer, p_start date, p_end date, p_patches text[] default null)
returns table(patch text, catalog_id bigint, catalog_patch text, scope text, scope_key text, rules_version integer, hash text, comps jsonb)
language sql
stable
as $$
  with lab as (
    select unnest(coalesce(p_patches, (
      select array_agg(distinct m.patch)
      from public.tft_daily_crawl_meta m
      where m.set_number = p_set and m.day between coalesce(p_start, p_end, current_date) and coalesce(p_end, current_date)
    ))) as patch
  ),
  pick as (
    select l.patch, c.catalog_id, c.patch as catalog_patch, c.scope, c.scope_key, c.rules_version, c.hash
    from lab l
    left join lateral (
      select c.*
      from public.tft_comp_catalog c
      where c.set_number = p_set and c.rules_version = 1
        and (c.scope = 'patch' or p_end is null or c.day <= p_end)
      order by (c.patch = l.patch) desc,
               (c.patch = regexp_replace(l.patch, '[a-z]$', '')) desc,
               (c.scope = 'day') desc, c.day desc nulls last, c.built_at desc, c.catalog_id desc
      limit 1
    ) c on true
  )
  select p.patch, p.catalog_id, p.catalog_patch, p.scope, p.scope_key, p.rules_version, p.hash,
         case when p.catalog_id is null then null else coalesce((
           select jsonb_agg(jsonb_build_object(
                    'key', e.comp_key, 'core', e.core, 'reroll', e.reroll, 'carries', e.carries,
                    'targetLevel', e.target_level, 'members', e.members, 'adopted', e.adopted, 'games', e.games,
                    'label', e.label)
                  order by e.games desc, e.comp_key collate "C")
           from public.tft_comp_catalog_entry e where e.catalog_id = p.catalog_id
         ), '[]'::jsonb) end
  from pick p
$$;
revoke all on function public.get_tft_comp_catalog_window(p_set integer, p_start date, p_end date, p_patches text[]) from public, anon, authenticated, service_role;
grant execute on function public.get_tft_comp_catalog_window(p_set integer, p_start date, p_end date, p_patches text[]) to service_role;

-- Zaehlart-Funktionen zurueck auf 0102/0107 (ohne Fassungen).
CREATE OR REPLACE FUNCTION public.get_tft_comp_stats_for_diff(p_regions text[], p_buckets text[], p_days integer DEFAULT 3, p_patch text DEFAULT NULL::text, p_set integer DEFAULT NULL::integer, p_min_games integer DEFAULT 30, p_end_day date DEFAULT NULL::date, p_assign text DEFAULT NULL::text, p_min_row_games integer DEFAULT NULL::integer)
 RETURNS TABLE(cluster_key text, games bigint, sum_placement bigint, top4 bigint, top1 bigint, participants bigint)
 LANGUAGE sql
 STABLE
AS $function$
  -- Zaehlart (0102): Region×Tage mit Katalog-Marker. 'catalog' = nur diese,
  -- 'classic' = alle anderen, null = alle (wie bis 0098). Eine Liste, einmal
  -- gerechnet (unkorreliert) — crawl_meta hat je Region×Tag eine Zeile je Rang.
  -- Zeilen-Grenze (0107): p_min_row_games gesetzt → Zeilen darunter zaehlen
  -- weder in den Zeilen noch im Nenner.
  with marked as (
    select m.region, m.day
    from tft_daily_crawl_meta m
    where p_assign is not null
      and m.region = any(p_regions)
      and m.day >= coalesce(p_end_day + 1, current_date) - (p_days || ' days')::interval and m.day <= coalesce(p_end_day, current_date)
      and (p_set is null or m.set_number = p_set)
    group by m.region, m.day
    having bool_or(m.catalog_id is not null)
  ),
  parts as (
    select coalesce(sum(games), 0)::bigint as total
    from tft_daily_comp_stats
    where region = any(p_regions)
      and bucket = any(p_buckets)
      and day >= coalesce(p_end_day + 1, current_date) - (p_days || ' days')::interval and day <= coalesce(p_end_day, current_date)
      and (p_patch is null or patch = p_patch)
      and (p_set is null or set_number = p_set)
      and (p_min_row_games is null or games >= p_min_row_games)
      and (p_assign is null
        or (p_assign = 'catalog' and (region, day) in (select region, day from marked))
        or (p_assign = 'classic' and (region, day) not in (select region, day from marked)))
  ),
  agg as (
    select
      f.cluster_key,
      sum(f.games)::bigint as games,
      sum(f.sum_placement)::bigint as sum_placement,
      sum(f.top4)::bigint as top4,
      sum(f.top1)::bigint as top1
    from tft_daily_comp_stats f
    where f.region = any(p_regions)
      and f.bucket = any(p_buckets)
      and f.day >= coalesce(p_end_day + 1, current_date) - (p_days || ' days')::interval and f.day <= coalesce(p_end_day, current_date)
      and (p_patch is null or f.patch = p_patch)
      and (p_set is null or f.set_number = p_set)
      and (p_min_row_games is null or f.games >= p_min_row_games)
      and (p_assign is null
        or (p_assign = 'catalog' and (f.region, f.day) in (select region, day from marked))
        or (p_assign = 'classic' and (f.region, f.day) not in (select region, day from marked)))
    group by f.cluster_key
  )
  select
    a.cluster_key,
    a.games,
    a.sum_placement,
    a.top4,
    a.top1,
    (select total from parts)
  from agg a
  where a.games >= p_min_games
$function$;
revoke all on function public.get_tft_comp_stats_for_diff(p_regions text[], p_buckets text[], p_days integer, p_patch text, p_set integer, p_min_games integer, p_end_day date, p_assign text, p_min_row_games integer) from public, anon, authenticated, service_role;
grant execute on function public.get_tft_comp_stats_for_diff(p_regions text[], p_buckets text[], p_days integer, p_patch text, p_set integer, p_min_games integer, p_end_day date, p_assign text, p_min_row_games integer) to service_role;

CREATE OR REPLACE FUNCTION public.get_tft_comp_velocity(p_regions text[], p_buckets text[], p_set integer DEFAULT NULL::integer, p_patch text DEFAULT NULL::text, p_days integer DEFAULT 3, p_shift_days integer DEFAULT 3, p_min_games integer DEFAULT 30, p_anchor_offset_days integer DEFAULT 0)
 RETURNS TABLE(cluster_key text, games_now bigint, games_prev bigint, sum_placement_now bigint, sum_placement_prev bigint, top4_now bigint, top4_prev bigint, top1_now bigint, top1_prev bigint, participants_now bigint, participants_prev bigint)
 LANGUAGE sql
 STABLE
AS $function$
  -- Zaehlart (0102): hat das neuere Fenster Katalog-Tage, zaehlen in BEIDEN
  -- Fenstern nur Katalog-Tage, sonst nur klassische — ein Vergleich ueber den
  -- Wechsel waere Schein-Bewegung (bis ±0,3 Plaetze je Comp, gemessen 20.10.2026).
  with mk as (
    select m.region, m.day, bool_or(m.catalog_id is not null) as marked
    from tft_daily_crawl_meta m
    where m.region = any(p_regions)
      and m.day > (current_date - (p_anchor_offset_days || ' days')::interval) - ((p_days + p_shift_days) || ' days')::interval
      and m.day <= (current_date - (p_anchor_offset_days || ' days')::interval)
      and (p_set is null or m.set_number = p_set)
    group by m.region, m.day
  ),
  vmode as (
    select coalesce(bool_or(marked) filter (where day > (current_date - (p_anchor_offset_days || ' days')::interval) - (p_days || ' days')::interval), false) as catalog from mk
  ),
  marked as (select region, day from mk where marked),
  totals as (
    select
      coalesce(sum(games) filter (
        where day > (current_date - (p_anchor_offset_days || ' days')::interval) - (p_days || ' days')::interval
          and day <= current_date - (p_anchor_offset_days || ' days')::interval
      ), 0)::bigint as parts_now,
      coalesce(sum(games) filter (
        where day > (current_date - (p_anchor_offset_days || ' days')::interval) - ((p_days + p_shift_days) || ' days')::interval
          and day <= (current_date - (p_anchor_offset_days || ' days')::interval) - (p_shift_days || ' days')::interval
      ), 0)::bigint as parts_prev
    from tft_daily_comp_stats
    where region = any(p_regions)
      and bucket = any(p_buckets)
      and day > (current_date - (p_anchor_offset_days || ' days')::interval) - ((p_days + p_shift_days) || ' days')::interval
      and day <= current_date - (p_anchor_offset_days || ' days')::interval
      and (p_patch is null or patch = p_patch)
      and (p_set is null or set_number = p_set)
      and (case when (select catalog from vmode) then (region, day) in (select region, day from marked)
                else (region, day) not in (select region, day from marked) end)
  ),
  agg as (
    select
      cluster_key,
      sum(games) filter (
        where day > (current_date - (p_anchor_offset_days || ' days')::interval) - (p_days || ' days')::interval
          and day <= current_date - (p_anchor_offset_days || ' days')::interval
      )::bigint as games_now,
      sum(games) filter (
        where day > (current_date - (p_anchor_offset_days || ' days')::interval) - ((p_days + p_shift_days) || ' days')::interval
          and day <= (current_date - (p_anchor_offset_days || ' days')::interval) - (p_shift_days || ' days')::interval
      )::bigint as games_prev,
      sum(sum_placement) filter (
        where day > (current_date - (p_anchor_offset_days || ' days')::interval) - (p_days || ' days')::interval
          and day <= current_date - (p_anchor_offset_days || ' days')::interval
      )::bigint as sum_placement_now,
      sum(sum_placement) filter (
        where day > (current_date - (p_anchor_offset_days || ' days')::interval) - ((p_days + p_shift_days) || ' days')::interval
          and day <= (current_date - (p_anchor_offset_days || ' days')::interval) - (p_shift_days || ' days')::interval
      )::bigint as sum_placement_prev,
      sum(top4) filter (
        where day > (current_date - (p_anchor_offset_days || ' days')::interval) - (p_days || ' days')::interval
          and day <= current_date - (p_anchor_offset_days || ' days')::interval
      )::bigint as top4_now,
      sum(top4) filter (
        where day > (current_date - (p_anchor_offset_days || ' days')::interval) - ((p_days + p_shift_days) || ' days')::interval
          and day <= (current_date - (p_anchor_offset_days || ' days')::interval) - (p_shift_days || ' days')::interval
      )::bigint as top4_prev,
      sum(top1) filter (
        where day > (current_date - (p_anchor_offset_days || ' days')::interval) - (p_days || ' days')::interval
          and day <= current_date - (p_anchor_offset_days || ' days')::interval
      )::bigint as top1_now,
      sum(top1) filter (
        where day > (current_date - (p_anchor_offset_days || ' days')::interval) - ((p_days + p_shift_days) || ' days')::interval
          and day <= (current_date - (p_anchor_offset_days || ' days')::interval) - (p_shift_days || ' days')::interval
      )::bigint as top1_prev
    from tft_daily_comp_stats
    where region = any(p_regions)
      and bucket = any(p_buckets)
      and day > (current_date - (p_anchor_offset_days || ' days')::interval) - ((p_days + p_shift_days) || ' days')::interval
      and day <= current_date - (p_anchor_offset_days || ' days')::interval
      and (p_patch is null or patch = p_patch)
      and (p_set is null or set_number = p_set)
      and (case when (select catalog from vmode) then (region, day) in (select region, day from marked)
                else (region, day) not in (select region, day from marked) end)
    group by cluster_key
  )
  select
    a.cluster_key,
    coalesce(a.games_now, 0),
    coalesce(a.games_prev, 0),
    coalesce(a.sum_placement_now, 0),
    coalesce(a.sum_placement_prev, 0),
    coalesce(a.top4_now, 0),
    coalesce(a.top4_prev, 0),
    coalesce(a.top1_now, 0),
    coalesce(a.top1_prev, 0),
    (select parts_now from totals),
    (select parts_prev from totals)
  from agg a
  where coalesce(a.games_now, 0) + coalesce(a.games_prev, 0) >= p_min_games
$function$;
revoke all on function public.get_tft_comp_velocity(p_regions text[], p_buckets text[], p_set integer, p_patch text, p_days integer, p_shift_days integer, p_min_games integer, p_anchor_offset_days integer) from public, anon, authenticated, service_role;
grant execute on function public.get_tft_comp_velocity(p_regions text[], p_buckets text[], p_set integer, p_patch text, p_days integer, p_shift_days integer, p_min_games integer, p_anchor_offset_days integer) to service_role;

drop function if exists public.get_tft_comp_marked_days(integer, text[]);
create function public.get_tft_comp_marked_days(p_set integer, p_regions text[] default null)
returns table(patch text, marked_days integer, region_days integer)
language sql
stable
as $$
  select x.patch, (count(*) filter (where x.marked))::int, count(*)::int
  from (
    select m.patch, m.region, m.day, bool_or(m.catalog_id is not null) as marked
    from public.tft_daily_crawl_meta m
    where m.set_number = p_set
      and (p_regions is null or m.region = any(p_regions))
    group by m.patch, m.region, m.day
  ) x
  group by x.patch
$$;
revoke all on function public.get_tft_comp_marked_days(p_set integer, p_regions text[]) from public, anon, authenticated, service_role;
grant execute on function public.get_tft_comp_marked_days(p_set integer, p_regions text[]) to service_role;

do $$
begin
  if exists (select 1 from public.tft_comp_catalog where rules_version <> 1) then
    raise notice 'Fassung-2-Versionen vorhanden — Spalten model/centroids/pos bleiben';
  else
    alter table public.tft_comp_catalog drop column if exists model;
    alter table public.tft_comp_catalog_entry drop column if exists centroids;
    alter table public.tft_comp_catalog_entry drop column if exists pos;
  end if;
end $$;
alter table public.tft_comp_catalog drop constraint if exists tft_comp_catalog_rules_version_check;

notify pgrst, 'reload schema';

commit;
