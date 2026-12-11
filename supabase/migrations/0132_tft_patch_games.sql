-- Echte Spiele je Patch fuer die Patch-Liste (Welle 1 aus der Aussensicht,
-- P4, User 11.12.2026: „Neue Zusatz-Abfrage in der DB“).
--
-- get_tft_available_patches (0045) liefert total_matches = sum(participants)
-- ueber alle Raenge — das sind Spielerbretter (8 je Spiel) und pro_pool zaehlt
-- zusaetzlich doppelt. Die Patch-Liste zeigte damit fuer 19.1b 3.498.072 statt
-- 427.841 Spiele (8,2-fach). Gemessen 11.12.2026 ueber 30 Tage, drei Wege
-- gleich (matches_analyzed, Bretter ohne pro_pool / 8, gemischt) fuer alle fuenf
-- Patches, 0 Tage ohne Wert, 0 Tage mit abweichenden Werten je Rang; 19.1b
-- = 427.841 = Summe der 90 Sammler-Meldungen „patch=19.1b: N matches“.
--
-- Nur Neues: 0045 bleibt unveraendert (Patch-Liste der Seite, Zeitraeume,
-- establishedPatches lesen sie weiter). Je Region und Tag zaehlt
-- matches_analyzed der zuletzt fertigen Zeile (der Sammler schreibt denselben
-- Wert in jede Rang-Zeile, crawl-allranks-all-regions.mjs); ohne Wert die
-- Bretter ohne pro_pool / 8. 0 Spiele = null (die Seite zeigt „—“).
-- Ausfuehren: node scripts/db-exec.mjs supabase/migrations/0132_tft_patch_games.sql
-- Rollback:   supabase/rollback/0132_tft_patch_games_rollback.sql

begin;
set local lock_timeout = '5s';

create or replace function public.get_tft_patch_games(p_days integer default 30)
returns table(patch text, set_number integer, games bigint)
language sql
stable
as $$
  select d.patch, d.set_number,
         nullif(sum(coalesce(d.ma, round(d.parts / 8.0))), 0)::bigint as games
  from (
    select m.patch, m.set_number, m.region, m.day,
           (array_agg(m.matches_analyzed order by m.finished_at desc nulls last)
              filter (where m.matches_analyzed > 0))[1] as ma,
           sum(m.participants) filter (where m.bucket <> 'pro_pool') as parts
    from public.tft_daily_crawl_meta m
    where m.day >= current_date - p_days
      and m.patch is not null
    group by m.patch, m.set_number, m.region, m.day
  ) d
  group by d.patch, d.set_number
$$;

revoke all on function public.get_tft_patch_games(integer) from public, anon, authenticated, service_role;
grant execute on function public.get_tft_patch_games(integer) to service_role;

commit;

-- Gegenprobe (nur lesen): 19.1b muss 427841 sein, solange der Patch im Fenster liegt.
select patch, set_number, games from public.get_tft_patch_games(30) order by patch desc;
