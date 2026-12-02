-- Jedes Spiel zaehlt in seiner Comp (User 02.12.2026): die Comp-Liste summiert
-- ALLE Tageszeilen einer Comp, eine Mindestzahl entscheidet nur, ob die Comp
-- gelistet wird. Plan und Verdicts: .claude/plan-current.md (02.12.2026).
--
--  * get_tft_comp_totals — Spiele und Platzierungen je cluster_key als EIN
--    jsonb. get_tft_comp_stats_for_diff taugt dafuer nicht: PostgREST kappt
--    Tabellen-Antworten bei 1000 Zeilen, ein klassischer Tag hat ab dem ersten
--    Spiel ueber 4.600 Schluessel. Fenster wie for_diff (0095/0107).
--  * tft_comp_list_precomputed.totals — dieselben Summen neben der
--    vorgerechneten Liste (nur Comps), damit Region „alle" keinen zweiten
--    Live-Aufruf braucht; get_tft_comp_list_precomputed_v2 liefert sie mit.
--  * tft_daily_crawl_meta.rest_boards — unfertige Bretter je Rang, die ueber die
--    Rest-Regel zu ihrer Comp kamen (Vertrag daily-crawl/comp-abdeckung). Leer an
--    klassischen Tagen und vor dem 02.12.2026.
--
-- Nur Neues, nichts wird geaendert oder geloescht: alte Leser laufen weiter, der
-- neue Code laeuft auch ohne diese Migration (dann ueber for_diff).
-- Ausfuehren: node scripts/db-exec.mjs supabase/migrations/0130_tft_comp_totals.sql
-- Rollback:   supabase/rollback/0130_tft_comp_totals_rollback.sql

begin;
set local lock_timeout = '5s';

create function public.get_tft_comp_totals(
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

revoke all on function public.get_tft_comp_totals(text[], text[], integer, text, integer, date) from public, anon, authenticated, service_role;
grant execute on function public.get_tft_comp_totals(text[], text[], integer, text, integer, date) to service_role;

alter table public.tft_comp_list_precomputed add column totals jsonb;
alter table public.tft_daily_crawl_meta add column rest_boards integer;

create function public.get_tft_comp_list_precomputed_v2(p_patch_key text, p_set integer, p_regions_key text, p_buckets_key text, p_days integer, p_end_day date default null::date)
 returns table(last_day date, window_end date, min_games integer, computed_at timestamp with time zone, comp_rows jsonb, totals jsonb)
 language sql
 stable
as $function$
  -- Auswahl wie get_tft_comp_list_precomputed (0095), dazu die Summen.
  select t.last_day, t.window_end, t.min_games, t.computed_at, t.comp_rows, t.totals
  from public.tft_comp_list_precomputed t
  where t.patch_key = p_patch_key
    and t.set_number = p_set
    and t.regions_key = p_regions_key
    and t.buckets_key = p_buckets_key
    and (
      (p_end_day is not null and t.window_end = p_end_day and t.data_start = p_end_day - p_days + 1)
      or (p_end_day is null and t.window_end = t.last_day
          and t.data_start = greatest(current_date - p_days, coalesce(t.patch_first_day, current_date - p_days)))
    )
  limit 1;
$function$;
revoke all on function public.get_tft_comp_list_precomputed_v2(text, integer, text, text, integer, date) from public, anon, authenticated, service_role;
grant execute on function public.get_tft_comp_list_precomputed_v2(text, integer, text, text, integer, date) to service_role;

-- Selbstpruefung: Signaturen und Rechte.
do $$
declare
  w text;
  fid oid;
begin
  foreach w in array array[
    'get_tft_comp_totals(p_regions text[], p_buckets text[], p_days integer, p_patch text, p_set integer, p_end_day date)',
    'get_tft_comp_list_precomputed_v2(p_patch_key text, p_set integer, p_regions_key text, p_buckets_key text, p_days integer, p_end_day date)'
  ] loop
    fid := null;
    select p.oid into fid from pg_proc p join pg_namespace s on s.oid = p.pronamespace
     where s.nspname = 'public' and p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' = w;
    if fid is null then raise exception '0130: Signatur fehlt: %', w; end if;
    if has_function_privilege('anon', fid, 'execute')
       or has_function_privilege('authenticated', fid, 'execute')
       or not has_function_privilege('service_role', fid, 'execute') then
      raise exception '0130: Rechte falsch: %', w;
    end if;
  end loop;
end $$;

commit;

notify pgrst, 'reload schema';
