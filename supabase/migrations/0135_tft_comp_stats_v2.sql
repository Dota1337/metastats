-- 0135: Comp-Detail fasst in der Datenbank zusammen (get_tft_comp_stats_v2).
--
-- WARUM: get_tft_comp_stats (0102) liefert die neun *_merged-Spalten als
-- jsonb_agg der ROHEN Tageszeilen (Tag x Region x Rang); zusammengefuehrt wird
-- erst in der Route. Gemessen 13.12.2026 (Katalog-Aufruf, alle Regionen, alle
-- Raenge, 7 bzw. 3 Tage, 40 meistgespielte Familien nacheinander): Ø 17,7 MB
-- je Antwort, 45 Aufrufe in 2 min trieben den Speicher der Supabase-Maschine
-- (Small, 1,92 GB) von 277 auf 932 MB und die Auslagerung um 308 MB. Im
-- Morgenlauf (600 Detail-Staende) erstarrte die Datenbank am 12.12. und 13.12.
-- Fuer die Liste wurde dasselbe mit 0058 geloest; hier dasselbe Muster.
-- Plan und Verdicts: .claude/plan-current.md.
--
--  * get_tft_comp_stats_v2: gleiche Parameter und Spalten wie
--    get_tft_comp_stats (0102). Jede *_merged-Spalte traegt genau EINEN
--    zusammengefassten Eintrag je cluster_key ([…] bzw. [{…}]) oder '[]'.
--    Die Route fuehrt die Familie weiter in JS zusammen (mergeFamilyRows,
--    mergeJsonbCountArrays, mergeCarryItems, mergeJsonbCountDicts) — deshalb
--    hier bewusst OHNE die Kuerzungen der Liste: topItems ungekuerzt,
--    multiplicity ohne Mindestprobe (die Route prueft sie auf der Summe).
--
--    Jedes jsonb_agg/jsonb_object_agg hat ein `order by`: dann fasst Postgres
--    sortiert zusammen und haelt nie alle Gruppen zugleich im Speicher.
--    Kein `SET work_mem` an der Funktion (sonst wird sie nicht eingebettet).
--    Typ-Pruefung vor jedem jsonb_each / ::numeric: wo die Route einen
--    fremden Wert ueberspringt, darf die Abfrage nicht abbrechen.
--
-- Die alte Funktion bleibt unveraendert; Loeschen nach 7 sauberen
-- Morgenlaeufen (ab 21.12.2026). Rueckweg: ERST Code zurueck (Route ruft
-- wieder get_tft_comp_stats), DANN
-- supabase/rollback/0135_tft_comp_stats_v2_rollback.sql.
--
-- Ausfuehren: node scripts/db-exec.mjs supabase/migrations/0135_tft_comp_stats_v2.sql

begin;
set local lock_timeout = '5s';

CREATE FUNCTION public.get_tft_comp_stats_v2(p_regions text[], p_buckets text[], p_days integer DEFAULT 3, p_patch text DEFAULT NULL::text, p_set integer DEFAULT NULL::integer, p_min_games integer DEFAULT 30, p_cluster_prefix text DEFAULT NULL::text, p_end_day date DEFAULT NULL::date, p_cluster_traits text[] DEFAULT NULL::text[], p_cluster_families text[] DEFAULT NULL::text[])
 RETURNS TABLE(cluster_key text, games bigint, sum_placement bigint, top4 bigint, top1 bigint, sum_level bigint, sum_last_round bigint, sum_players_eliminated bigint, sum_gold_left bigint, participants bigint, typical_units_merged jsonb, typical_augments_merged jsonb, carry_items_merged jsonb, last_round_dist_merged jsonb, top4_by_round_merged jsonb, level_dist_merged jsonb, level_sum_last_round_merged jsonb, carry_star_dist_merged jsonb, contested_dist_merged jsonb, bucket_breakdown jsonb, perfect_games bigint, perfect_sum_placement bigint, perfect_top4 bigint, perfect_top1 bigint, perfect_base_games bigint)
 LANGUAGE sql
 STABLE
AS $function$
  with parts as (
    -- unveraendert aus 0102: alle Spiele des Fensters, ohne Cluster-Filter
    select coalesce(sum(games), 0)::bigint as total
    from tft_daily_comp_stats
    where region = any(p_regions)
      and bucket = any(p_buckets)
      and day >= coalesce(p_end_day + 1, current_date) - (p_days || ' days')::interval and day <= coalesce(p_end_day, current_date)
      and (p_patch is null or patch = p_patch)
      and (p_set is null or set_number = p_set)
  ),
  base as materialized (
    select
      f.cluster_key, f.bucket,
      f.games, f.sum_placement, f.top4, f.top1,
      f.sum_level, f.sum_last_round, f.sum_players_eliminated, f.sum_gold_left,
      f.perfect_games, f.perfect_sum_placement, f.perfect_top4, f.perfect_top1,
      f.typical_units, f.typical_augments, f.carry_items,
      f.last_round_dist, f.top4_by_round, f.level_dist, f.level_sum_last_round,
      f.carry_star_dist, f.contested_dist
    from tft_daily_comp_stats f
    where f.region = any(p_regions)
      and f.bucket = any(p_buckets)
      and f.day >= coalesce(p_end_day + 1, current_date) - (p_days || ' days')::interval and f.day <= coalesce(p_end_day, current_date)
      and (p_patch is null or f.patch = p_patch)
      and (p_set is null or f.set_number = p_set)
      and (p_cluster_prefix is null or starts_with(f.cluster_key, p_cluster_prefix))
      and (p_cluster_traits is null or split_part(f.cluster_key, '@', 1) = any(p_cluster_traits))
      and (p_cluster_families is null or regexp_replace(f.cluster_key, '^(.+)@[0-9]+_([^#*~]+).*$', '\1__\2') = any(p_cluster_families))
  ),
  agg as (
    select
      b.cluster_key,
      sum(b.games)::bigint as games,
      sum(b.sum_placement)::bigint as sum_placement,
      sum(b.top4)::bigint as top4,
      sum(b.top1)::bigint as top1,
      sum(coalesce(b.sum_level, 0))::bigint as sum_level,
      sum(coalesce(b.sum_last_round, 0))::bigint as sum_last_round,
      sum(coalesce(b.sum_players_eliminated, 0))::bigint as sum_players_eliminated,
      sum(coalesce(b.sum_gold_left, 0))::bigint as sum_gold_left,
      sum(b.perfect_games)::bigint as perfect_games,
      sum(b.perfect_sum_placement)::bigint as perfect_sum_placement,
      sum(b.perfect_top4)::bigint as perfect_top4,
      sum(b.perfect_top1)::bigint as perfect_top1,
      coalesce(sum(b.games) filter (where b.perfect_games is not null), 0)::bigint as perfect_base_games
    from base b
    group by b.cluster_key
  ),
  -- Mindestspiele auf der Summe (wie 0102), VOR dem Aufklappen der jsonb-Spalten.
  keep as (
    select * from agg where games >= p_min_games
  ),
  base_keep as (
    select b.*
    from base b
    join keep k on k.cluster_key = b.cluster_key
  ),
  bkt_json as (
    -- unveraendert aus 0102 (Summe je Cluster x Rang)
    select x.cluster_key,
      jsonb_object_agg(x.bucket, jsonb_build_object('games', x.games, 'sum_placement', x.sum_placement) order by x.bucket) as bucket_breakdown
    from (
      select bk.cluster_key, bk.bucket, sum(bk.games)::bigint as games, sum(bk.sum_placement)::bigint as sum_placement
      from base_keep bk
      group by bk.cluster_key, bk.bucket
    ) x
    group by x.cluster_key
  ),
  -- typical_units: Summen je Unit wie mergeJsonbCountArrays -----------------
  units_raw as (
    select
      bk.cluster_key,
      u."characterId" as character_id,
      coalesce(u."count", u."games", 0)                     as v_count,
      coalesce(u."sumPlacement", u."sum_placement", 0)      as v_sum_placement,
      coalesce(u."games", 0)                                as v_games,
      coalesce(u."carryItemGames", u."carry_item_games", 0) as v_carry_item_games,
      coalesce(u."gamesWithUnit", u."games_with_unit", 0)   as v_games_with_unit,
      coalesce(u."gamesWithOutcome", u."gamesWithUnitOutcome", u."games_with_outcome", u."games_with_unit_outcome", 0) as v_games_with_outcome,
      coalesce(u."top1", 0)                                 as v_top1,
      coalesce(u."top4", 0)                                 as v_top4,
      greatest(coalesce(u."multiplicity", 1) - 1, 0)
        * coalesce(u."gamesWithUnit", u."games_with_unit", 0) as v_dup_games,
      coalesce(u."star3Games", u."star3_games", 0)          as v_star3_games,
      u."carryItemGamesAll"                                 as v_carry_all,
      u."tankItemGames"                                     as v_tank,
      u."topItems"                                          as top_items
    from base_keep bk
    cross join lateral jsonb_to_recordset(
      case when jsonb_typeof(bk.typical_units) = 'array' then bk.typical_units else '[]'::jsonb end
    ) as u(
      "characterId" text, "count" numeric, "games" numeric, "sumPlacement" numeric, "sum_placement" numeric,
      "carryItemGames" numeric, "carry_item_games" numeric, "gamesWithUnit" numeric, "games_with_unit" numeric,
      "gamesWithOutcome" numeric, "gamesWithUnitOutcome" numeric, "games_with_outcome" numeric, "games_with_unit_outcome" numeric,
      "top1" numeric, "top4" numeric, "multiplicity" numeric, "star3Games" numeric, "star3_games" numeric,
      "carryItemGamesAll" numeric, "tankItemGames" numeric, "topItems" jsonb
    )
    where u."characterId" is not null and u."characterId" <> ''
  ),
  units_agg as (
    select
      cluster_key, character_id,
      sum(v_count) as c_count, sum(v_sum_placement) as c_sum_placement, sum(v_games) as c_games,
      sum(v_carry_item_games) as c_carry_item_games, sum(v_games_with_unit) as c_games_with_unit,
      sum(v_games_with_outcome) as c_games_with_outcome, sum(v_top1) as c_top1, sum(v_top4) as c_top4,
      sum(v_dup_games) as c_dup_games, sum(v_star3_games) as c_star3_games,
      -- Rollen-Felder nur, wenn jede Tageszeile sie traegt (wie mergeJsonbCountArrays)
      count(*) as c_rows,
      sum(v_carry_all) as c_carry_all, count(v_carry_all) as c_carry_all_rows,
      sum(v_tank) as c_tank, count(v_tank) as c_tank_rows
    from units_raw
    group by cluster_key, character_id
  ),
  items_agg as (
    select ur.cluster_key, ur.character_id, it."apiName" as api_name,
      sum(coalesce(it."count", it."games", 0)) as c
    from units_raw ur
    cross join lateral jsonb_to_recordset(
      case when jsonb_typeof(ur.top_items) = 'array' then ur.top_items else '[]'::jsonb end
    ) as it("apiName" text, "count" numeric, "games" numeric)
    where it."apiName" is not null and it."apiName" <> ''
    group by ur.cluster_key, ur.character_id, it."apiName"
  ),
  items_all as (
    -- UNGEKUERZT (anders als die Liste): die Route kuerzt erst nach dem
    -- Zusammenlegen der Familie, sonst fiele ein Item weg, das in mehreren
    -- Zeilen knapp hinter der Grenze steht.
    select cluster_key, character_id,
      jsonb_agg(jsonb_build_object('apiName', api_name, 'count', c) order by c desc, api_name collate "C") as top_items
    from items_agg
    group by cluster_key, character_id
  ),
  units_json as (
    select ua.cluster_key,
      jsonb_agg(
        jsonb_build_object(
          'characterId', ua.character_id, 'count', ua.c_count, 'sumPlacement', ua.c_sum_placement,
          'games', ua.c_games, 'carryItemGames', ua.c_carry_item_games, 'gamesWithUnit', ua.c_games_with_unit,
          'gamesWithOutcome', ua.c_games_with_outcome, 'top1', ua.c_top1, 'top4', ua.c_top4,
          'star3Games', ua.c_star3_games
        )
        || case when it.top_items is null then '{}'::jsonb else jsonb_build_object('topItems', it.top_items) end
        -- OHNE Mindestprobe: die Route rechnet daraus die Doppel-Spiele zurueck
        -- und prueft >= 5 auf der Summe der Familie.
        || case when ua.c_dup_games > 0 and ua.c_games_with_unit > 0
             then jsonb_build_object('multiplicity', 1 + ua.c_dup_games / ua.c_games_with_unit)
             else '{}'::jsonb end
        || case when ua.c_carry_all_rows > 0 and ua.c_carry_all_rows = ua.c_rows
             then jsonb_build_object('carryItemGamesAll', ua.c_carry_all) else '{}'::jsonb end
        || case when ua.c_tank_rows > 0 and ua.c_tank_rows = ua.c_rows
             then jsonb_build_object('tankItemGames', ua.c_tank) else '{}'::jsonb end
        order by ua.c_count desc, ua.character_id collate "C"
      ) as merged
    from units_agg ua
    left join items_all it on it.cluster_key = ua.cluster_key and it.character_id = ua.character_id
    group by ua.cluster_key
  ),
  -- carry_items: Summe je sortiertem Item-Satz wie mergeCarryItems ----------
  carry_agg as (
    select bk.cluster_key, s.items, sum(coalesce(ci."count", 0)) as c
    from base_keep bk
    cross join lateral jsonb_to_recordset(
      case when jsonb_typeof(bk.carry_items) = 'array' then bk.carry_items else '[]'::jsonb end
    ) as ci("items" jsonb, "count" numeric)
    cross join lateral (
      select array_agg(x order by x collate "C") as items
      from jsonb_array_elements_text(case when jsonb_typeof(ci."items") = 'array' then ci."items" else '[]'::jsonb end) x
    ) s
    group by bk.cluster_key, s.items
  ),
  carry_json as (
    select cluster_key,
      jsonb_agg(jsonb_build_object('items', to_jsonb(items), 'count', c) order by c desc, array_to_string(items, '|') collate "C") as merged
    from carry_agg
    where items is not null and array_length(items, 1) > 0
    group by cluster_key
  ),
  -- typical_augments: nur nicht-leere Tages-Arrays durchreichen (Riot liefert
  -- seit 2026-06 keine Augments mehr; exakt und praktisch immer leer) --------
  aug_json as (
    select bk.cluster_key, jsonb_agg(bk.typical_augments order by bk.bucket) as merged
    from base_keep bk
    where jsonb_typeof(bk.typical_augments) = 'array' and jsonb_array_length(bk.typical_augments) > 0
    group by bk.cluster_key
  ),
  -- Zaehl-Verteilungen: Summe je Schluessel wie mergeJsonbCountDicts (null = 0,
  -- der Schluessel bleibt) ----------------------------------------------------
  dict_sum as (
    select bk.cluster_key, d.col, e.key,
      sum(case when jsonb_typeof(e.value) = 'number' then (e.value)::numeric else 0 end) as s
    from base_keep bk
    cross join lateral (values
      ('last_round_dist', bk.last_round_dist), ('top4_by_round', bk.top4_by_round),
      ('level_dist', bk.level_dist), ('level_sum_last_round', bk.level_sum_last_round)
    ) d(col, val)
    cross join lateral jsonb_each(case when jsonb_typeof(d.val) = 'object' then d.val else '{}'::jsonb end) e
    where jsonb_typeof(e.value) in ('number', 'null')
    group by bk.cluster_key, d.col, e.key
  ),
  dict_json as (
    select cluster_key,
      jsonb_object_agg(key, s order by key) filter (where col = 'last_round_dist')      as last_round_dist,
      jsonb_object_agg(key, s order by key) filter (where col = 'top4_by_round')        as top4_by_round,
      jsonb_object_agg(key, s order by key) filter (where col = 'level_dist')           as level_dist,
      jsonb_object_agg(key, s order by key) filter (where col = 'level_sum_last_round') as level_sum_last_round
    from dict_sum
    group by cluster_key
  ),
  -- Stern- und Contested-Verteilung: Summe je Schluessel und Feld ----------
  outc_sum as (
    select bk.cluster_key, d.col, e.key,
      sum(case when jsonb_typeof(e.value -> 'games') = 'number' then (e.value -> 'games')::numeric else 0 end) as g,
      -- wie `e.sumPlacement ?? e.sum_placement ?? 0` in der Route
      sum(coalesce(
            case when jsonb_typeof(e.value -> 'sumPlacement') = 'number' then (e.value -> 'sumPlacement')::numeric end,
            case when jsonb_typeof(e.value -> 'sum_placement') = 'number' then (e.value -> 'sum_placement')::numeric end,
            0)) as sp,
      sum(case when jsonb_typeof(e.value -> 'top4') = 'number' then (e.value -> 'top4')::numeric else 0 end) as t4,
      sum(case when jsonb_typeof(e.value -> 'top1') = 'number' then (e.value -> 'top1')::numeric else 0 end) as t1
    from base_keep bk
    cross join lateral (values ('carry_star_dist', bk.carry_star_dist), ('contested_dist', bk.contested_dist)) d(col, val)
    cross join lateral jsonb_each(case when jsonb_typeof(d.val) = 'object' then d.val else '{}'::jsonb end) e
    where jsonb_typeof(e.value) = 'object'
    group by bk.cluster_key, d.col, e.key
  ),
  outc_json as (
    select cluster_key,
      jsonb_object_agg(key, jsonb_build_object('games', g, 'sumPlacement', sp, 'top4', t4, 'top1', t1) order by key)
        filter (where col = 'carry_star_dist') as carry_star_dist,
      jsonb_object_agg(key, jsonb_build_object('games', g, 'sumPlacement', sp, 'top4', t4, 'top1', t1) order by key)
        filter (where col = 'contested_dist') as contested_dist
    from outc_sum
    group by cluster_key
  )
  select
    k.cluster_key,
    k.games, k.sum_placement, k.top4, k.top1,
    k.sum_level, k.sum_last_round, k.sum_players_eliminated, k.sum_gold_left,
    (select total from parts),
    case when uj.merged is null then '[]'::jsonb else jsonb_build_array(uj.merged) end,
    coalesce(aj.merged, '[]'::jsonb),
    case when cj.merged is null then '[]'::jsonb else jsonb_build_array(cj.merged) end,
    case when dj.last_round_dist is null then '[]'::jsonb else jsonb_build_array(dj.last_round_dist) end,
    case when dj.top4_by_round is null then '[]'::jsonb else jsonb_build_array(dj.top4_by_round) end,
    case when dj.level_dist is null then '[]'::jsonb else jsonb_build_array(dj.level_dist) end,
    case when dj.level_sum_last_round is null then '[]'::jsonb else jsonb_build_array(dj.level_sum_last_round) end,
    case when oj.carry_star_dist is null then '[]'::jsonb else jsonb_build_array(oj.carry_star_dist) end,
    case when oj.contested_dist is null then '[]'::jsonb else jsonb_build_array(oj.contested_dist) end,
    bj.bucket_breakdown,
    k.perfect_games, k.perfect_sum_placement, k.perfect_top4, k.perfect_top1, k.perfect_base_games
  from keep k
  left join bkt_json bj on bj.cluster_key = k.cluster_key
  left join units_json uj on uj.cluster_key = k.cluster_key
  left join carry_json cj on cj.cluster_key = k.cluster_key
  left join aug_json aj on aj.cluster_key = k.cluster_key
  left join dict_json dj on dj.cluster_key = k.cluster_key
  left join outc_json oj on oj.cluster_key = k.cluster_key
  -- feste Reihenfolge: bei gleicher Spielzahl waehlt die Route sonst je nach
  -- Abfrageplan einen anderen Anker
  order by k.cluster_key collate "C"
$function$;
revoke all on function public.get_tft_comp_stats_v2(p_regions text[], p_buckets text[], p_days integer, p_patch text, p_set integer, p_min_games integer, p_cluster_prefix text, p_end_day date, p_cluster_traits text[], p_cluster_families text[]) from public, anon, authenticated, service_role;
grant execute on function public.get_tft_comp_stats_v2(p_regions text[], p_buckets text[], p_days integer, p_patch text, p_set integer, p_min_games integer, p_cluster_prefix text, p_end_day date, p_cluster_traits text[], p_cluster_families text[]) to service_role;

-- Selbstpruefung: beide Fassungen da, Rechte nur service_role, genau eine
-- v2-Signatur, gleiche Rueckgabespalten wie die alte Fassung, gleiche
-- Familien-Zerlegung wie 0100.
do $$
declare
  w text;
  fid oid;
  n int;
  res_old text;
  res_new text;
  r record;
begin
  foreach w in array array[
    'get_tft_comp_stats(p_regions text[], p_buckets text[], p_days integer, p_patch text, p_set integer, p_min_games integer, p_cluster_prefix text, p_end_day date, p_cluster_traits text[], p_cluster_families text[])',
    'get_tft_comp_stats_v2(p_regions text[], p_buckets text[], p_days integer, p_patch text, p_set integer, p_min_games integer, p_cluster_prefix text, p_end_day date, p_cluster_traits text[], p_cluster_families text[])'
  ] loop
    fid := null;
    select p.oid into fid from pg_proc p join pg_namespace s on s.oid = p.pronamespace
     where s.nspname = 'public' and p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' = w;
    if fid is null then raise exception '0135: Signatur fehlt: %', w; end if;
    if has_function_privilege('anon', fid, 'execute')
       or has_function_privilege('authenticated', fid, 'execute')
       or not has_function_privilege('service_role', fid, 'execute') then
      raise exception '0135: Rechte falsch: %', w;
    end if;
  end loop;
  select count(*) into n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
   where s.nspname = 'public' and p.proname = 'get_tft_comp_stats_v2';
  if n <> 1 then raise exception '0135: get_tft_comp_stats_v2 hat % Signaturen', n; end if;
  select pg_get_function_result(p.oid) into res_old from pg_proc p join pg_namespace s on s.oid = p.pronamespace
   where s.nspname = 'public' and p.proname = 'get_tft_comp_stats';
  select pg_get_function_result(p.oid) into res_new from pg_proc p join pg_namespace s on s.oid = p.pronamespace
   where s.nspname = 'public' and p.proname = 'get_tft_comp_stats_v2';
  if res_old is distinct from res_new then
    raise exception '0135: Rueckgabespalten weichen ab: % <> %', res_old, res_new;
  end if;
  for r in select * from (values
      ('TFT17_Stargazer_Mountain@8_TFT17_Lulu*3#TFT17_Milio', 'TFT17_Stargazer_Mountain__TFT17_Lulu'),
      ('TFT17_SpaceGroove@3_TFT17_Samira~TwoTanky', 'TFT17_SpaceGroove__TFT17_Samira'),
      ('DA_18_Spellweaver@7_DA_18_Veigar', 'DA_18_Spellweaver__DA_18_Veigar'),
      ('DA_FloraFatalis18@2_DA_18_Azir#DA_18_Yorick', 'DA_FloraFatalis18__DA_18_Azir')) v(k, want) loop
    if regexp_replace(r.k, '^(.+)@[0-9]+_([^#*~]+).*$', '\1__\2') <> r.want then
      raise exception '0135: Familien-Zerlegung weicht ab: %', r.k;
    end if;
  end loop;
end;
$$;

commit;

notify pgrst, 'reload schema';
