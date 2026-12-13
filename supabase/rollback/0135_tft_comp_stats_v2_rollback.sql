-- Rollback 0135. ERST Code zurueck (app/api/tft/comps/route.ts ruft wieder
-- get_tft_comp_stats), DANN diese Datei — sonst bekommt die Detailseite 404
-- von PostgREST, bis der Vorrat greift. Die alte Funktion ist unberuehrt.
begin;
set local lock_timeout = '5s';
drop function public.get_tft_comp_stats_v2(text[], text[], integer, text, integer, integer, text, date, text[], text[]);
commit;
notify pgrst, 'reload schema';
