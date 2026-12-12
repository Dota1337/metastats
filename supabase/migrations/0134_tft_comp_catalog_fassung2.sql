-- Katalog-Fassung 2: Comps nach dem MetaTFT-Verfahren (User 12.12.2026, Plan
-- .claude/plan-current.md „P2 Feinplan“). Eine Version der Fassung 2 traegt die
-- typischen Bretter (Schwerpunkte), nach denen der Sammler jedes Brett zuordnet.
--
-- Nur Neues:
--   * tft_comp_catalog.model jsonb       — Spalten des Fingerabdrucks + Startwert (nur Fassung 2)
--   * tft_comp_catalog_entry.centroids jsonb — gerundete Teil-Schwerpunkte je Comp (nur Fassung 2)
--   * tft_comp_catalog_entry.pos int     — Bau-Reihenfolge (bei gleichem Abstand gewinnt die fruehere Comp)
--   * die beiden Lese-Funktionen bekommen p_rules_version. get_tft_comp_catalogs
--     (nur der Fassung-1-Bau) Standard 1. get_tft_comp_catalog_window (Seite)
--     Standard null = Fassung aus den Daten (P3, Weg A): Katalog des neuesten
--     gezaehlten Tags im Fenster, sonst neuester Katalog bis Fensterende, sonst 1.
--     Die alte Signatur wird geloescht statt ueberladen — sonst antwortet
--     PostgREST auf den Aufruf mit 4 benannten Parametern PGRST203 (0095/0098).
--   * Zaehlart je Fassung (P3, Z1): get_tft_comp_stats_for_diff kennt 'catalog2',
--     get_tft_comp_velocity vergleicht nur Tage derselben Fassung,
--     get_tft_comp_marked_days liefert marked2_days.
-- Ohne Fassung-2-Version schreibt und liest alles wie vorher; der Box-Code
-- liest die neuen Spalten ueber to_jsonb und laeuft vor und nach dieser Migration.
-- Reihenfolge: Code (Vercel + Box) darf vorher live sein — er ruft
-- p_rules_version nur mit COMP_CATALOG_READ_FASSUNG und liest marked2_days als
-- optional. Rueckweg siehe Rollback-Datei.
-- Ausfuehren: node scripts/db-exec.mjs supabase/migrations/0134_tft_comp_catalog_fassung2.sql
-- Rollback:   supabase/rollback/0134_tft_comp_catalog_fassung2_rollback.sql

begin;
set local lock_timeout = '5s';

alter table public.tft_comp_catalog add column if not exists model jsonb;
alter table public.tft_comp_catalog_entry add column if not exists centroids jsonb;
alter table public.tft_comp_catalog_entry add column if not exists pos integer;
-- Nur Fassung 1 und 2: Seite, Box und Zaehlart kennen nur diese (eine Fassung 3
-- liefe sonst still als „nicht 1“ bzw. „Fassung 1“ durch, architect N1).
alter table public.tft_comp_catalog drop constraint if exists tft_comp_catalog_rules_version_check;
alter table public.tft_comp_catalog add constraint tft_comp_catalog_rules_version_check check (rules_version in (1, 2));

drop function if exists public.get_tft_comp_catalogs(integer, text[]);
drop function if exists public.get_tft_comp_catalogs(integer, text[], integer);
create function public.get_tft_comp_catalogs(p_set integer, p_patches text[], p_rules_version integer default 1)
returns table(catalog_id bigint, patch text, scope text, scope_key text, rules_version integer, hash text, built_at timestamptz, comps jsonb)
language sql
stable
as $$
  with pick as (
    select distinct on (c.patch) c.catalog_id, c.patch, c.scope, c.scope_key, c.rules_version, c.hash, c.built_at
    from public.tft_comp_catalog c
    where c.set_number = p_set and c.patch = any(p_patches) and c.rules_version = coalesce(p_rules_version, 1)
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
revoke all on function public.get_tft_comp_catalogs(p_set integer, p_patches text[], p_rules_version integer) from public, anon, authenticated, service_role;
grant execute on function public.get_tft_comp_catalogs(p_set integer, p_patches text[], p_rules_version integer) to service_role;

drop function if exists public.get_tft_comp_catalog_window(integer, date, date, text[]);
drop function if exists public.get_tft_comp_catalog_window(integer, date, date, text[], integer);
create function public.get_tft_comp_catalog_window(p_set integer, p_start date, p_end date, p_patches text[] default null, p_rules_version integer default null)
returns table(patch text, catalog_id bigint, catalog_patch text, scope text, scope_key text, rules_version integer, hash text, comps jsonb)
language sql
stable
as $$
  -- Eine Fassung je Fenster (P3, Weg A): Parameter (Notschalter
  -- COMP_CATALOG_READ_FASSUNG), sonst die Fassung, mit der der neueste Tag im
  -- Fenster gezaehlt wurde, sonst die des neuesten Katalogs bis Fensterende, sonst 1.
  with fv as (
    select coalesce(
      p_rules_version,
      (select c.rules_version
         from public.tft_daily_crawl_meta m
         join public.tft_comp_catalog c on c.catalog_id = m.catalog_id
        where m.set_number = p_set
          and m.day between coalesce(p_start, p_end, current_date) and coalesce(p_end, current_date)
        order by m.day desc, c.rules_version desc
        limit 1),
      (select c.rules_version
         from public.tft_comp_catalog c
        where c.set_number = p_set and (c.scope = 'patch' or p_end is null or c.day <= p_end)
        order by c.day desc nulls last, c.built_at desc, c.catalog_id desc
        limit 1),
      1) as v
  ),
  lab as (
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
      where c.set_number = p_set and c.rules_version = (select v from fv)
        -- Eine Version der Fassung 2 traegt ihren Bautag; Tage davor koennen
        -- schon mit ihr gezaehlt sein (Nachzaehlen, Anlauf) → auch dann gueltig.
        and (c.scope = 'patch' or p_end is null or c.day <= p_end
             or ((select v from fv) <> 1 and exists (
                  select 1 from public.tft_daily_crawl_meta m
                   where m.catalog_id = c.catalog_id and m.day <= p_end)))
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
revoke all on function public.get_tft_comp_catalog_window(p_set integer, p_start date, p_end date, p_patches text[], p_rules_version integer) from public, anon, authenticated, service_role;
grant execute on function public.get_tft_comp_catalog_window(p_set integer, p_start date, p_end date, p_patches text[], p_rules_version integer) to service_role;

-- Zaehlart je Fassung (P3, Z1): Patch-Vergleich ('catalog2'), Aufsteiger und
-- Katalog-Tage je Patch unterscheiden Fassung 1 und 2. Ohne Fassung-2-Tage
-- liefern alle drei genau das Bisherige (Box und Seite vor dem Umschalten).

-- get_tft_comp_stats_for_diff (Signatur wie 0107) ---------------------------
CREATE OR REPLACE FUNCTION public.get_tft_comp_stats_for_diff(p_regions text[], p_buckets text[], p_days integer DEFAULT 3, p_patch text DEFAULT NULL::text, p_set integer DEFAULT NULL::integer, p_min_games integer DEFAULT 30, p_end_day date DEFAULT NULL::date, p_assign text DEFAULT NULL::text, p_min_row_games integer DEFAULT NULL::integer)
 RETURNS TABLE(cluster_key text, games bigint, sum_placement bigint, top4 bigint, top1 bigint, participants bigint)
 LANGUAGE sql
 STABLE
AS $function$
  -- Zaehlart (0102): Region×Tage mit Katalog-Marker. 'catalog' = nur Tage der
  -- Katalog-Fassung 1, 'catalog2' = nur Fassung 2 (0134), 'classic' = alle
  -- ohne Marker, null = alle (wie bis 0098). Eine Liste, einmal
  -- gerechnet (unkorreliert) — crawl_meta hat je Region×Tag eine Zeile je Rang.
  -- Zeilen-Grenze (0107): p_min_row_games gesetzt → Zeilen darunter zaehlen
  -- weder in den Zeilen noch im Nenner.
  with marked as (
    select m.region, m.day, max(c.rules_version) as fv
    from tft_daily_crawl_meta m
    left join tft_comp_catalog c on c.catalog_id = m.catalog_id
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
        or (p_assign = 'catalog' and (region, day) in (select region, day from marked where fv = 1))
        or (p_assign = 'catalog2' and (region, day) in (select region, day from marked where fv = 2))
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
        or (p_assign = 'catalog' and (f.region, f.day) in (select region, day from marked where fv = 1))
        or (p_assign = 'catalog2' and (f.region, f.day) in (select region, day from marked where fv = 2))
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

-- get_tft_comp_velocity (8 Argumente, Signatur wie 0102) --------------------
CREATE OR REPLACE FUNCTION public.get_tft_comp_velocity(p_regions text[], p_buckets text[], p_set integer DEFAULT NULL::integer, p_patch text DEFAULT NULL::text, p_days integer DEFAULT 3, p_shift_days integer DEFAULT 3, p_min_games integer DEFAULT 30, p_anchor_offset_days integer DEFAULT 0)
 RETURNS TABLE(cluster_key text, games_now bigint, games_prev bigint, sum_placement_now bigint, sum_placement_prev bigint, top4_now bigint, top4_prev bigint, top1_now bigint, top1_prev bigint, participants_now bigint, participants_prev bigint)
 LANGUAGE sql
 STABLE
AS $function$
  -- Zaehlart (0102, Fassungen seit 0134): je Region×Tag 0 = klassisch, 1/2 =
  -- Katalog-Fassung. Beide Fenster zaehlen nur Tage der Art des neueren Fensters
  -- (hoechste Art dort) — ein Vergleich ueber einen Wechsel waere
  -- Schein-Bewegung (bis ±0,3 Plaetze je Comp, gemessen 20.10.2026). Ohne
  -- Fassung-2-Tage genau wie 0102.
  with mk as (
    select m.region, m.day, coalesce(max(c.rules_version), 0) as fv
    from tft_daily_crawl_meta m
    left join tft_comp_catalog c on c.catalog_id = m.catalog_id
    where m.region = any(p_regions)
      and m.day > (current_date - (p_anchor_offset_days || ' days')::interval) - ((p_days + p_shift_days) || ' days')::interval
      and m.day <= (current_date - (p_anchor_offset_days || ' days')::interval)
      and (p_set is null or m.set_number = p_set)
    group by m.region, m.day
  ),
  vmode as (
    select coalesce(max(fv) filter (where day > (current_date - (p_anchor_offset_days || ' days')::interval) - (p_days || ' days')::interval), 0) as fv from mk
  ),
  marked as (select region, day from mk where fv > 0),
  kind_days as (select region, day from mk where fv = (select fv from vmode)),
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
      and (case when (select fv from vmode) > 0 then (region, day) in (select region, day from kind_days)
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
      and (case when (select fv from vmode) > 0 then (region, day) in (select region, day from kind_days)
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

-- get_tft_comp_marked_days: + marked2_days (Region×Tage mit Fassung 2) -------
drop function if exists public.get_tft_comp_marked_days(integer, text[]);
create function public.get_tft_comp_marked_days(p_set integer, p_regions text[] default null)
returns table(patch text, marked_days integer, region_days integer, marked2_days integer)
language sql
stable
as $$
  select x.patch, (count(*) filter (where x.marked))::int, count(*)::int, (count(*) filter (where x.fv = 2))::int
  from (
    select m.patch, m.region, m.day, bool_or(m.catalog_id is not null) as marked, max(c.rules_version) as fv
    from public.tft_daily_crawl_meta m
    left join public.tft_comp_catalog c on c.catalog_id = m.catalog_id
    where m.set_number = p_set
      and (p_regions is null or m.region = any(p_regions))
    group by m.patch, m.region, m.day
  ) x
  group by x.patch
$$;
revoke all on function public.get_tft_comp_marked_days(p_set integer, p_regions text[]) from public, anon, authenticated, service_role;
grant execute on function public.get_tft_comp_marked_days(p_set integer, p_regions text[]) to service_role;

-- Selbstpruefung: Spalten da, je Funktion genau EINE Signatur (keine Ueberladung),
-- Fassungs-Filter und label drin, Rechte nur fuer service_role.
do $$
declare
  src text;
  n int;
  fid oid;
begin
  if (select count(*) from information_schema.columns where table_schema = 'public'
        and ((table_name = 'tft_comp_catalog' and column_name = 'model')
          or (table_name = 'tft_comp_catalog_entry' and column_name in ('centroids', 'pos')))) <> 3 then
    raise exception 'Spalten model/centroids/pos fehlen';
  end if;
  foreach src in array array['get_tft_comp_catalogs', 'get_tft_comp_catalog_window', 'get_tft_comp_marked_days', 'get_tft_comp_stats_for_diff'] loop
    select count(*) into n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname = src;
    if n <> 1 then raise exception '% hat % Signaturen statt 1', src, n; end if;
    select p.oid into fid from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname = src;
    if src = 'get_tft_comp_catalogs' and (select prosrc from pg_proc where oid = fid) not like '%rules_version = coalesce(p_rules_version, 1)%' then
      raise exception '% filtert die Fassung nicht', src;
    end if;
    if src = 'get_tft_comp_catalog_window' and ((select prosrc from pg_proc where oid = fid) not like '%c.rules_version = (select v from fv)%'
       or pg_get_function_arguments(fid) not like '%p_rules_version integer DEFAULT NULL%') then
      raise exception '% waehlt die Fassung nicht aus den Daten', src;
    end if;
    if src in ('get_tft_comp_catalogs', 'get_tft_comp_catalog_window') and (select prosrc from pg_proc where oid = fid) not like '%''label'', e.label%' then
      raise exception '% liefert label nicht', src;
    end if;
    if src = 'get_tft_comp_marked_days' and pg_get_function_result(fid) not like '%marked2_days integer%' then
      raise exception '% liefert marked2_days nicht', src;
    end if;
    if src = 'get_tft_comp_stats_for_diff' and (select prosrc from pg_proc where oid = fid) not like '%p_assign = ''catalog2''%' then
      raise exception '% kennt catalog2 nicht', src;
    end if;
    if has_function_privilege('anon', fid, 'execute') or has_function_privilege('authenticated', fid, 'execute')
       or not has_function_privilege('service_role', fid, 'execute') then
      raise exception '% Rechte falsch', src;
    end if;
  end loop;
  -- Velocity: die 8-Argument-Fassung (die Seite und die Box rufen sie) mit Fassungen.
  select p.oid into fid from pg_proc p join pg_namespace s on s.oid = p.pronamespace
   where s.nspname = 'public' and p.proname = 'get_tft_comp_velocity' and p.pronargs = 8;
  if fid is null or (select prosrc from pg_proc where oid = fid) not like '%max(c.rules_version)%' then
    raise exception 'get_tft_comp_velocity (8) zaehlt die Fassung nicht';
  end if;
  if has_function_privilege('anon', fid, 'execute') or has_function_privilege('authenticated', fid, 'execute')
     or not has_function_privilege('service_role', fid, 'execute') then
    raise exception 'get_tft_comp_velocity Rechte falsch';
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.tft_comp_catalog'::regclass
                  and conname = 'tft_comp_catalog_rules_version_check') then
    raise exception 'Fassungs-Grenze rules_version in (1, 2) fehlt';
  end if;
end $$;

-- PostgREST: neue Signatur und neue Ergebnisspalte sofort bekannt machen.
notify pgrst, 'reload schema';

commit;
