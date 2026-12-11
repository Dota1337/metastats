-- 0133: Kopie der Comp-Tagesdaten fuer die Vorabrechnung auf der Box.
--
-- HETZNER-LOCAL-PG ONLY — NICHT auf Supabase anwenden.
-- Anwenden auf der Box (als Rolle metastats, damit ihr Schema und Tabellen gehoeren):
--   psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 --single-transaction -f supabase/migrations/0133_box_comp_copy.sql
-- Rueckweg: ERST PRECOMPUTE_ON_BOX=0 in /etc/metastats-crawler/env (oder Code
-- zurueck), DANN supabase/rollback/0133_box_comp_copy_rollback.sql.
--
-- Warum (Plan 11.12.2026, .claude/plan-current.md): die Vorabrechnung der
-- grossen Comp-Listen (scripts/precompute-comp-windows.mjs) liess die
-- Besucher-DB auf Supabase 05.–11.12.2026 siebenmal abstuerzen. Jetzt kopiert
-- sie die geaenderten Region×Tage hierher (scripts/lib/box-comp-copy.mjs),
-- rechnet mit denselben Funktionen und schickt nur das Ergebnis nach Supabase.
--
-- Eigenes Schema mit GLEICHEM Tabellennamen: die Funktionsruempfe bleiben
-- wortgleich und loesen ueber search_path = supa_copy auf. Nie eine Tabelle
-- public.tft_daily_comp_stats auf der Box anlegen — dass sie dort fehlt, laesst
-- falsch verbundene Skripte laut scheitern.
--
-- PFLICHT bei jeder kuenftigen Supabase-Migration an get_tft_comp_stats_list_v2
-- oder get_tft_comp_totals: im selben Commit eine Box-Zwillingsmigration
-- (Kopf HETZNER-LOCAL-PG ONLY, create or replace function supa_copy.… mit
-- demselben Rumpf), beide direkt nacheinander vor dem naechsten
-- Herausgeber-Lauf einspielen. Sonst meldet der Waechter „Rumpf ungleich" und
-- die Vorabrechnung laeuft im Schonmodus (schwere Listen behalten den Vortag).
-- Waechter im Repo: scripts/lib/box-comp-copy-migrations.test.mjs.
--
-- Die Funktionen unten sind aus 0103 und 0130 erzeugt (nur das Schema im Namen
-- ist anders). Kopie und Zustand liegen gemeinsam auf tft_cold und teilen ihr
-- Schicksal (beide normal protokolliert). Die taegliche Sicherung laesst ihre
-- Daten aus (metastats-pg-backup.sh, --exclude-table-data).

set lock_timeout = '5s';

create schema supa_copy;

create table supa_copy.tft_daily_comp_stats (
  region text not null,
  bucket text not null,
  patch text not null,
  set_number integer not null,
  day date not null,
  -- Standard-Sortierung wie Supabase (ICU en-US): get_tft_comp_totals sortiert
  -- Gleichstaende nach cluster_key ohne COLLATE.
  cluster_key text collate "en-US-x-icu" not null,
  games integer not null,
  sum_placement integer not null,
  top4 integer not null,
  top1 integer not null,
  sum_level integer not null,
  sum_last_round integer not null,
  typical_units jsonb not null,
  carry_items jsonb not null,
  run_id text,
  -- Gleich dem on_conflict des Sammlers (tft-supabase-writer.mjs): ein zweiter
  -- Abgleich kann keine Doppelzeilen erzeugen.
  constraint tft_daily_comp_stats_key unique (region, bucket, patch, set_number, day, cluster_key)
    using index tablespace tft_cold
) tablespace tft_cold;

create index tft_daily_comp_stats_lookup on supa_copy.tft_daily_comp_stats (region, bucket, set_number, day)
  tablespace tft_cold;

create table supa_copy.copy_state (
  region text not null,
  day date not null,
  fp text not null,
  n bigint not null,
  games bigint not null,
  sp bigint not null,
  runs text not null,
  copied_at timestamptz not null default now(),
  verified_at timestamptz not null default now(),
  constraint copy_state_pkey primary key (region, day) using index tablespace tft_cold
) tablespace tft_cold;

-- Kleine Merkliste, z. B. die zuletzt gesehene Startzeit von Supabase: so
-- faellt ein Absturz auch dann auf, wenn er zwischen zwei Laeufen passierte.
create table supa_copy.meta (
  key text not null,
  value text not null,
  updated_at timestamptz not null default now(),
  constraint meta_pkey primary key (key) using index tablespace tft_cold
) tablespace tft_cold;

-- Damit die Ruempfe beim Anlegen gegen die Kopie geprueft werden.
set search_path = supa_copy, pg_catalog;

CREATE FUNCTION supa_copy.get_tft_comp_stats_list_v2(p_regions text[], p_buckets text[], p_days integer DEFAULT 3, p_patch text DEFAULT NULL::text, p_set integer DEFAULT NULL::integer, p_min_games integer DEFAULT 30, p_min_share numeric DEFAULT NULL::numeric, p_min_cap integer DEFAULT NULL::integer, p_end_day date DEFAULT NULL::date, p_cluster_keys text[] DEFAULT NULL::text[])
 RETURNS TABLE(cluster_key text, games bigint, sum_placement bigint, top4 bigint, top1 bigint, sum_level bigint, sum_last_round bigint, participants bigint, typical_units_merged jsonb, typical_augments_merged jsonb, carry_items_merged jsonb)
 LANGUAGE sql
 STABLE
AS $function$
  with base as materialized (
    select
      f.cluster_key,
      f.games,
      f.sum_placement,
      f.top4,
      f.top1,
      f.sum_level,
      f.sum_last_round,
      f.typical_units,
      f.carry_items
    from tft_daily_comp_stats f
    where f.region = any(p_regions)
      and f.bucket = any(p_buckets)
      and f.day >= coalesce(p_end_day + 1, current_date) - (p_days || ' days')::interval and f.day <= coalesce(p_end_day, current_date)
      and (p_patch is null or f.patch = p_patch)
      and (p_set is null or f.set_number = p_set)
  ),
  agg as (
    select
      b.cluster_key,
      sum(b.games)::bigint as games,
      sum(b.sum_placement)::bigint as sum_placement,
      sum(b.top4)::bigint as top4,
      sum(b.top1)::bigint as top1,
      sum(coalesce(b.sum_level, 0))::bigint as sum_level,
      sum(coalesce(b.sum_last_round, 0))::bigint as sum_last_round
    from base b
    group by b.cluster_key
  ),
  -- 0103: mit p_cluster_keys genau diese Zeilen (ab p_min_games, ohne
  -- Anteil-Filter) — die Route holt so das Brett von Comps, deren Zeilen alle
  -- unter der Listen-Schwelle liegen, deren Summe aber darueber. Ohne
  -- p_cluster_keys unveraendert.
  keep as (
    select * from agg
    where case
      when p_cluster_keys is not null then cluster_key = any(p_cluster_keys) and games >= p_min_games
      else games >= case
        when p_min_share is null or p_min_cap is null then p_min_games
        else greatest(p_min_games, least(p_min_cap, round(p_min_share * (select coalesce(sum(a2.games), 0) from agg a2))))
      end
    end
  ),
  base_keep as (
    select b.cluster_key, b.typical_units, b.carry_items
    from base b
    join keep k on k.cluster_key = b.cluster_key
  ),
  units_raw as (
    select
      bk.cluster_key,
      u."characterId" as character_id,
      coalesce(u."count", u."games", 0)                     as v_count,
      coalesce(u."sumPlacement", u."sum_placement", 0)      as v_sum_placement,
      coalesce(u."games", 0)                                as v_games,
      coalesce(u."carryItemGames", u."carry_item_games", 0) as v_carry_item_games,
      coalesce(u."gamesWithUnit", u."games_with_unit", 0)   as v_games_with_unit,
      coalesce(
        u."gamesWithOutcome",
        u."gamesWithUnitOutcome",
        u."games_with_outcome",
        u."games_with_unit_outcome",
        0
      )                                                     as v_games_with_outcome,
      coalesce(u."top1", 0)                                 as v_top1,
      coalesce(u."top4", 0)                                 as v_top4,
      -- Sofort in absolute Doppel-Spiele umgerechnet statt `multiplicity`
      -- roh durch den Tuplestore zu tragen: eine Spalte statt zwei, und der
      -- Aggregations-Schritt bleibt eine simple Summe. `greatest(...,0)`
      -- faengt Werte < 1, die es nicht geben duerfte.
      greatest(coalesce(u."multiplicity", 1) - 1, 0)
        * coalesce(u."gamesWithUnit", u."games_with_unit", 0)  as v_dup_games,
      coalesce(u."star3Games", u."star3_games", 0)          as v_star3_games,
      u."carryItemGamesAll"                                 as v_carry_all,
      u."tankItemGames"                                     as v_tank,
      u."topItems"                                          as top_items
    from base_keep bk
    cross join lateral jsonb_to_recordset(
      case when jsonb_typeof(bk.typical_units) = 'array' then bk.typical_units else '[]'::jsonb end
    ) as u(
      "characterId"             text,
      "count"                   numeric,
      "games"                   numeric,
      "sumPlacement"            numeric,
      "sum_placement"           numeric,
      "carryItemGames"          numeric,
      "carry_item_games"        numeric,
      "gamesWithUnit"           numeric,
      "games_with_unit"         numeric,
      "gamesWithOutcome"        numeric,
      "gamesWithUnitOutcome"    numeric,
      "games_with_outcome"      numeric,
      "games_with_unit_outcome" numeric,
      "top1"                    numeric,
      "top4"                    numeric,
      "multiplicity"            numeric,
      "star3Games"              numeric,
      "star3_games"             numeric,
      "carryItemGamesAll"       numeric,
      "tankItemGames"           numeric,
      "topItems"                jsonb
    )
    where u."characterId" is not null and u."characterId" <> ''
  ),
  units_agg as (
    select
      cluster_key,
      character_id,
      sum(v_count)                as c_count,
      sum(v_sum_placement)        as c_sum_placement,
      sum(v_games)                as c_games,
      sum(v_carry_item_games)     as c_carry_item_games,
      sum(v_games_with_unit)      as c_games_with_unit,
      sum(v_games_with_outcome)   as c_games_with_outcome,
      sum(v_top1)                 as c_top1,
      sum(v_top4)                 as c_top4,
      sum(v_dup_games)            as c_dup_games,
      sum(v_star3_games)          as c_star3_games,
      -- Rollen-Felder nur, wenn jede Tages-Zeile sie traegt (count(x) zaehlt
      -- keine NULLs): eine Teilsumme ueber ein gemischtes Fenster wuerde die
      -- Carry-Quote druecken. Gleiche Regel wie mergeJsonbCountArrays.
      count(*)                    as c_rows,
      sum(v_carry_all)            as c_carry_all,
      count(v_carry_all)          as c_carry_all_rows,
      sum(v_tank)                 as c_tank,
      count(v_tank)               as c_tank_rows
    from units_raw
    group by cluster_key, character_id
  ),
  items_agg as (
    select
      ur.cluster_key,
      ur.character_id,
      it."apiName" as api_name,
      sum(coalesce(it."count", it."games", 0)) as c
    from units_raw ur
    cross join lateral jsonb_to_recordset(
      case when jsonb_typeof(ur.top_items) = 'array' then ur.top_items else '[]'::jsonb end
    ) as it("apiName" text, "count" numeric, "games" numeric)
    where it."apiName" is not null and it."apiName" <> ''
    group by ur.cluster_key, ur.character_id, it."apiName"
  ),
  items_ranked as (
    select
      cluster_key, character_id, api_name, c,
      row_number() over (
        partition by cluster_key, character_id order by c desc, api_name collate "C"
      ) as rn
    from items_agg
  ),
  items_top as (
    select
      cluster_key,
      character_id,
      jsonb_agg(
        jsonb_build_object('apiName', api_name, 'count', c)
        order by c desc, api_name collate "C"
      ) as top_items
    from items_ranked
    where rn <= 8
    group by cluster_key, character_id
  ),
  units_json as (
    select
      ua.cluster_key,
      jsonb_agg(
        jsonb_build_object(
          'characterId',      ua.character_id,
          'count',            ua.c_count,
          'sumPlacement',     ua.c_sum_placement,
          'games',            ua.c_games,
          'carryItemGames',   ua.c_carry_item_games,
          'gamesWithUnit',    ua.c_games_with_unit,
          'gamesWithOutcome', ua.c_games_with_outcome,
          'top1',             ua.c_top1,
          'top4',             ua.c_top4,
          'star3Games',       ua.c_star3_games
        )
        || case
             when it.top_items is null then '{}'::jsonb
             else jsonb_build_object('topItems', it.top_items)
           end
        -- Nur bei echten Doppel-Spielen und ab Mindestprobe 5 auf der Summe;
        -- identische Bedingung wie in mergeJsonbCountArrays.
        || case
             when ua.c_dup_games > 0 and ua.c_games_with_unit >= 5
               then jsonb_build_object(
                 'multiplicity', 1 + ua.c_dup_games / ua.c_games_with_unit
               )
             else '{}'::jsonb
           end
        || case
             when ua.c_carry_all_rows > 0 and ua.c_carry_all_rows = ua.c_rows
               then jsonb_build_object('carryItemGamesAll', ua.c_carry_all)
             else '{}'::jsonb
           end
        || case
             when ua.c_tank_rows > 0 and ua.c_tank_rows = ua.c_rows
               then jsonb_build_object('tankItemGames', ua.c_tank)
             else '{}'::jsonb
           end
        order by ua.c_count desc, ua.character_id collate "C"
      ) as merged
    from units_agg ua
    left join items_top it
      on it.cluster_key = ua.cluster_key
     and it.character_id = ua.character_id
    group by ua.cluster_key
  ),
  carry_agg as (
    select
      bk.cluster_key,
      s.items,
      sum(coalesce(ci."count", 0)) as c
    from base_keep bk
    cross join lateral jsonb_to_recordset(
      case when jsonb_typeof(bk.carry_items) = 'array' then bk.carry_items else '[]'::jsonb end
    ) as ci("items" jsonb, "count" numeric)
    cross join lateral (
      select array_agg(x order by x collate "C") as items
      from jsonb_array_elements_text(
        case when jsonb_typeof(ci."items") = 'array' then ci."items" else '[]'::jsonb end
      ) x
    ) s
    group by bk.cluster_key, s.items
  ),
  carry_json as (
    select
      cluster_key,
      jsonb_agg(
        jsonb_build_object('items', to_jsonb(items), 'count', c)
        order by c desc, array_to_string(items, '|') collate "C"
      ) as merged
    from carry_agg
    where items is not null and array_length(items, 1) > 0
    group by cluster_key
  )
  select
    k.cluster_key,
    k.games,
    k.sum_placement,
    k.top4,
    k.top1,
    k.sum_level,
    k.sum_last_round,
    (select coalesce(sum(a.games), 0)::bigint from agg a),
    case when uj.merged is null then '[]'::jsonb else jsonb_build_array(uj.merged) end,
    '[]'::jsonb,
    case when cj.merged is null then '[]'::jsonb else jsonb_build_array(cj.merged) end
  from keep k
  left join units_json uj on uj.cluster_key = k.cluster_key
  left join carry_json cj on cj.cluster_key = k.cluster_key
$function$;

CREATE FUNCTION supa_copy.get_tft_comp_totals(
  p_regions text[],
  p_buckets text[],
  p_days integer default 3,
  p_patch text default null::text,
  p_set integer default null::integer,
  p_end_day date default null::date
) returns jsonb
language sql
stable
as $function$
  with agg as (
    select
      f.cluster_key,
      sum(f.games)::bigint as games,
      sum(f.sum_placement)::bigint as sum_placement,
      sum(f.top4)::bigint as top4,
      sum(f.top1)::bigint as top1
    from tft_daily_comp_stats f
    where f.region = any(p_regions)
      and f.bucket = any(p_buckets)
      and f.day >= coalesce(p_end_day + 1, current_date) - (p_days || ' days')::interval
      and f.day <= coalesce(p_end_day, current_date)
      and (p_patch is null or f.patch = p_patch)
      and (p_set is null or f.set_number = p_set)
    group by f.cluster_key
  )
  select jsonb_build_object(
    'participants', coalesce(sum(games), 0)::bigint,
    'rows', coalesce(jsonb_agg(jsonb_build_array(cluster_key, games, sum_placement, top4, top1) order by games desc, cluster_key), '[]'::jsonb)
  )
  from agg;
$function$;

reset search_path;

-- Selbstpruefung: beide Zwillinge mit derselben Signatur wie auf Supabase.
do $$
declare
  w text;
begin
  foreach w in array array[
    'get_tft_comp_stats_list_v2(p_regions text[], p_buckets text[], p_days integer, p_patch text, p_set integer, p_min_games integer, p_min_share numeric, p_min_cap integer, p_end_day date, p_cluster_keys text[])',
    'get_tft_comp_totals(p_regions text[], p_buckets text[], p_days integer, p_patch text, p_set integer, p_end_day date)'
  ] loop
    if not exists (
      select 1 from pg_proc p join pg_namespace s on s.oid = p.pronamespace
       where s.nspname = 'supa_copy' and p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' = w
    ) then
      raise exception '0133: Signatur fehlt: %', w;
    end if;
  end loop;
end $$;
